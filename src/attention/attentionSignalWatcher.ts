import { watch, type FSWatcher } from "node:fs";
import { readFile, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { attentionDiagnosticId, type AttentionDiagnosticRecord, type AttentionDiagnosticEvent } from "./attentionDiagnostics";
import { isCanonicalUuid } from "../sessions/resumableSessionValidation";

import type {
  ManagedSessionSnapshot,
  SessionAttentionState
} from "../sessions/sessionTypes";

const SIGNAL_FILE_SUFFIX = ".signal.json";
const MAX_SIGNAL_BYTES = 64 * 1024;
// #239: fs.watch can miss startup wakeups; reconcile durable files twice per second.
const RECONCILIATION_INTERVAL_MS = 500;

export interface AttentionSignal {
  readonly schemaVersion: 1;
  readonly managedSessionId: string;
  readonly claudeSessionId: string;
  readonly hookEventName: string;
  readonly notificationType: string | null;
  readonly agentId?: string;
  readonly agentGeneration?: string;
  readonly completionReporterReady?: boolean;
  readonly completionReason?: "answer" | "aborted" | "refusal" | "error";
  readonly isAborted?: boolean;
  readonly clearLifecycle?: true;
  readonly createdAt: string;
}

export type AttentionStageTransition =
  | Readonly<{ kind: "opened" | "updated"; sessionId: string; signal: AttentionSignal }>
  | Readonly<{
      kind: "closed";
      sessionId: string;
      reason: "user-prompt" | "session-end" | "session-removed";
    }>;

export interface AttentionSessionRegistry {
  readonly sessions: readonly Pick<
    ManagedSessionSnapshot,
    "id" | "claudeSessionId" | "activity" | "state" | "hasUnreadResponse"
  >[];
  readonly onDidChangeSessions: (
    listener: (sessions: readonly Pick<ManagedSessionSnapshot, "id">[]) => unknown
  ) => { dispose(): void };
  setAttention(id: string, attention: SessionAttentionState): void;
}

export interface AttentionSignalProcessor {
  process(value: unknown): SignalOutcome;
  processQueuedSignal?(value: unknown): SignalOutcome | Promise<SignalOutcome>;
  promptSubmitted(sessionId: string): "applied" | "ignored";
  dispose(): void;
}

type SignalOutcome = "applied" | "ignored";
type SessionClearHandler = (managedId: string, previousId: string, nextId: string) => Promise<boolean>;

/** Correlates validated hook signals and owns per-session waiting-stage state. */
export function createAttentionSignalProcessor(
  manager: AttentionSessionRegistry,
  onStageTransition?: (transition: AttentionStageTransition) => void,
  isSessionViewed: (sessionId: string) => boolean = () => false,
  onReporterUnavailable?: (sessionId: string) => void,
  onDiagnostic?: (record: AttentionDiagnosticRecord) => void,
  isDiagnosticEnabled: () => boolean = () => true,
  onSessionCleared?: SessionClearHandler
): AttentionSignalProcessor {
  return new OwnedAttentionSignalProcessor(
    manager, onStageTransition, isSessionViewed, onReporterUnavailable, onDiagnostic, isDiagnosticEnabled, onSessionCleared
  );
}

class OwnedAttentionSignalProcessor implements AttentionSignalProcessor {
  private readonly waitingStages = new Map<string, AttentionSignal>();
  private readonly activeAgents = new Map<string, Map<string, string | undefined>>();
  private readonly parentActivities = new Map<string, SessionAttentionState["activity"]>();
  private readonly reportedUnavailable = new Set<string>();
  private readonly pendingClearEnds = new Map<string, AttentionSignal>();
  private readonly sessionSubscription: { dispose(): void };
  private disposed = false;

  constructor(
    private readonly manager: AttentionSessionRegistry,
    private readonly onStageTransition: ((transition: AttentionStageTransition) => void) | undefined,
    private readonly isSessionViewed: (sessionId: string) => boolean,
    private readonly onReporterUnavailable: ((sessionId: string) => void) | undefined,
    private readonly onDiagnostic: ((record: AttentionDiagnosticRecord) => void) | undefined,
    private readonly isDiagnosticEnabled: () => boolean,
    private readonly onSessionCleared: SessionClearHandler | undefined
  ) {
    this.sessionSubscription = manager.onDidChangeSessions((sessions) => {
      const liveIds = new Set(sessions.map(({ id }) => id));
      for (const sessionId of this.reportedUnavailable) {
        if (!liveIds.has(sessionId)) {
          this.reportedUnavailable.delete(sessionId);
        }
      }
      for (const sessionId of this.waitingStages.keys()) {
        if (!liveIds.has(sessionId)) {
          this.closeStage(sessionId, "session-removed");
        }
      }
      for (const sessionId of this.pendingClearEnds.keys()) {
        if (!liveIds.has(sessionId)) {
          this.pendingClearEnds.delete(sessionId);
        }
      }
      for (const sessionId of this.parentActivities.keys()) {
        if (!liveIds.has(sessionId)) {
          this.parentActivities.delete(sessionId);
          this.activeAgents.delete(sessionId);
        }
      }
    });
  }

  process(value: unknown): SignalOutcome {
    return this.processSignal(parseAttentionSignal(value));
  }

  processQueuedSignal(value: unknown): SignalOutcome | Promise<SignalOutcome> {
    const signal = parseAttentionSignal(value);
    if (signal?.hookEventName === "SessionStart" && signal.clearLifecycle === true) {
      return this.applyClearStart(signal);
    }
    return this.processSignal(signal);
  }

  private processSignal(signal: AttentionSignal | undefined): SignalOutcome {
    if (!this.diagnosticEnabled()) { return this.applySignal(signal); }
    return this.diagnose(signal, signal?.managedSessionId, () => this.applySignal(signal));
  }

  private applyClearStart(signal: AttentionSignal): SignalOutcome | Promise<SignalOutcome> {
    const previous = this.pendingClearEnds.get(signal.managedSessionId);
    if (previous === undefined || this.onSessionCleared === undefined ||
        !isCanonicalUuid(signal.claudeSessionId) || Date.parse(signal.createdAt) < Date.parse(previous.createdAt)) {
      return "ignored";
    }
    this.pendingClearEnds.delete(signal.managedSessionId);
    return this.onSessionCleared(signal.managedSessionId, previous.claudeSessionId, signal.claudeSessionId)
      .then((updated) => updated ? "applied" : "ignored");
  }

  private applySignal(signal: AttentionSignal | undefined): SignalOutcome {
    if (this.disposed || signal === undefined) {
      return "ignored";
    }
    const session = this.manager.sessions.find(({ id }) => id === signal.managedSessionId);
    // Only the known conversation's end can authorize an identity-changing start.
    if (this.onSessionCleared !== undefined && signal.hookEventName === "SessionEnd" &&
        session?.claudeSessionId === signal.claudeSessionId && session.state !== "starting") {
      this.pendingClearEnds.delete(session.id);
      if (signal.clearLifecycle === true) {
        this.pendingClearEnds.set(session.id, signal);
      }
    }
    if (
      session === undefined ||
      session.state !== "running" ||
      (session.claudeSessionId !== null && session.claudeSessionId !== signal.claudeSessionId)
    ) {
      return "ignored";
    }

    if (signal.hookEventName === "UserPromptSubmit" && signal.completionReporterReady !== true &&
        !this.reportedUnavailable.has(signal.managedSessionId)) {
      this.reportedUnavailable.add(signal.managedSessionId);
      try {
        this.onReporterUnavailable?.(signal.managedSessionId);
      } catch {
        // Availability diagnostics cannot block normal prompt activity.
      }
    }
    // Classic stops run before other hooks decide whether the same agent continues.
    if (signal.hookEventName === "SubagentStop" ||
        (signal.hookEventName === "Stop" && signal.completionReporterReady === true)) {
      return "ignored";
    }
    if (signal.hookEventName === "SubagentStart" ||
        (signal.hookEventName === "TurnComplete" && signal.agentId !== undefined)) {
      if (signal.completionReporterReady !== true) {
        return "ignored";
      }
      const sessionId = signal.managedSessionId;
      const agents = this.activeAgents.get(sessionId) ?? new Map<string, string | undefined>();
      if (signal.hookEventName === "SubagentStart") {
        if (!this.parentActivities.has(sessionId)) {
          this.parentActivities.set(sessionId, session.activity);
        }
        agents.set(signal.agentId!, signal.agentGeneration);
        this.activeAgents.set(sessionId, agents);
      } else {
        if (!agents.has(signal.agentId!) || agents.get(signal.agentId!) !== signal.agentGeneration) {
          // A duplicate or delayed confirmation cannot end a newer run of this ID.
          return "ignored";
        }
        agents.delete(signal.agentId!);
      }
      this.manager.setAttention(sessionId, {
        activity: this.waitingStages.has(sessionId) ? "waiting"
          : agents.size > 0 ? "working"
          : this.parentActivities.get(sessionId) ?? session.activity,
        hasUnreadResponse: session.hasUnreadResponse,activeAgentCount:agents.size
      });
      return "applied";
    }

    const transition = attentionTransition(
      signal,
      this.isSessionViewed(signal.managedSessionId)
    );
    if (transition === undefined) {
      return "ignored";
    }
    this.parentActivities.set(signal.managedSessionId, transition.activity);
    if (signal.hookEventName === "SessionEnd") {
      this.parentActivities.delete(signal.managedSessionId);
      this.activeAgents.delete(signal.managedSessionId);
    }
    if (transition.stage === "waiting") {
      const kind = this.waitingStages.has(signal.managedSessionId) ? "updated" : "opened";
      this.waitingStages.set(signal.managedSessionId, signal);
      this.emit({ kind, sessionId: signal.managedSessionId, signal });
    } else if (transition.stage !== undefined) {
      this.closeStage(signal.managedSessionId, transition.stage);
    }
    this.manager.setAttention(signal.managedSessionId, {
      activity: signal.hookEventName !== "SessionEnd" &&
        !this.waitingStages.has(signal.managedSessionId) &&
        (this.activeAgents.get(signal.managedSessionId)?.size ?? 0) > 0
        ? "working" : transition.activity,
      hasUnreadResponse: transition.hasUnreadResponse,activeAgentCount:this.activeAgents.get(signal.managedSessionId)?.size ?? 0
    });
    return "applied";
  }

  promptSubmitted(sessionId: string): "applied" | "ignored" {
    if (!this.diagnosticEnabled()) { return this.applyPrompt(sessionId); }
    return this.diagnose(undefined, sessionId, () => this.applyPrompt(sessionId), true);
  }

  private applyPrompt(sessionId: string): "applied" | "ignored" {
    if (this.disposed) {
      return "ignored";
    }
    const session = this.manager.sessions.find(({ id }) => id === sessionId);
    if (session?.state !== "running") {
      return "ignored";
    }
    this.closeStage(sessionId, "user-prompt");
    this.parentActivities.set(sessionId, "working");
    this.manager.setAttention(sessionId, {
      activity: "working",
      hasUnreadResponse: false,activeAgentCount:this.activeAgents.get(sessionId)?.size ?? 0
    });
    return "applied";
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.sessionSubscription.dispose();
    this.waitingStages.clear();
    this.activeAgents.clear();
    this.parentActivities.clear();
    this.reportedUnavailable.clear();
    this.pendingClearEnds.clear();
  }

  private closeStage(
    sessionId: string,
    reason: "user-prompt" | "session-end" | "session-removed"
  ): void {
    if (!this.waitingStages.delete(sessionId)) {
      return;
    }
    this.emit({ kind: "closed", sessionId, reason });
  }

  private diagnose(
    signal: AttentionSignal | undefined,
    sessionId: string | undefined,
    apply: () => "applied" | "ignored",
    terminalSubmit = false
  ): "applied" | "ignored" {
    const before = this.manager.sessions.find(({ id }) => id === sessionId);
    const activeAgentsBefore = sessionId === undefined ? 0 : this.activeAgents.get(sessionId)?.size ?? 0;
    const inputWaitBefore = sessionId !== undefined && this.waitingStages.has(sessionId);
    const outcome = apply();
    const after = this.manager.sessions.find(({ id }) => id === sessionId);
    const reason = outcome === "applied" ? "applied"
      : this.disposed ? "disposed"
      : signal === undefined && !terminalSubmit ? "invalid-signal"
      : before === undefined ? "unknown-session"
      : before.state !== "running" ? "not-running"
      : signal !== undefined && before.claudeSessionId !== null && before.claudeSessionId !== signal.claudeSessionId ? "identity-mismatch"
      : signal?.hookEventName === "SubagentStop" || signal?.hookEventName === "Stop" && signal.completionReporterReady === true ? "pre-decision-stop"
      : signal?.hookEventName === "SubagentStart" && signal.completionReporterReady !== true ? "reporter-not-ready"
      : signal?.hookEventName === "TurnComplete" && signal.agentId !== undefined ? "unknown-agent"
      : "unsupported-event";
    try {
      this.onDiagnostic?.({
        event: terminalSubmit ? "terminal-submit" : diagnosticEvent(signal?.hookEventName),
        notification: signal?.notificationType == null ? null
          : ["idle_prompt", "permission_prompt", "agent_needs_input", "elicitation_dialog"].includes(signal.notificationType)
            ? signal.notificationType as AttentionDiagnosticRecord["notification"] : "other",
        managedId: attentionDiagnosticId(sessionId),
        claudeId: attentionDiagnosticId(signal?.claudeSessionId),
        expectedClaudeId: attentionDiagnosticId(before?.claudeSessionId),
        agentId: attentionDiagnosticId(signal?.agentId),
        ready: signal?.completionReporterReady === true,
        outcome, reason,
        activityBefore: before?.activity ?? null,
        activityAfter: after?.activity ?? null,
        unreadBefore: before?.hasUnreadResponse ?? null,
        unreadAfter: after?.hasUnreadResponse ?? null,
        activeAgentsBefore,
        activeAgentsAfter: sessionId === undefined ? 0 : this.activeAgents.get(sessionId)?.size ?? 0,
        inputWaitBefore,
        inputWaitAfter: sessionId !== undefined && this.waitingStages.has(sessionId)
      });
    } catch {
      // Capture must never change activity processing or expose callback errors.
    }
    return outcome;
  }

  private diagnosticEnabled(): boolean {
    try { return this.onDiagnostic !== undefined && this.isDiagnosticEnabled(); }
    catch { return false; }
  }

  private emit(transition: AttentionStageTransition): void {
    try {
      this.onStageTransition?.(transition);
    } catch {
      // A later notification sink cannot block the activity state machine.
    }
  }
}

function diagnosticEvent(event: string | undefined): AttentionDiagnosticEvent {
  return event !== undefined && ["UserPromptSubmit", "Notification", "Stop", "SubagentStart", "SubagentStop", "TurnComplete", "SessionEnd"].includes(event)
    ? event as AttentionDiagnosticEvent : "other";
}

/** Reads, validates, applies, and removes every complete signal in one host-owned channel. */
export async function ingestAttentionSignals(
  channelPath: string,
  processor: AttentionSignalProcessor
): Promise<number> {
  return ingestActiveAttentionSignals(channelPath, processor, () => true);
}

/** Lets an owning watcher cancel further processing across asynchronous file reads. */
async function ingestActiveAttentionSignals(
  channelPath: string,
  processor: AttentionSignalProcessor,
  isActive: () => boolean
): Promise<number> {
  const entries = await readdir(channelPath, { withFileTypes: true });
  const queuedSignals: Array<{
    readonly fileName: string;
    readonly signalPath: string;
    readonly value: unknown;
    readonly eventTime: number;
  }> = [];
  for (const entry of entries) {
    if (!isActive()) {
      return 0;
    }
    if (!entry.isFile() || !entry.name.endsWith(SIGNAL_FILE_SUFFIX)) {
      continue;
    }
    const signalPath = path.join(channelPath, entry.name);
    try {
      const metadata = await stat(signalPath);
      if (!isActive()) {
        return 0;
      }
      if (metadata.size > MAX_SIGNAL_BYTES) {
        await rm(signalPath, { force: true });
        continue;
      }
      const contents = await readFile(signalPath, "utf8");
      if (!isActive()) {
        return 0;
      }
      const value = JSON.parse(contents) as unknown;
      queuedSignals.push({
        fileName: entry.name,
        signalPath,
        value,
        eventTime: attentionSignalEventTime(value)
      });
    } catch {
      if (!isActive()) {
        return 0;
      }
      await rm(signalPath, { force: true });
    }
  }
  queuedSignals.sort((left, right) =>
    left.eventTime - right.eventTime || left.fileName.localeCompare(right.fileName)
  );
  let applied = 0;
  for (const queued of queuedSignals) {
    if (!isActive()) {
      break;
    }
    try {
      const outcome = processor.processQueuedSignal === undefined
        ? processor.process(queued.value)
        : await processor.processQueuedSignal(queued.value);
      if (outcome === "applied") {
        applied += 1;
      }
    } catch {
      // A malformed signal or isolated state transition cannot block later files.
    } finally {
      await rm(queued.signalPath, { force: true });
    }
  }
  return applied;
}

/** Starts a serialized filesystem watcher after first consuming signals already on disk. */
export async function startAttentionChannelWatcher(
  channelPath: string,
  processor: AttentionSignalProcessor,
  onError?: () => void
): Promise<{ flush(): Promise<void>; dispose(): void }> {
  const watcher = new OwnedAttentionChannelWatcher(channelPath, processor, onError);
  await watcher.start();
  return watcher;
}

class OwnedAttentionChannelWatcher {
  private readonly watcher: FSWatcher;
  private readonly reconciliationTimer: ReturnType<typeof setInterval>;
  private initialIngestion: Promise<number | void> | undefined;
  private readonly nextScanWaiters: Array<() => void> = [];
  private ingesting = false;
  private ingestionRequested = false;
  private disposed = false;

  constructor(
    private readonly channelPath: string,
    private readonly processor: AttentionSignalProcessor,
    private readonly onError?: () => void
  ) {
    this.watcher = watch(channelPath, { persistent: false }, (_eventType, fileName) => {
      if (fileName === null || fileName.toString().endsWith(SIGNAL_FILE_SUFFIX)) {
        this.scheduleIngestion();
      }
    });
    this.watcher.on("error", () => this.reportError());
    this.reconciliationTimer = setInterval(() => this.scheduleIngestion(), RECONCILIATION_INTERVAL_MS);
    this.reconciliationTimer.unref();
  }

  async start(): Promise<void> {
    this.scheduleIngestion();
    await this.initialIngestion;
  }

  /** Processes already-published signals before an owned session is terminated. */
  flush(): Promise<void> {
    if (this.disposed) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.nextScanWaiters.push(resolve);
      this.scheduleIngestion();
    });
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.nextScanWaiters.splice(0).forEach((resolve) => resolve());
    clearInterval(this.reconciliationTimer);
    this.watcher.close();
  }

  private scheduleIngestion(): void {
    if (this.disposed) {
      return;
    }
    // Files are durable: any number of wakeups needs at most one follow-up scan.
    this.ingestionRequested = true;
    if (!this.ingesting) {
      this.ingesting = true;
      void this.drainIngestion();
    }
  }

  private async drainIngestion(): Promise<void> {
    try {
      while (this.ingestionRequested && !this.disposed) {
        this.ingestionRequested = false;
        const scanWaiters = this.nextScanWaiters.splice(0);
        const ingestion = ingestActiveAttentionSignals(
          this.channelPath, this.processor, () => !this.disposed
        ).catch(() => this.reportError());
        // Activation needs the first pass, not quiescence under recurring wakeups.
        this.initialIngestion ??= ingestion;
        await ingestion;
        scanWaiters.forEach((resolve) => resolve());
      }
    } finally {
      this.ingesting = false;
    }
  }

  private reportError(): void {
    try {
      this.onError?.();
    } catch {
      // Diagnostics cannot make the watcher fail recursively.
    }
  }
}

function parseAttentionSignal(value: unknown): AttentionSignal | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const candidate = value as Record<string, unknown>;
  if (
    candidate.schemaVersion !== 1 ||
    !nonEmptyString(candidate.managedSessionId) ||
    !nonEmptyString(candidate.claudeSessionId) ||
    !nonEmptyString(candidate.hookEventName) ||
    !(candidate.notificationType === null || typeof candidate.notificationType === "string") ||
    ((candidate.hookEventName === "SubagentStart" || candidate.hookEventName === "SubagentStop") &&
      !nonEmptyString(candidate.agentId)) ||
    (candidate.agentId !== undefined && !nonEmptyString(candidate.agentId)) ||
    (candidate.agentGeneration !== undefined &&
      (typeof candidate.agentGeneration !== "string" || candidate.agentGeneration.length === 0 ||
        candidate.agentGeneration.length > 128 || /[^A-Za-z0-9.-]/u.test(candidate.agentGeneration))) ||
    (candidate.completionReporterReady !== undefined && typeof candidate.completionReporterReady !== "boolean") ||
    (candidate.clearLifecycle !== undefined && (candidate.clearLifecycle !== true ||
      (candidate.hookEventName !== "SessionStart" && candidate.hookEventName !== "SessionEnd"))) ||
    (candidate.hookEventName === "TurnComplete" &&
      (candidate.completionReporterReady !== true ||
        !["answer", "aborted", "refusal", "error"].includes(String(candidate.completionReason)) ||
        typeof candidate.isAborted !== "boolean")) ||
    !validTimestamp(candidate.createdAt)
  ) {
    return undefined;
  }
  return Object.freeze({
    schemaVersion: 1,
    managedSessionId: candidate.managedSessionId,
    claudeSessionId: candidate.claudeSessionId,
    hookEventName: candidate.hookEventName,
    notificationType: candidate.notificationType,
    createdAt: candidate.createdAt,
    ...(candidate.clearLifecycle === true ? { clearLifecycle: true as const } : {}),
    ...(candidate.agentId === undefined ? {} : { agentId: candidate.agentId as string }),
    ...(candidate.agentGeneration === undefined ? {} : { agentGeneration: candidate.agentGeneration as string }),
    ...(candidate.completionReporterReady === undefined ? {} : {
      completionReporterReady: candidate.completionReporterReady as boolean
    }),
    ...(candidate.hookEventName === "TurnComplete" ? {
      completionReason: candidate.completionReason as AttentionSignal["completionReason"],
      isAborted: candidate.isAborted as boolean
    } : {})
  });
}

type AttentionTransition = SessionAttentionState & Readonly<{
  stage?: "waiting" | "user-prompt" | "session-end";
}>;

function attentionTransition(
  signal: AttentionSignal,
  viewed: boolean
): AttentionTransition | undefined {
  if (signal.hookEventName === "UserPromptSubmit") {
    return { activity: "working", hasUnreadResponse: false, stage: "user-prompt" };
  }
  if (signal.hookEventName === "Stop") {
    return { activity: "waiting", hasUnreadResponse: !viewed };
  }
  if (signal.hookEventName === "TurnComplete") {
    return { activity: "waiting", hasUnreadResponse: !viewed &&
      signal.completionReason === "answer" && signal.isAborted !== true };
  }
  if (signal.hookEventName === "SessionEnd") {
    return { activity: "idle", hasUnreadResponse: false, stage: "session-end" };
  }
  if (signal.hookEventName !== "Notification") {
    return undefined;
  }
  if (["permission_prompt", "agent_needs_input", "elicitation_dialog"].includes(
    signal.notificationType ?? ""
  )) {
    return { activity: "waiting", hasUnreadResponse: false, stage: "waiting" };
  }
  return signal.notificationType === "idle_prompt"
    ? { activity: "idle", hasUnreadResponse: false }
    : undefined;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function validTimestamp(value: unknown): value is string {
  return nonEmptyString(value) && Number.isFinite(Date.parse(value));
}

function attentionSignalEventTime(value: unknown): number {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return Number.POSITIVE_INFINITY;
  }
  const createdAt = (value as Record<string, unknown>).createdAt;
  if (typeof createdAt !== "string") {
    return Number.POSITIVE_INFINITY;
  }
  const eventTime = Date.parse(createdAt);
  return Number.isFinite(eventTime) ? eventTime : Number.POSITIVE_INFINITY;
}
