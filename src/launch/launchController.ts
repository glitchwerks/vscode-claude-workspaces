import type { SavedComposerSession } from "../composer/composerTypes";
import type { ManagedSessionSnapshot } from "../sessions/sessionTypes";
import { isCanonicalUuid } from "../sessions/resumableSessionValidation";
import type { WorkspaceSetupService, ClaudeWorkspacesCommandId } from "../activation";
import type { WorkspaceSetupRoot } from "../config/setupController";
import { reconcileConfig, type WorkspaceConfig } from "../config/workspaceConfig";
import type { ExtensionCommandsApi, ExtensionNotificationsApi } from "../extension";
import type { OutputLogger } from "../logging/outputLogger";
import type { SessionManager } from "../sessions/sessionManager";
import type { SessionNotification } from "../sessions/sessionTypes";
import type { WorkspaceModel } from "../workspace/workspaceModel";
import { type LaunchRequest, type LaunchSpec, type RootAvailability, planLaunch } from "./launchPlanner";
import type { ClaudeCapabilities, ClaudeCapabilityProbe } from "./claudeCapabilities";
import { planNewClaudeSession, planResumedClaudeSession } from "./sessionLaunch";
import type { ResumableSessionStore, ResumableSessionSnapshot } from "../sessions/resumableSessionStore";

type PersistenceSupport = "supported" | "unsupported" | "failed";
type HookSettingsAdmission = { path: string | undefined; failure?: "unsupported" | "failed" };

interface LaunchControllerDependencies {
  readonly store: ResumableSessionStore;
  readonly forgetComposerState?:(uuid:string)=>Promise<void>;
  readonly confirmForgetSession: (session: ResumableSessionSnapshot, recoveredDirectory?: string) => Promise<boolean>;
  readonly pickTranscriptDirectory: () => Promise<string | undefined>;
  readonly verifyTranscriptDirectory: (uuid: string, directory: string) => Promise<string>;
  readonly deleteTranscript: (uuid: string, configDirectory: string) => Promise<void>;
  readonly resolveTranscriptDirectory: (root: string, environment: NodeJS.ProcessEnv) => Promise<string | undefined>;
  readonly claudeCapabilities: Pick<ClaudeCapabilityProbe, "get">;
  readonly createClaudeSessionId: () => string;
  readonly now: () => number;
  readonly manager: SessionManager;
  readonly logger: OutputLogger;
  readonly setup: WorkspaceSetupService;
  readonly currentWorkspace: () => WorkspaceModel;
  readonly availability: RootAvailability;
  readonly executable: () => string | undefined;
  readonly hooksSettingsPath: () => string | undefined;
  readonly completionPluginPath?: () => string | undefined;
  readonly selectRoot: (roots: readonly WorkspaceSetupRoot[]) => Promise<string | undefined>;
  readonly notifications: ExtensionNotificationsApi;
  readonly commands: ExtensionCommandsApi;
}

/** Resolves current workspace configuration into owned Claude session launches. */
export class LaunchController {
  readonly commandHandlers: Partial<Record<ClaudeWorkspacesCommandId, () => unknown | PromiseLike<unknown>>>;
  private readonly requestsBySpec = new WeakMap<object, LaunchRequest>();
  private readonly resumesBySpec = new WeakMap<object, string>();
  private readonly pendingResumes = new Map<string, Promise<void>>();
  private readonly pendingForgets = new Set<string>();
  private readonly clearWrites = new Map<string, {
    readonly savedId: string;
    readonly nextId: string;
    readonly pending: Promise<boolean>;
  }>();
  private readonly unsavedClearIds = new WeakMap<LaunchSpec, string>();
  private readonly unsavedInitialSessions = new WeakMap<LaunchSpec, ResumableSessionSnapshot>();
  private readonly resumedTranscriptDirectories = new WeakMap<LaunchSpec, string | null>();
  private readonly hookSettingsWarnings = new Set<string>();
  private readonly completionReporterWarnings = new Map<string, Set<string>>();
  private readonly completionReporterSpecs = new WeakSet<LaunchSpec>();

  constructor(private readonly dependencies: LaunchControllerDependencies) {
    this.commandHandlers = {
      "claudeWorkspaces.newSession": () => this.launch({ rootMode: "default" }),
      "claudeWorkspaces.newInFolder": () => this.newInFolder(),
      "claudeWorkspaces.closeSession": () => this.closeActive(),
      "claudeWorkspaces.restartFresh": () => this.restartActive(),
      "claudeWorkspaces.previousSession": () => this.dependencies.manager.activatePrevious(),
      "claudeWorkspaces.nextSession": () => this.dependencies.manager.activateNext(),
      "claudeWorkspaces.configureWorkspace": () => this.configureWorkspace()
    };
  }

  async launch(request: LaunchRequest): Promise<void> {
    const plan = await this.plan(request);
    if (plan === undefined) {
      return;
    }
    await this.launchNewPlan(plan, request);
  }

  /** Reports whether this live launch requested the admitted reporter, without exposing launch arguments. */
  expectsCompletionReporter(sessionId: string): boolean {
    const session = this.dependencies.manager.sessions.find((candidate) => candidate.id === sessionId);
    if (session === undefined || session.state === "closing") {
      return false;
    }
    const spec = this.dependencies.manager.getLaunchSpec(sessionId);
    return spec !== undefined && this.completionReporterSpecs.has(spec);
  }

  /** Exact-root draft recovery never falls back to a different workspace or old conversation. */
  canRestoreDraft(source:Pick<SavedComposerSession,"rootId"|"rootPath">):boolean { return this.hasCurrentRoot(source); }

  isSessionOperationPending(uuid:string):boolean { return this.pendingResumes.has(uuid) || this.pendingForgets.has(uuid); }

  async launchDraftRestore(source:SavedComposerSession):Promise<ManagedSessionSnapshot|undefined> {
    const uuid=source.claudeSessionId;
    if(!isCanonicalUuid(uuid) || !this.canRestoreDraft(source) || this.isSessionOperationPending(uuid) || this.isLive(uuid)
      || this.dependencies.store.sessions.some(session=>session.claudeSessionId===uuid && session.forgetPending))return undefined;
    const release = this.reserveResume(uuid);
    try{
      const request:LaunchRequest={rootMode:"explicit",explicitRoot:source.rootId};
      const plan=await this.plan(request);
      if(plan===undefined || plan.root.id!==source.rootId || plan.cwd!==source.rootPath || !this.canRestoreDraft(source) || this.isLive(uuid))return undefined;
      return await this.launchNewPlan(plan,request,undefined,source);
    }finally{release();}
  }

  /** Assigns fresh identity and persists only a successfully running launch. */
  private async launchNewPlan(plan: LaunchSpec, request: LaunchRequest, replaceId?: string, restoreSource?:SavedComposerSession): Promise<ManagedSessionSnapshot|undefined> {
    // Reuse failures within this operation; the probe may evict them for the next launch.
    const capabilities = this.capabilitiesForLaunch(plan.executable);
    const claudeSessionId = await this.persistenceSupport(capabilities) === "supported"
      ? this.dependencies.createClaudeSessionId()
      : undefined;
    const hooksSettings = await this.hooksSettingsPath(plan.executable, capabilities);
    const completionPluginPath = await this.completionPluginPath(plan.executable, hooksSettings, capabilities);
    const spec = planNewClaudeSession(plan, claudeSessionId, hooksSettings.path, completionPluginPath);
    // Resolve before the PTY can emit a clear signal for the initial identity.
    const transcriptConfigDirectory = isCanonicalUuid(claudeSessionId)
      ? await this.dependencies.resolveTranscriptDirectory(spec.cwd, spec.env) ?? null
      : null;
    if(restoreSource!==undefined && (!isCanonicalUuid(claudeSessionId) || claudeSessionId===restoreSource.claudeSessionId || !this.canRestoreDraft(restoreSource) || this.isLive(restoreSource.claudeSessionId)))return undefined;
    if (completionPluginPath !== undefined) {
      this.completionReporterSpecs.add(spec);
    }
    this.requestsBySpec.set(spec, request);
    if (replaceId !== undefined) {
      await this.dependencies.manager.close(replaceId);
    }
    const session = await this.dependencies.manager.launch(spec, { claudeSessionId });
    if (session?.state === "running" && claudeSessionId !== undefined) {
      const timestamp = new Date(this.dependencies.now()).toISOString();
      const initialSession = {
        claudeSessionId,
        displayName: session.displayName,
        rootId: spec.root.id,
        rootLabel: spec.root.label,
        rootPath: spec.cwd,
        createdAt: timestamp,
        lastLaunchedAt: timestamp,
        transcriptConfigDirectory
      };
      await this.dependencies.store.upsert(initialSession).then(
        () => this.dependencies.logger.persistenceWrite("create", "success", claudeSessionId),
        () => {
          this.unsavedInitialSessions.set(spec, initialSession);
          this.dependencies.logger.persistenceWrite("create", "failed", claudeSessionId);
        }
      );
    }
    return session;
  }

  /** Replaces the saved identity after a matched native /clear lifecycle. */
  recordSessionClear(id: string, previousId: string, nextId: string): Promise<boolean> {
    const session = this.dependencies.manager.sessions.find((candidate) => candidate.id === id);
    const spec = this.dependencies.manager.getLaunchSpec(id);
    if (session?.claudeSessionId !== previousId || spec === undefined || this.clearWrites.has(id) ||
        !isCanonicalUuid(nextId) || this.isLive(nextId)) {
      return Promise.resolve(false);
    }
    const savedId = this.unsavedClearIds.get(spec) ?? previousId;
    const resumedTranscriptDirectory = this.resumedTranscriptDirectories.get(spec);
    const replace = async () => {
      const result = await this.dependencies.store.replaceSessionId(savedId, nextId, resumedTranscriptDirectory);
      const unsaved = this.unsavedInitialSessions.get(spec);
      if (result !== "missing-source" || unsaved === undefined) {
        return result;
      }
      const saved = await this.dependencies.store.insertIfAbsent({
        ...unsaved, claudeSessionId: nextId, displayName: session.displayName
      });
      return saved ? "replaced" : "destination-exists";
    };
    const pending = replace().catch(replace).then(
      (result) => {
        if (result === "destination-exists") {
          return false;
        }
        this.unsavedClearIds.delete(spec);
        if (result === "replaced") {
          this.unsavedInitialSessions.delete(spec);
          if (this.resumesBySpec.get(spec) === savedId) {
            this.resumesBySpec.set(spec, nextId);
          }
          this.dependencies.logger.persistenceWrite("clear", "success", nextId);
        }
        this.dependencies.manager.replaceClaudeSessionId(id, previousId, nextId);
        return result === "replaced";
      },
      () => {
        // The next clear can still move the last saved entry after storage recovers.
        this.unsavedClearIds.set(spec, savedId);
        this.dependencies.manager.replaceClaudeSessionId(id, previousId, nextId);
        this.dependencies.logger.persistenceWrite("clear", "failed", nextId);
        return false;
      }
    ).finally(() => this.clearWrites.delete(id));
    this.clearWrites.set(id, { savedId, nextId, pending });
    return pending;
  }

  /** Persists the manager's accepted display name for an identified live session. */
  async renameSession(id: string, displayName: string): Promise<void> {
    this.dependencies.manager.rename(id, displayName);
    const session = this.dependencies.manager.sessions.find((candidate) => candidate.id === id);
    const savedId = session === undefined ? null : this.savedSessionId(session);
    if (session !== undefined && savedId !== null) {
      const transition = this.clearWrites.get(id);
      const claudeSessionId = transition !== undefined && await transition.pending
        ? transition.nextId : savedId;
      try {
        await this.dependencies.store.rename(claudeSessionId, session.displayName);
        this.dependencies.logger.persistenceWrite("rename", "success", claudeSessionId);
      } catch (error) {
        this.dependencies.logger.persistenceWrite("rename", "failed", claudeSessionId);
        throw error;
      }
    }
  }

  /** Deletes the confirmed inactive session's transcript and then its workspace data. */
  async forgetSession(claudeSessionId: string): Promise<void> {
    const exit = this.getPendingSessionExit(claudeSessionId);
    if (exit !== undefined) {
      await exit;
    }
    const stored = this.dependencies.store.sessions.find((session) => session.claudeSessionId === claudeSessionId);
    if (
      stored === undefined || this.isSessionOperationPending(claudeSessionId) || this.isLive(claudeSessionId)
    ) {
      return;
    }
    this.pendingForgets.add(claudeSessionId);
    let failureMessage = "Claude session could not be forgotten.";
    try {
      let recoveredDirectory: string | undefined;
      if (stored.transcriptConfigDirectory === null) {
        failureMessage = "The Claude configuration folder could not be opened. Choose Forget Session to retry.";
        const selectedDirectory = await this.dependencies.pickTranscriptDirectory();
        if (selectedDirectory === undefined) {
          return;
        }
        failureMessage = "The Claude transcript location could not be verified in the selected folder. Choose Forget Session to try another folder.";
        recoveredDirectory = await this.dependencies.verifyTranscriptDirectory(claudeSessionId, selectedDirectory);
        failureMessage = "Claude session could not be forgotten.";
      }
      if (!await this.dependencies.confirmForgetSession(stored, recoveredDirectory) || this.isLive(claudeSessionId) ||
          !this.dependencies.store.sessions.some((session) => session.claudeSessionId === claudeSessionId)) {
        return;
      }
      const configDirectory = recoveredDirectory ?? (stored.transcriptConfigDirectory === undefined
        ? await this.dependencies.resolveTranscriptDirectory(stored.rootPath, process.env)
        : stored.transcriptConfigDirectory);
      if (typeof configDirectory !== "string") {
        failureMessage = "The Claude transcript location could not be verified.";
        throw new Error(failureMessage);
      }
      if (!stored.forgetPending || recoveredDirectory !== undefined) {
        // Persist the retry entry before an irreversible filesystem operation.
        await this.dependencies.store.updateExisting({
          ...stored, forgetPending: true, transcriptConfigDirectory: configDirectory
        });
      }
      failureMessage = "The Claude transcript could not be deleted safely. Choose Forget Session to retry.";
      await this.dependencies.deleteTranscript(claudeSessionId, configDirectory);
      failureMessage = "Claude session data could not be cleared. Choose Forget Session to retry.";
      await this.dependencies.forgetComposerState?.(claudeSessionId);
      await this.dependencies.store.forget(claudeSessionId);
      this.dependencies.logger.persistenceWrite("forget", "success", claudeSessionId);
    } catch {
      this.dependencies.logger.persistenceWrite("forget", "failed", claudeSessionId);
      void this.handleAction(this.dependencies.notifications.showErrorMessage(
        failureMessage,
        "Open Logs"
      ), undefined).catch((error: unknown) => this.dependencies.logger.startupError(error));
    } finally {
      this.pendingForgets.delete(claudeSessionId);
    }
  }

  /** Resumes only store-owned identities whose exact root is still in this workspace. */
  async resumeSession(claudeSessionId: string): Promise<void> {
    const exit = this.getPendingSessionExit(claudeSessionId);
    if (exit !== undefined) {
      await exit;
    }
    const stored = this.dependencies.store.sessions.find((session) => session.claudeSessionId === claudeSessionId);
    this.dependencies.logger.resumeRequested(stored?.claudeSessionId);
    if (stored === undefined) {
      this.dependencies.logger.resumeRejected("unknown-session");
      return;
    }
    if (stored.forgetPending || this.pendingForgets.has(claudeSessionId)) {
      this.dependencies.logger.resumeRejected("forget-pending", stored.claudeSessionId);
      await this.dependencies.notifications.showWarningMessage("Forgetting this Claude session is in progress. Use Forget Session to finish.");
      return;
    }
    if (this.pendingResumes.has(claudeSessionId) || this.isLive(claudeSessionId)) {
      this.dependencies.logger.resumeRejected("already-live", stored.claudeSessionId);
      await this.dependencies.notifications.showWarningMessage("This Claude session is already live.");
      return;
    }
    // Reserve before any asynchronous boundary so rapid requests cannot launch duplicate PTYs.
    const release = this.reserveResume(claudeSessionId);
    try {
      if (!this.hasCurrentRoot(stored)) {
        this.reportResumeFailure(claudeSessionId, true);
        return;
      }
      const executable = this.dependencies.executable()?.trim() || "claude";
      let capabilities = this.capabilitiesForLaunch(executable);
      const executableSupport = await this.persistenceSupport(capabilities);
      if (executableSupport !== "supported") {
        this.reportPersistenceResumeFailure(claudeSessionId, executableSupport);
        return;
      }
      const plan = await this.plan({ rootMode: "explicit", explicitRoot: stored.rootId }, stored);
      if (plan === undefined) {
        return;
      }
      if (plan.executable !== executable) {
        capabilities = this.capabilitiesForLaunch(plan.executable);
        const plannedExecutableSupport = await this.persistenceSupport(capabilities);
        if (plannedExecutableSupport !== "supported") {
          this.reportPersistenceResumeFailure(claudeSessionId, plannedExecutableSupport);
          return;
        }
      }
      // Recheck after planning/probing: configuration UI and filesystem checks may yield to root changes.
      if (!this.hasCurrentRoot(stored) || plan.root.id !== stored.rootId || plan.cwd !== stored.rootPath) {
        this.reportResumeFailure(claudeSessionId, true);
        return;
      }
      const hooksSettings = await this.hooksSettingsPath(plan.executable, capabilities);
      const completionPluginPath = await this.completionPluginPath(plan.executable, hooksSettings, capabilities);
      const spec = planResumedClaudeSession(
        plan,
        claudeSessionId,
        hooksSettings.path,
        completionPluginPath
      );
      const transcriptDirectory = await this.dependencies.resolveTranscriptDirectory(spec.cwd, spec.env) ?? null;
      if (!this.hasCurrentRoot(stored)) {
        this.reportResumeFailure(claudeSessionId, true);
        return;
      }
      if (!this.dependencies.store.sessions.some((session) => session.claudeSessionId === claudeSessionId) ||
          this.isLive(claudeSessionId)) {
        return;
      }
      // Resume may launch in a different profile. A matched clear proves that the
      // replacement conversation belongs there; the requested session stays pinned.
      this.resumedTranscriptDirectories.set(spec, transcriptDirectory);
      if (completionPluginPath !== undefined) {
        this.completionReporterSpecs.add(spec);
      }
      this.resumesBySpec.set(spec, claudeSessionId);
      const session = await this.dependencies.manager.launch(spec, {
        claudeSessionId, displayName: stored.displayName, notifyOnUnexpectedExit: true
      });
      if (session?.state === "running") {
        // This records a launch, not CLI acceptance; a later process failure does not roll it back.
        await this.dependencies.store.updateExisting({
          ...stored, displayName: session.displayName, rootLabel: spec.root.label,
          lastLaunchedAt: new Date(this.dependencies.now()).toISOString()
        }).then(
          () => this.dependencies.logger.persistenceWrite("resume", "success", claudeSessionId),
          () => this.dependencies.logger.persistenceWrite("resume", "failed", claudeSessionId)
        );
      }
    } finally {
      release();
    }
  }

  /** Lets recovery wait until a failed resume has released its session identity. */
  private reserveResume(claudeSessionId: string): () => void {
    let resolve!: () => void;
    this.pendingResumes.set(claudeSessionId, new Promise<void>((done) => { resolve = done; }));
    return () => {
      this.pendingResumes.delete(claudeSessionId);
      resolve();
    };
  }

  /** Waits for an observed PTY exit by its native identity or its last saved identity. */
  private getPendingSessionExit(claudeSessionId: string): Promise<void> | undefined {
    const manager = this.dependencies.manager;
    const direct = manager.getClaudeSessionExit(claudeSessionId);
    if (direct !== undefined) {
      return direct;
    }
    const alias = manager.sessions.find((session) => this.savedSessionId(session) === claudeSessionId);
    return alias?.claudeSessionId == null ? undefined : manager.getClaudeSessionExit(alias.claudeSessionId);
  }

  /** Checks owned live sessions, including provisional and closing records. */
  private isLive(claudeSessionId: string): boolean {
    return this.dependencies.manager.sessions.some((session) =>
      session.claudeSessionId === claudeSessionId || this.savedSessionId(session) === claudeSessionId
    ) ||
      [...this.clearWrites.values()].some(({ savedId, nextId }) =>
        savedId === claudeSessionId || nextId === claudeSessionId
      );
  }

  private savedSessionId(session: ManagedSessionSnapshot): string | null {
    const spec = this.dependencies.manager.getLaunchSpec(session.id);
    return (spec === undefined ? undefined : this.unsavedClearIds.get(spec)) ?? session.claudeSessionId;
  }

  /** Requires both workspace identity and exact filesystem path; no fallback or path normalization. */
  private hasCurrentRoot(stored: Pick<ResumableSessionSnapshot,"rootId"|"rootPath">): boolean {
    const workspace = this.dependencies.currentWorkspace();
    return workspace.isEligible && workspace.roots.some((root) =>
      root.id === stored.rootId && root.uri.fsPath === stored.rootPath
    );
  }

  /** Captures one probe, including synchronous errors, for reuse by this launch. */
  private async capabilitiesForLaunch(executable: string): Promise<ClaudeCapabilities> {
    return this.dependencies.claudeCapabilities.get(executable);
  }

  /** Keeps normal launches available even when the configured CLI cannot advertise persistence. */
  private async persistenceSupport(capabilities: Promise<ClaudeCapabilities>): Promise<PersistenceSupport> {
    this.dependencies.logger.capabilityStarted();
    let support: PersistenceSupport;
    try {
      support = (await capabilities).sessionPersistence
        ? "supported"
        : "unsupported";
    } catch {
      support = "failed";
    }
    this.dependencies.logger.capabilityResult(support);
    if (support !== "supported") {
      this.dependencies.logger.startupError(new Error(
        "Session persistence skipped: unsupported flags or failed capability probe."
      ));
    }
    return support;
  }

  /** Enables extension-owned hooks only when the executable advertises settings-file support. */
  private async hooksSettingsPath(executable: string, capabilities: Promise<ClaudeCapabilities>): Promise<HookSettingsAdmission> {
    let reason: "unsupported" | "failed";
    try {
      if ((await capabilities).settingsFile) {
        return { path: this.dependencies.hooksSettingsPath() };
      }
      reason = "unsupported";
    } catch {
      reason = "failed";
    }
    if (!this.hookSettingsWarnings.has(executable)) {
      this.hookSettingsWarnings.add(executable);
      this.dependencies.logger.attentionHooksDisabled(reason);
    }
    return { path: undefined, failure: reason };
  }

  private async completionPluginPath(
    executable: string, hooksSettings: HookSettingsAdmission, capabilities: Promise<ClaudeCapabilities>
  ): Promise<string | undefined> {
    // An unavailable host attention channel is intentional; CLI incompatibility still needs a notice.
    if (this.dependencies.completionPluginPath === undefined || this.dependencies.hooksSettingsPath() === undefined) {
      return undefined;
    }
    let support: string;
    if (hooksSettings.failure !== undefined) {
      // Failed cache entries are evicted; preserve this launch's admission rather than retrying it here.
      support = hooksSettings.failure === "failed" ? "failed" : "settings-unsupported";
    } else if (hooksSettings.path === undefined) {
      return undefined;
    } else {
      try {
        support = (await capabilities).completionReporter ?? "unsupported";
      } catch {
        support = "failed";
      }
    }
    if (support === "available") {
      this.completionReporterWarnings.delete(executable);
      return this.dependencies.completionPluginPath();
    }
    const warnedReasons = this.completionReporterWarnings.get(executable) ?? new Set<string>();
    if (warnedReasons.has(support)) {
      return undefined;
    }
    warnedReasons.add(support);
    this.completionReporterWarnings.set(executable, warnedReasons);
    const detail = support === "remote-disabled"
      ? "Anthropic has disabled installed mods in this process."
      : support === "disabled" ? "Claude hooks or mods are disabled by settings or policy."
        : support === "failed" ? "The completion reporter availability check failed."
          : support === "settings-unsupported" ? "This Claude executable does not support settings-file hooks."
          : "Claude Code 2.1.287 or later is required.";
    void this.dependencies.notifications.showWarningMessage(`Background activity tracking is unavailable. ${detail}`);
    return undefined;
  }

  /** Distinguishes a confirmed unsupported CLI from an inconclusive capability probe. */
  private reportPersistenceResumeFailure(
    claudeSessionId: string,
    support: Exclude<PersistenceSupport, "supported">
  ): void {
    if (support === "unsupported") {
      this.reportResumeFailure(
        claudeSessionId,
        false,
        "This Claude executable does not support session resumption.",
        "unsupported"
      );
    } else {
      this.reportResumeFailure(claudeSessionId, false);
    }
  }

  /** Offers recovery without deleting stale metadata on dismissal. */
  private reportResumeFailure(
    claudeSessionId: string,
    rootFailure: boolean,
    message?: string,
    reason: "unsupported" | "process-failed" = "process-failed"
  ): void {
    this.dependencies.logger.resumeRejected(rootFailure ? "root-unavailable" : reason, claudeSessionId);
    void this.handleResumeAction(this.dependencies.notifications.showErrorMessage(
      message ?? (rootFailure ? "The saved session's workspace root is unavailable or has changed." : "Claude session could not be resumed."),
      "Start New", "Forget Session", rootFailure ? "Configure Workspace…" : "Open Logs"
    ), claudeSessionId).catch((error: unknown) => this.dependencies.logger.startupError(error));
  }

  /** Handles one resume recovery choice through the current host-owned services. */
  private async handleResumeAction(response: PromiseLike<string | undefined>, claudeSessionId: string): Promise<void> {
    const action = await response;
    if (action === "Start New") {
      await this.launch({ rootMode: "default" });
    } else if (action === "Forget Session") {
      await this.pendingResumes.get(claudeSessionId);
      await this.forgetSession(claudeSessionId);
    } else if (action === "Configure Workspace…") {
      await this.configureWorkspace();
    } else if (action === "Open Logs") {
      this.dependencies.logger.show();
    }
  }

  async newInFolder(): Promise<void> {
    const workspace = this.dependencies.currentWorkspace();
    if (!workspace.isEligible) {
      return;
    }
    const selectedRootId = await this.dependencies.selectRoot(workspace.roots);
    if (selectedRootId !== undefined) {
      await this.launch({ rootMode: "explicit", explicitRoot: selectedRootId });
    }
  }

  async closeActive(): Promise<void> {
    const id = this.dependencies.manager.activeSessionId;
    if (id !== undefined) {
      await this.dependencies.manager.close(id);
    }
  }

  async restartActive(): Promise<void> {
    const id = this.dependencies.manager.activeSessionId;
    if (id !== undefined) {
      await this.restartFresh(id);
    }
  }

  async restartFresh(id: string): Promise<void> {
    const session = this.dependencies.manager.sessions.find((candidate) => candidate.id === id);
    if (session === undefined) {
      return;
    }
    const request: LaunchRequest = { rootMode: "explicit", explicitRoot: session.rootId };
    const spec = await this.plan(request);
    if (spec === undefined) {
      return;
    }
    await this.launchNewPlan(spec, request, id);
  }

  async configureWorkspace(): Promise<void> {
    const workspace = this.dependencies.currentWorkspace();
    if (workspace.isEligible) {
      await this.dependencies.setup.configure(workspace.roots);
    }
  }

  notify(notification: SessionNotification): void {
    const claudeSessionId = this.resumesBySpec.get(notification.spec);
    if (claudeSessionId !== undefined &&
        !(notification.kind === "startup-failed" && isExecutableMissing(notification.error))) {
      this.reportResumeFailure(claudeSessionId, false);
      return;
    }
    const request = this.requestsBySpec.get(notification.spec);
    if (notification.kind === "startup-failed" && isExecutableMissing(notification.error)) {
      void this.handleAction(
        this.dependencies.notifications.showErrorMessage(
          "Claude executable was not found.",
          "Configure Executable",
          "Open Logs"
        ),
        undefined
      );
      return;
    }
    void this.handleAction(
      this.dependencies.notifications.showErrorMessage(
        notification.kind === "startup-failed"
          ? "Claude session failed to start."
          : notification.kind === "immediate-nonzero-exit"
            ? "Claude session exited immediately."
            : "Claude session exited unexpectedly.",
        "Retry",
        "Open Logs"
      ),
      request
    );
  }

  private async plan(request: LaunchRequest, resume?: ResumableSessionSnapshot) {
    this.dependencies.logger.launchRequest(request.rootMode, resume !== undefined);
    const workspace = this.dependencies.currentWorkspace();
    if (!workspace.isEligible) {
      if (resume !== undefined) {
        this.reportResumeFailure(resume.claudeSessionId, true);
      }
      return undefined;
    }
    const config = await this.dependencies.setup.ensureConfigured(workspace.roots) as WorkspaceConfig;
    const current = this.dependencies.currentWorkspace();
    if (!current.isEligible) {
      if (resume !== undefined) {
        this.reportResumeFailure(resume.claudeSessionId, true);
      }
      return undefined;
    }
    const sameRoots = workspace.rootIds.length === current.rootIds.length &&
      current.rootIds.every((id, index) => workspace.rootIds[index] === id);
    // The planner needs the saved default to warn when its folder was removed.
    const launchConfig = sameRoots ? config : {
      ...reconcileConfig(config, current.rootIds),
      defaultRootOverride: config.defaultRootOverride
    };
    const executable = this.dependencies.executable()?.trim() || undefined;
    const result = await planLaunch(
      request,
      current.roots,
      launchConfig,
      executable,
      process.env,
      this.dependencies.availability
    );
    if (result.kind === "error") {
      if (resume === undefined) {
        this.reportPlanError(result.error.kind, request.rootMode === "explicit");
      } else {
        this.reportResumeFailure(resume.claudeSessionId, true);
      }
      return undefined;
    }
    result.warnings.forEach((warning) => {
      const message = warning.kind === "default-root-unavailable"
        ? "The configured default root is unavailable; using the first available root."
        : `${warning.skippedRootIds.length} configured import root(s) are unavailable.`;
      void this.dependencies.notifications.showWarningMessage(message);
    });
    this.dependencies.logger.launchPlan(result.spec);
    if (result.spec.skippedImportIds.length > 0) {
      this.dependencies.logger.skippedImports(result.spec.root.id, result.spec.skippedImportIds);
    }
    return result.spec;
  }

  private reportPlanError(kind: string, explicit: boolean): void {
    if (explicit && kind === "root-unavailable") {
      void this.handleAction(
        this.dependencies.notifications.showErrorMessage(
          "The selected workspace root is unavailable.",
          "Configure Workspace"
        ),
        undefined
      );
      return;
    }
    void this.dependencies.notifications.showErrorMessage("No workspace root is available for a Claude session.");
  }

  private async handleAction(
    response: PromiseLike<string | undefined>,
    retryRequest: LaunchRequest | undefined
  ): Promise<void> {
    const action = await response;
    if (action === "Retry" && retryRequest !== undefined) {
      await this.launch(retryRequest);
    } else if (action === "Configure Executable") {
      await this.dependencies.commands.executeCommand(
        "workbench.action.openSettings",
        "claudeWorkspaces.claudeExecutable"
      );
    } else if (action === "Configure Workspace") {
      await this.configureWorkspace();
    } else if (action === "Open Logs") {
      this.dependencies.logger.show();
    }
  }
}

function isExecutableMissing(error: unknown): boolean {
  return (typeof error === "object" && error !== null && "code" in error &&
      (error as { code?: unknown }).code === "ENOENT") ||
    (error instanceof Error && /^File not found: .+/.test(error.message));
}
