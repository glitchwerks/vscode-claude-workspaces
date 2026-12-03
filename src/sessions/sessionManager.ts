import type * as vscode from "vscode";
import type { TerminalDiagnosticCapture } from "../diagnostics/terminalDiagnostics";

import type { LaunchSpec } from "../launch/launchPlanner";
import type { ManagedPty, ManagedPtyFactory } from "../launch/managedPty";
import { overlaySessionEnvironment } from "../launch/sessionLaunch";
import type {
  ManagedSessionSnapshot,
  SessionAttentionState,
  SessionActivity,
  SessionDataEvent,
  SessionId,
  SessionLifecycleLogger,
  SessionNotificationSink
} from "./sessionTypes";

/** Dependencies required to create and observe live Claude sessions. */
export interface SessionManagerDependencies {
  readonly prepareLaunch?: (spec:LaunchSpec,session:ManagedSessionSnapshot)=>Promise<LaunchSpec>;
  readonly beforeTerminate?: ()=>Promise<void>;
  readonly flushSessionSignals?: (session: ManagedSessionSnapshot, spec: LaunchSpec) => Promise<void> | undefined;
  readonly terminalDiagnostics?: TerminalDiagnosticCapture;
  readonly diagnosticNow?: () => number;
  readonly ptyFactory: ManagedPtyFactory;
  readonly createId: () => SessionId;
  readonly now: () => number;
  readonly logger: SessionLifecycleLogger;
  readonly notifications: SessionNotificationSink;
  readonly attentionChannelPath?: string;
  readonly isSessionViewVisible?: () => boolean;
  readonly terminationAckWarningMs?: number;
  readonly schedule?: (callback: () => void, delayMs: number) => vscode.Disposable;
}

/** Persisted Claude identity and presentation metadata supplied for a managed launch. */
export interface ManagedSessionLaunchOptions {
  readonly claudeSessionId?: string;
  readonly displayName?: string;
  /** Requests recovery notification if this process exits unexpectedly after reaching running. */
  readonly notifyOnUnexpectedExit?: boolean;
}

interface SessionRecord {
  readonly id: SessionId;
  readonly spec: LaunchSpec;
  readonly notifyOnUnexpectedExit: boolean;
  readonly launchedImportIds: readonly string[];
  snapshot: ManagedSessionSnapshot;
  pty: ManagedPty | undefined;
  dataSubscription: vscode.Disposable | undefined;
  exitSubscription: vscode.Disposable | undefined;
  terminationWarning: vscode.Disposable | undefined;
  closeOperation: Promise<void> | undefined;
  readonly pendingInput: string[];
  pendingResize: { readonly columns: number; readonly rows: number } | undefined;
  reachedRunning: boolean;
  exitDrain?: { readonly claudeSessionId: string | null; readonly completion: Promise<void> };
}

/** Owns live PTYs while exposing immutable session state to presentation code. */
export class SessionManager implements vscode.Disposable {
  readonly onDidChangeSessions: vscode.Event<readonly ManagedSessionSnapshot[]>;
  readonly onDidReceiveData: vscode.Event<SessionDataEvent>;
  private readonly sessionChanges = new ListenerSet<readonly ManagedSessionSnapshot[]>();
  private readonly dataReceived = new ListenerSet<SessionDataEvent>();
  private readonly records: SessionRecord[] = [];
  private currentActiveSessionId: SessionId | undefined;
  private terminationAllOperation: Promise<void> | undefined;
  private terminal = false;
  private readonly diagnosticNow: () => number;

  constructor(private readonly dependencies: SessionManagerDependencies) {
    this.diagnosticNow = dependencies.diagnosticNow ?? (() => performance.now());
    this.onDidChangeSessions = this.sessionChanges.event;
    this.onDidReceiveData = this.dataReceived.event;
  }

  get sessions(): readonly ManagedSessionSnapshot[] {
    return this.freezeSessionArray();
  }

  get activeSessionId(): SessionId | undefined {
    return this.currentActiveSessionId;
  }

  /** Returns the immutable launch specification only while the manager owns its session. */
  getLaunchSpec(sessionId: SessionId): LaunchSpec | undefined {
    return this.records.find((record) => record.id === sessionId)?.spec;
  }

  /** Returns the final drain for an exited PTY under either of its owned conversation IDs. */
  getClaudeSessionExit(claudeSessionId: string): Promise<void> | undefined {
    return this.records.find((record) => record.exitDrain !== undefined &&
      (record.exitDrain.claudeSessionId === claudeSessionId || record.snapshot.claudeSessionId === claudeSessionId)
    )?.exitDrain?.completion;
  }

  /** Publishes a provisional session, starts its PTY, then promotes it to running. */
  async launch(
    spec: LaunchSpec,
    options?: ManagedSessionLaunchOptions
  ): Promise<ManagedSessionSnapshot | undefined> {
    if (this.terminal) {
      return undefined;
    }
    const rootId = spec.root.id;
    const launchedImportIds = Object.freeze(spec.importedRoots.map((root) => root.id));
    const launchedAddDirPaths = extractAddDirPaths(spec.args);
    const ordinalWithinRoot = this.nextOrdinalWithinRoot(rootId);
    const id = this.dependencies.createId();
    const claudeSessionId = options?.claudeSessionId ?? null;
    const injectedDisplayName = options?.displayName?.trim();
    const displayName = injectedDisplayName === undefined || injectedDisplayName.length === 0
      ? `${spec.root.label} ${ordinalWithinRoot}`
      : injectedDisplayName;
    const record: SessionRecord = {
      id,
      spec,
      notifyOnUnexpectedExit: options?.notifyOnUnexpectedExit ?? false,
      launchedImportIds,
      snapshot: createSnapshot({
        id,
        claudeSessionId,
        rootId,
        displayName,
        ordinalWithinRoot,
        state: "starting",
        activity: "idle",
        hasUnreadResponse: false,
        launchedImportIds,
        launchedAddDirPaths,
        launchedRootLabel: spec.root.label,
        launchedRootPath: spec.cwd,
        launchedAt: this.dependencies.now()
      }),
      pty: undefined,
      dataSubscription: undefined,
      exitSubscription: undefined,
      terminationWarning: undefined,
      closeOperation: undefined,
      pendingInput: [],
      pendingResize: undefined,
      reachedRunning: false
    };
    this.records.push(record);
    this.currentActiveSessionId = id;
    this.dependencies.logger.sessionStarting(id);
    this.publishSessions();

    let pty: ManagedPty;
    try {
      let spawnSpec = this.dependencies.attentionChannelPath === undefined
        ? spec
        : overlaySessionEnvironment(spec, this.dependencies.attentionChannelPath, id);
      if(this.dependencies.prepareLaunch!==undefined){
        spawnSpec=await this.dependencies.prepareLaunch(spawnSpec,record.snapshot);
        if(this.terminal || record.snapshot.state==="closing" || !this.records.includes(record)){
          this.removeRecord(record);return undefined;
        }
      }
      pty = await this.dependencies.ptyFactory.spawn(spawnSpec);
    } catch (error) {
      if (this.terminal || record.snapshot.state === "closing") {
        this.removeRecord(record);
        return undefined;
      }
      this.removeRecord(record);
      this.dependencies.logger.startupError(error);
      this.dependencies.notifications.notify({ kind: "startup-failed", spec, error });
      return undefined;
    }

    if (this.terminal || !this.records.includes(record)) {
      if (this.records.includes(record)) {
        this.removeRecord(record);
      }
      this.abandonPty(record.id, pty);
      return undefined;
    }

    record.pty = pty;
    record.dataSubscription = pty.onData((data) => {
      const capture = this.dependencies.terminalDiagnostics;
      const now = this.diagnosticNow;
      const started = capture?.active ? now() : undefined;
      try {
        capture?.record("outputCharacters", data.length, record.id);
        this.dependencies.logger.outputReceived(record.id, data.length);
        this.dataReceived.fire(Object.freeze({ sessionId: record.id, data }));
      } finally {
        if (started !== undefined) { capture?.record("outputHandlingMs", now() - started, record.id); }
      }
    });
    const exitSubscription = pty.onExit((event) => this.handleExit(record, event));
    if (this.records.includes(record)) {
      record.exitSubscription = exitSubscription;
    } else {
      exitSubscription.dispose();
    }

    if (this.terminal || !this.records.includes(record)) {
      if (this.terminal) {
        this.abandonPty(record.id, pty);
      }
      return undefined;
    }
    if (record.pendingResize !== undefined) {
      try {
        pty.resize(record.pendingResize.columns, record.pendingResize.rows);
        record.pendingResize = undefined;
      } catch (error) {
        if (this.records.includes(record)) {
          const cancelled = this.terminal || record.snapshot.state === "closing";
          this.removeRecord(record);
          if (!cancelled) {
            this.dependencies.logger.startupError(error);
            this.dependencies.notifications.notify({ kind: "startup-failed", spec, error });
          }
        }
        return undefined;
      }
    }
    if (!this.records.includes(record)) {
      return undefined;
    }
    if (record.snapshot.state === "closing") {
      void this.close(record.id);
      return record.snapshot;
    }
    try {
      for (const data of record.pendingInput) {
        this.writePty(pty, record.id, data);
        if (!this.isStartingRecordOwned(record)) {
          return undefined;
        }
        this.dependencies.logger.inputWritten(record.id, data.length);
      }
      record.pendingInput.length = 0;
    } catch (error) {
      if (this.records.includes(record)) {
        this.removeRecord(record);
        this.dependencies.logger.startupError(error);
        this.dependencies.notifications.notify({ kind: "startup-failed", spec, error });
      }
      return undefined;
    }
    if (!this.isStartingRecordOwned(record)) {
      return undefined;
    }
    record.reachedRunning = true;
    record.snapshot = createSnapshot({ ...record.snapshot, state: "running" });
    this.dependencies.logger.sessionRunning(id);
    this.publishSessions();
    return record.snapshot;
  }

  private isStartingRecordOwned(record: SessionRecord): boolean {
    return this.records.includes(record) && record.snapshot.state === "starting";
  }

  private nextOrdinalWithinRoot(rootId: string): number {
    const occupiedOrdinals = new Set(
      this.records
        .filter((record) => record.snapshot.rootId === rootId)
        .map((record) => record.snapshot.ordinalWithinRoot)
    );
    let ordinal = 1;
    while (occupiedOrdinals.has(ordinal)) {
      ordinal += 1;
    }
    return ordinal;
  }

  /** Marks one owned session for closure and requests termination from its PTY. */
  close(id: SessionId): Promise<void> {
    const record = this.records.find((candidate) => candidate.id === id);
    if (record === undefined) {
      return Promise.resolve();
    }
    this.transitionToClosing([record]);
    return this.terminateRecord(record);
  }

  /** Starts one registry-scoped shutdown operation for every PTY this manager owns. */
  terminateAll(): Promise<void> {
    this.terminal = true;
    if (this.terminationAllOperation !== undefined) {
      return this.terminationAllOperation;
    }
    const records = [...this.records];
    try {
      this.dependencies.logger.shutdown(records.map((record) => record.id));
    } catch {
      // Shutdown diagnostics cannot block termination of owned PTYs.
    }
    this.transitionToClosing(records);
    const operation = Promise.allSettled(records.map((record) => this.terminateRecord(record))).then(
      () => undefined
    );
    this.terminationAllOperation = operation;
    return operation;
  }

  /** Begins the manager's idempotent shutdown path without exposing a disposal-time rejection. */
  dispose(): void {
    this.terminal = true;
    void this.terminateAll();
    this.records.forEach((record) => this.disposeRecord(record));
    this.records.splice(0);
    this.currentActiveSessionId = undefined;
    this.sessionChanges.dispose();
    this.dataReceived.dispose();
  }

  /** Runs one owned PTY termination attempt and clears its retry guard once it settles. */
  private terminateRecord(record: SessionRecord): Promise<void> {
    if (record.exitDrain !== undefined) {
      return record.exitDrain.completion;
    }
    if (record.closeOperation !== undefined) {
      return record.closeOperation;
    }
    const terminatePty = (): Promise<void> => record.pty?.terminate() ?? Promise.resolve();
    const terminate = (): Promise<void> => {
      if (record.exitDrain !== undefined) {
        return record.exitDrain.completion;
      }
      const flush = this.dependencies.flushSessionSignals?.(record.snapshot, record.spec);
      return flush === undefined ? terminatePty() : flush.then(terminatePty, terminatePty);
    };
    const ending=this.dependencies.beforeTerminate===undefined ? terminate()
      : Promise.resolve().then(()=>this.dependencies.beforeTerminate!()).catch(()=>undefined).then(terminate);
    const operation = ending
      .catch((error: unknown) => this.dependencies.logger.terminationError(record.id, error))
      .then(() => record.exitDrain?.completion)
      .then(() => {
        if (record.closeOperation === operation) {
          record.closeOperation = undefined;
        }
      });
    record.closeOperation = operation;
    return operation;
  }

  /** Plans a fresh session before closing the selected owned session and launching its replacement. */
  async restartFresh(
    id: SessionId,
    getCurrentSpec: () => Promise<LaunchSpec>
  ): Promise<ManagedSessionSnapshot | undefined> {
    const spec = await getCurrentSpec();
    if (this.terminal) {
      return undefined;
    }
    await this.close(id);
    if (this.terminal) {
      return undefined;
    }
    return this.launch(spec);
  }

  /** Sends validated panel input only to the selected owned session. */
  write(id: SessionId, data: string): void {
    const record = this.records.find((candidate) => candidate.id === id);
    if (record?.pty === undefined) {
      if (record?.snapshot.state === "starting") {
        record.pendingInput.push(data);
        this.dependencies.logger.inputQueued(record.id, data.length);
      }
      return;
    }
    this.writePty(record.pty, record.id, data);
    this.dependencies.logger.inputWritten(record.id, data.length);
  }

  /** Measures only actual owned PTY writes, including the startup buffer flush. */
  private writePty(pty: ManagedPty, id: SessionId, data: string): void {
    const capture = this.dependencies.terminalDiagnostics;
    if (!capture?.active) { pty.write(data); return; }
    const now = this.diagnosticNow;
    const started = now();
    try { pty.write(data); }
    finally { capture.record("ptyWriteMs", now() - started, id); }
    capture.record("inputCharacters", data.length, id);
  }

  /** Resizes only the selected owned session's PTY. */
  resize(id: SessionId, columns: number, rows: number): void {
    const record = this.records.find((candidate) => candidate.id === id);
    if (record?.pty === undefined) {
      if (record !== undefined) {
        record.pendingResize = { columns, rows };
      }
      return;
    }
    record.pty.resize(columns, rows);
  }

  /** Selects a live session without exposing its process boundary. */
  activate(id: SessionId): void {
    const record = this.records.find((candidate) => candidate.id === id);
    if (record === undefined) {
      return;
    }
    const selectionChanged = this.currentActiveSessionId !== id;
    const clearsUnread = record.snapshot.hasUnreadResponse &&
      (this.dependencies.isSessionViewVisible?.() ?? false);
    if (!selectionChanged && !clearsUnread) {
      return;
    }
    this.currentActiveSessionId = id;
    if (clearsUnread) {
      record.snapshot = createSnapshot({ ...record.snapshot, hasUnreadResponse: false });
    }
    this.publishSessions();
  }

  /** Changes only the presentation label of one live session. */
  rename(id: SessionId, displayName: string): void {
    const record = this.records.find((candidate) => candidate.id === id);
    const normalizedName = displayName.trim();
    if (
      record === undefined ||
      normalizedName.length === 0 ||
      normalizedName === record.snapshot.displayName
    ) {
      return;
    }
    record.snapshot = createSnapshot({ ...record.snapshot, displayName: normalizedName });
    this.publishSessions();
  }

  /** Publishes a new Claude conversation identity for the same owned PTY. */
  replaceClaudeSessionId(id: SessionId, previousId: string, nextId: string): void {
    const record = this.records.find((candidate) => candidate.id === id);
    if (record === undefined || record.snapshot.claudeSessionId !== previousId) {
      return;
    }
    record.snapshot = createSnapshot({
      ...record.snapshot, claudeSessionId: nextId, activity: "idle",
      hasUnreadResponse: false, activeAgentCount: 0
    });
    this.publishSessions();
  }

  /** Atomically replaces the activity and unread-response state of one live session. */
  setAttention(id: SessionId, attention: SessionAttentionState): void {
    const record = this.records.find((candidate) => candidate.id === id);
    if (
      record === undefined ||
      (record.snapshot.activity === attention.activity &&
        record.snapshot.hasUnreadResponse === attention.hasUnreadResponse &&
        (record.snapshot.activeAgentCount ?? 0) === (attention.activeAgentCount ?? record.snapshot.activeAgentCount ?? 0))
    ) {
      return;
    }
    record.snapshot = createSnapshot({ ...record.snapshot, ...attention });
    this.publishSessions();
  }

  /** Clears unread-response state without changing the session's current activity. */
  markViewed(id: SessionId): void {
    const record = this.records.find((candidate) => candidate.id === id);
    if (record === undefined || !record.snapshot.hasUnreadResponse) {
      return;
    }
    record.snapshot = createSnapshot({ ...record.snapshot, hasUnreadResponse: false });
    this.publishSessions();
  }

  /** Changes only activity until the attention watcher adopts the atomic contract. */
  setActivity(id: SessionId, activity: SessionActivity): void {
    const record = this.records.find((candidate) => candidate.id === id);
    if (record === undefined) {
      return;
    }
    this.setAttention(id, { activity, hasUnreadResponse: record.snapshot.hasUnreadResponse });
  }

  /** Activates the preceding live session in launch order, wrapping at the first session. */
  activatePrevious(): void {
    this.activateRelativeToCurrent(-1);
  }

  /** Activates the following live session in launch order, wrapping at the final session. */
  activateNext(): void {
    this.activateRelativeToCurrent(1);
  }

  private handleExit(
    record: SessionRecord,
    event: { readonly exitCode: number; readonly signal?: number }
  ): void {
    if (!this.records.includes(record) || record.exitDrain !== undefined) {
      return;
    }
    this.dependencies.logger.processExit(record.id, event.exitCode, event.signal);
    const exitedBeforeRunning = !record.reachedRunning;
    const exitedAbnormally = event.exitCode !== 0 ||
      (event.signal !== undefined && event.signal !== 0);
    const shouldNotify = !this.terminal && record.snapshot.state !== "closing" &&
      exitedAbnormally && (exitedBeforeRunning || record.notifyOnUnexpectedExit);
    const finish = (): void => {
      if (!this.records.includes(record)) {
        return;
      }
      this.removeRecord(record);
      if (shouldNotify && !this.terminal) {
        this.dependencies.notifications.notify({
          kind: exitedBeforeRunning ? "immediate-nonzero-exit" : "unexpected-nonzero-exit",
          sessionId: record.id,
          spec: record.spec,
          exitCode: event.exitCode,
          ...(event.signal === undefined ? {} : { signal: event.signal })
        });
      }
    };
    const flush = !exitedBeforeRunning
      ? this.dependencies.flushSessionSignals?.(record.snapshot, record.spec) : undefined;
    if (flush === undefined) {
      finish();
      return;
    }
    // The PTY is gone, but queued hooks can still identify the final conversation.
    record.exitDrain = {
      claudeSessionId: record.snapshot.claudeSessionId,
      completion: flush.then(finish, finish).catch(() => undefined)
    };
    this.disposeRecord(record);
    if (record.snapshot.state !== "closing") {
      record.snapshot = createSnapshot({ ...record.snapshot, state: "closing", hasUnreadResponse: false });
      this.publishSessions();
    }
  }

  private removeRecord(record: SessionRecord): void {
    const index = this.records.indexOf(record);
    if (index < 0) {
      return;
    }
    this.records.splice(index, 1);
    this.disposeRecord(record);
    if (this.currentActiveSessionId === record.id) {
      const replacement = this.records[index] ?? this.records[index - 1];
      this.currentActiveSessionId = replacement?.id;
      if (
        replacement?.snapshot.hasUnreadResponse &&
        (this.dependencies.isSessionViewVisible?.() ?? false)
      ) {
        replacement.snapshot = createSnapshot({
          ...replacement.snapshot,
          hasUnreadResponse: false
        });
      }
    }
    this.publishSessions();
  }

  /** Releases every resource owned by a record after it has left the live registry. */
  private disposeRecord(record: SessionRecord): void {
    record.dataSubscription?.dispose();
    record.exitSubscription?.dispose();
    record.terminationWarning?.dispose();
    record.dataSubscription = undefined;
    record.exitSubscription = undefined;
    record.terminationWarning = undefined;
    record.pty?.dispose();
    record.pty = undefined;
  }

  /** Immediately tears down a PTY returned after the manager has relinquished its record. */
  private abandonPty(sessionId: SessionId, pty: ManagedPty): void {
    void pty.terminate().catch((error: unknown) =>
      this.dependencies.logger.terminationError(sessionId, error)
    );
    pty.dispose();
  }

  /** Logs a diagnostic if an owned PTY does not acknowledge termination in time. */
  private scheduleTerminationWarning(record: SessionRecord): void {
    if (record.terminationWarning !== undefined || record.exitDrain !== undefined) {
      return;
    }
    const schedule = this.dependencies.schedule ?? scheduleTimeout;
    record.terminationWarning = schedule(() => {
      if (this.records.includes(record) && record.snapshot.state === "closing") {
        this.dependencies.logger.terminationDelayed(record.id);
      }
    }, this.dependencies.terminationAckWarningMs ?? 2_000);
  }

  /** Marks a stable snapshot of live records closing before any owned PTY receives termination. */
  private transitionToClosing(records: readonly SessionRecord[]): void {
    let changed = false;
    records.forEach((record) => {
      if (record.snapshot.state !== "closing") {
        record.snapshot = createSnapshot({
          ...record.snapshot,
          state: "closing",
          hasUnreadResponse: false
        });
        changed = true;
      }
      this.scheduleTerminationWarning(record);
    });
    if (changed) {
      this.publishSessions();
    }
  }

  /** Changes active selection by an offset over every record still awaiting its exit acknowledgement. */
  private activateRelativeToCurrent(offset: 1 | -1): void {
    if (this.records.length < 2 || this.currentActiveSessionId === undefined) {
      return;
    }
    const currentIndex = this.records.findIndex(
      (record) => record.id === this.currentActiveSessionId
    );
    if (currentIndex < 0) {
      return;
    }
    const nextIndex = (currentIndex + offset + this.records.length) % this.records.length;
    const nextId = this.records[nextIndex]!.id;
    if (nextId === this.currentActiveSessionId) {
      return;
    }
    this.activate(nextId);
  }

  private publishSessions(): void {
    this.sessionChanges.fire(this.freezeSessionArray());
  }

  private freezeSessionArray(): readonly ManagedSessionSnapshot[] {
    return Object.freeze(this.records.map((record) => record.snapshot));
  }
}

/** A minimal VS Code-shaped event implementation for Node-only unit tests. */
class ListenerSet<T> implements vscode.Disposable {
  readonly event: vscode.Event<T> = (listener, thisArgs, disposables) => {
    const boundListener = (value: T): void => listener.call(thisArgs, value);
    this.listeners.add(boundListener);
    const subscription: vscode.Disposable = {
      dispose: () => this.listeners.delete(boundListener)
    };
    disposables?.push(subscription);
    return subscription;
  };
  private readonly listeners = new Set<(value: T) => void>();

  fire(value: T): void {
    [...this.listeners].forEach((listener) => {
      try {
        listener(value);
      } catch {
        // Presentation listeners cannot compromise manager process ownership.
      }
    });
  }

  dispose(): void {
    this.listeners.clear();
  }
}

function createSnapshot(snapshot: ManagedSessionSnapshot): ManagedSessionSnapshot {
  return Object.freeze({
    ...snapshot,
    launchedImportIds: Object.freeze([...snapshot.launchedImportIds]),
    launchedAddDirPaths: Object.freeze([...snapshot.launchedAddDirPaths])
  });
}

/** Extracts the literal directory values that the managed process receives. */
function extractAddDirPaths(args: readonly string[]): readonly string[] {
  const paths: string[] = [];
  for (let index = 0; index < args.length - 1; index += 1) {
    if (args[index] === "--add-dir") {
      paths.push(args[index + 1]!);
      index += 1;
    }
  }
  return Object.freeze(paths);
}

/** Schedules a cancellable diagnostic callback when VS Code does not provide a scheduler. */
function scheduleTimeout(callback: () => void, delayMs: number): vscode.Disposable {
  const timeout = setTimeout(callback, delayMs);
  return { dispose: () => clearTimeout(timeout) };
}
