import { CompanionRuntime, type CompanionRuntimeOptions } from "./companion/companionRuntime";
import { StopReplyCapture } from "./companion/stopReplyCapture";
import { createStopReplyPreparation } from "./companion/stopReplyPreparation";
import { assessCaptureCapability, qualifiedCaptureBuilds, type CaptureCapabilityMetadata } from "./companion/companionCapabilities";
import * as vscode from "vscode";
import { randomUUID } from "node:crypto";
import { ComposerRuntime } from "./composer/composerRuntime";
import { ComposerStore } from "./composer/composerStore";
import { createClaudeComposerAdapter, type ManagedClaudeComposerAdapter } from "./composer/claudeComposerAdapter";

import {
  openAttentionChannel,
  type AttentionChannel,
  type AttentionChannelOptions,
  type AttentionChannelResult
} from "./attention/attentionChannel";
import { writeAttentionHookSettings } from "./attention/attentionHookSettings";
import { createAttentionNotificationCoordinator } from "./attention/attentionNotificationCoordinator";
import { createAttentionNotificationSelectionHandler } from
  "./attention/attentionNotificationSelection";
import {
  createAttentionSignalProcessor,
  startAttentionChannelWatcher,
  type AttentionSignalProcessor
} from "./attention/attentionSignalWatcher";
import { openSnoreToastActivationServer } from "./attention/snoreToastActivationServer";
import { createSnoreToastActivator } from "./attention/snoreToastActivator";
import {
  createSnoreToastNotificationSink,
  installSnoreToastIdentity,
  type AttentionNotificationSink,
  type SnoreToastLaunch,
  type SnoreToastShortcutFileSystem
} from "./attention/snoreToastNotificationSink";
import {
  activateWorkspace,
  type ClaudeWorkspacesApi,
  type DisposableLike,
  type WorkspaceSetupService
} from "./activation";
import { ConfigurationStore } from "./config/configurationStore";
import { isComposerFileExcluded } from "./composer/composerFileExclusions";
import {
  SetupController,
  type WorkspaceSetupPicker,
  type WorkspaceSetupRoot
} from "./config/setupController";
import {
  showSingleSelectionQuickPick,
  withInitialSelections
} from "./config/setupQuickPick";
import { parseLogLevel } from "./logging/logLevel";
import { OutputLogger } from "./logging/outputLogger";
import { createAttentionDiagnosticCapture } from "./attention/attentionDiagnostics";
import { createTerminalDiagnosticCapture, type TerminalDiagnosticCapture } from "./diagnostics/terminalDiagnostics";
import type { LaunchSpec, RootAvailability } from "./launch/launchPlanner";
import { LaunchController } from "./launch/launchController";
import { ClaudeCapabilityProbe, createNodeClaudeHelpRunner } from "./launch/claudeCapabilities";
import { type ManagedPtyFactory } from "./launch/managedPty";
import { NodePtyFactory } from "./launch/nodePtyAdapter";
import {
  SessionPanelProvider,
  SESSION_VIEW_ID
} from "./panel/sessionPanelProvider";
import type { TerminalFontMetrics } from "./panel/protocol";
import { resolveTerminalFontMetrics } from "./panel/terminalFont";
import { WorkspaceModel } from "./workspace/workspaceModel";
import { SessionManager } from "./sessions/sessionManager";
import type { ManagedSessionSnapshot } from "./sessions/sessionTypes";
import { ResumableSessionStore } from "./sessions/resumableSessionStore";
import { checkConversationEligibility, claudeConfigDirectory } from "./sessions/conversationEligibility";
import {
  canonicalTranscriptDirectory, deleteSessionTranscript, resolveClaudeTranscriptDirectory, verifySessionTranscript
} from "./sessions/sessionTranscript";

let activeCompanionRuntime: CompanionRuntime | undefined;
let activeStopReplyCapture: StopReplyCapture | undefined;
let activeComposerRuntime:ComposerRuntime|undefined;
let activeSessionManager: SessionManager | undefined;
let activeAttentionChannel: AttentionChannel | undefined;
let activeAttentionSignalResources: DisposableLike | undefined;
let reportActiveAttentionCleanupFailure: (() => void) | undefined;
const EARLY_SHUTDOWN_TIMEOUT_MS = 2_000;
const SNORETOAST_APP_ID = "cbeaulieu-gt.ClaudeWorkspaces";
const SNORETOAST_SHORTCUT_PATH = "Claude Workspaces\\Claude Workspaces.lnk";
const SESSION_VIEW_FOCUS_COMMAND_ID = "claudeWorkspaces.sessions.focus";
const WINDOW_FOCUS_COMMAND_ID = "workbench.action.focusWindow";

type HostTerminationSignal = "SIGINT" | "SIGTERM";

export async function activate(
  context: vscode.ExtensionContext
): Promise<ClaudeWorkspacesApi> {
  const runtime = await activateWithDependencies(context);
  return { savedWorkspace: runtime.savedWorkspace };
}

export interface ExtensionCommandsApi {
  executeCommand(commandId: string, ...args: unknown[]): PromiseLike<unknown>;
  registerCommand(
    commandId: string,
    handler: () => unknown | PromiseLike<unknown>
  ): DisposableLike;
}

export interface ExtensionWorkspaceApi {
  readonly workspaceFile: vscode.Uri | undefined;
  readonly workspaceFolders: readonly vscode.WorkspaceFolder[] | undefined;
  getConfiguration?(section: string, scope?:vscode.ConfigurationScope|null): Pick<vscode.WorkspaceConfiguration, "get">;
  onDidChangeWorkspaceFolders(
    listener: () => unknown | PromiseLike<unknown>
  ): DisposableLike;
  onDidChangeConfiguration?(
    listener: (event: Pick<vscode.ConfigurationChangeEvent, "affectsConfiguration">) => unknown
  ): DisposableLike;
}

/** Registers the session panel through an injectable VS Code view boundary. */
export interface ExtensionViewsApi {
  registerWebviewViewProvider(
    viewId: string,
    provider: vscode.WebviewViewProvider,
    options?: NonNullable<Parameters<typeof vscode.window.registerWebviewViewProvider>[2]>
  ): DisposableLike;
}

const SESSION_VIEW_REGISTRATION_OPTIONS = {
  webviewOptions: { retainContextWhenHidden: true }
} satisfies NonNullable<Parameters<typeof vscode.window.registerWebviewViewProvider>[2]>;

/** An injected panel provider whose lifecycle activation adopts with the extension context. */
export interface OwnedPanelProvider extends vscode.WebviewViewProvider, vscode.Disposable {}

export interface ExtensionActivationDependencies {
  /** Trusted synthetic qualification/resource seams; production uses actual host identity and no qualified builds. */
  readonly companion?: Pick<CompanionRuntimeOptions, "capture" | "qualifiedBuilds" | "now" | "schedule"> & Partial<Pick<CompanionRuntimeOptions, "capability">>;
  readonly composerAdapter?:ManagedClaudeComposerAdapter;
  readonly createClaudeSessionId?: () => string;
  readonly claudeCapabilities?: Pick<ClaudeCapabilityProbe, "get"> & Partial<Pick<ClaudeCapabilityProbe, "observedVersion">>;
  readonly now?: () => number;
  readonly commands?: ExtensionCommandsApi;
  readonly workspace?: ExtensionWorkspaceApi;
  readonly setup?: WorkspaceSetupService;
  readonly logger?: OutputLogger;
  readonly loggerFactory?: () => OutputLogger;
  readonly reportSetupError?: (error: unknown) => void;
  readonly views?: ExtensionViewsApi;
  readonly panelProvider?: OwnedPanelProvider;
  readonly ptyFactory?: ManagedPtyFactory;
  readonly availability?: RootAvailability;
  readonly selectRoot?: (roots: readonly WorkspaceSetupRoot[]) => Promise<string | undefined>;
  readonly pickTranscriptDirectory?: () => Promise<string | undefined>;
  readonly notifications?: ExtensionNotificationsApi;
  readonly lifecycle?: ExtensionLifecycleApi;
  readonly executable?: () => string | undefined;
  readonly terminalFont?: TerminalFontMetrics;
  readonly attentionHost?: Readonly<{
    platform: NodeJS.Platform;
    remoteName?: string;
    processId: number;
  }>;
  readonly attentionChannelFactory?: (
    options: AttentionChannelOptions
  ) => Promise<AttentionChannelResult>;
  readonly isWindowFocused?: () => boolean;
  readonly attentionNotifications?: AttentionNotificationSink;
  readonly snoreToastLaunch?: SnoreToastLaunch;
  readonly snoreToastShortcutFileSystem?: SnoreToastShortcutFileSystem;
}

/** Host orchestration access for dependency-injected activation; not returned by activate(). */
export interface ExtensionRuntimeApi extends ClaudeWorkspacesApi {
  readonly launchController: LaunchController;
  readonly resumableSessions: ResumableSessionStore;
}

/** Presentation boundary for launch feedback. */
export interface ExtensionNotificationsApi {
  showWarningMessage(message: string, ...items: string[]): PromiseLike<string | undefined>;
  showModalWarningMessage?(message: string, detail: string, action: string): PromiseLike<string | undefined>;
  showErrorMessage(message: string, ...items: string[]): PromiseLike<string | undefined>;
}

/** Explicit host shutdown signals that initiate owned PTY cleanup before disposal. */
export interface ExtensionLifecycleApi {
  onTerminationSignal(listener: (signal: HostTerminationSignal) => void): DisposableLike;
  schedule(callback: () => void, delayMs: number): DisposableLike;
  reemit(signal: HostTerminationSignal): void;
}

/** Activates through injectable VS Code boundaries used by extension-host tests. */
export async function activateWithDependencies(
  context: vscode.ExtensionContext,
  dependencies: ExtensionActivationDependencies = {}
): Promise<ExtensionRuntimeApi> {
  const commands = dependencies.commands ?? createExtensionCommandsApi();
  const workspaceApi = dependencies.workspace ?? createExtensionWorkspaceApi();
  const views = dependencies.views ?? createExtensionViewsApi();
  const ownsLogger = dependencies.logger === undefined;
  const logger = dependencies.logger ?? dependencies.loggerFactory?.() ?? new OutputLogger(
    vscode.window.createOutputChannel("Claude Workspaces")
  );
  const updateLoggerLevel = (): void => {
    const configuration = workspaceApi.getConfiguration?.("claudeWorkspaces");
    const value = configuration?.get<unknown>("logLevel");
    const executable = configuration?.get<unknown>("claudeExecutable");
    const level = parseLogLevel(value);
    logger.setLevel(level);
    logger.configurationSummary(
      workspaceApi.workspaceFolders?.length ?? 0,
      workspaceApi.workspaceFile?.scheme === "file",
      level,
      typeof executable === "string" && executable.trim().length > 0
    );
  };
  updateLoggerLevel();
  const activityDiagnostics = createAttentionDiagnosticCapture((message) => logger.attentionDiagnostic(message));
  let sidebarProvider: SessionPanelProvider | undefined;
  let panelRegistered!: () => void;
  const panelReady = new Promise<void>((resolve) => { panelRegistered = resolve; });
  const terminalDiagnostics = createTerminalDiagnosticCapture((message) => {
    logger.terminalDiagnostic(message);
    sidebarProvider?.refreshTerminalDiagnostics();
  }, { activeSessionId: () => manager.activeSessionId });
  const configurationListener = workspaceApi.onDidChangeConfiguration?.((event) => {
    if (event.affectsConfiguration("claudeWorkspaces.logLevel")) {
      updateLoggerLevel();
    }
  });
  const attentionChannel = await activateAttentionChannel(context, dependencies, logger);
  let hooksSettingsPath = await activateAttentionHookSettings(
    context,
    attentionChannel,
    logger
  );
  const currentWorkspace = (): WorkspaceModel =>
    WorkspaceModel.from(
      workspaceApi.workspaceFile,
      workspaceApi.workspaceFolders
    );
  const workspace = currentWorkspace();
  const setup =
    dependencies.setup ??
    new SetupController(
      new ConfigurationStore(context.workspaceState, (message) => {
        logger.configurationReset(new Error(message));
        console.error(message);
      }),
      dependencies.panelProvider !== undefined ? createWorkspaceSetupPicker() : {
        edit: async (roots, config, save) => {
          await panelReady;
          const rootsStillCurrent = (): boolean => {
            const model = currentWorkspace();
            return model.isEligible && model.roots.length === roots.length &&
              roots.every(({ id }, index) => id === model.roots[index]?.id);
          };
          const panel = sidebarProvider;
          if (panel === undefined || !rootsStillCurrent()) {
            return undefined;
          }
          const result = panel.editWorkspaceConfiguration(roots, config, async (draft) => {
            if (!rootsStillCurrent()) {
              throw new Error("Workspace folders changed while editing configuration.");
            }
            return save(draft);
          });
          try {
            await commands.executeCommand(SESSION_VIEW_FOCUS_COMMAND_ID);
          } catch (error) {
            panel.cancelWorkspaceConfiguration();
            throw error;
          }
          return result;
        }
      }
    );
  const notifications = dependencies.notifications ?? createNotificationsApi();
  const store = new ResumableSessionStore(context.workspaceState, (message) =>
    logger.configurationReset(new Error(message))
  );
  const now = dependencies.now ?? (() => Date.now());
  const composerStore=new ComposerStore(context.workspaceState);
  let sessionViewVisible = false;
  let flushAttentionSignals: (() => Promise<void>) | undefined;
  // The factory is constructed first and retains this local slot across shutdown.
  // eslint-disable-next-line prefer-const
  let companionRuntime: CompanionRuntime | undefined;
  const baseFactory = dependencies.ptyFactory ?? new NodePtyFactory();
  const captureMetadata = new WeakMap<LaunchSpec, CaptureCapabilityMetadata>();
  const captureQualifications = dependencies.companion?.qualifiedBuilds ?? qualifiedCaptureBuilds;
  const unknownCaptureMetadata = ():CaptureCapabilityMetadata => ({
    platform: process.platform, arch: process.arch, remoteName: vscode.env.remoteName ?? null,
    vscodeVersion: vscode.version, cliVersion: null, cliBuild: null,
    pluginAvailable: hooksSettingsPath !== undefined, schemaVersion: 1
  });
  const manager:SessionManager = new SessionManager({
    terminalDiagnostics,
    prepareLaunch:async(spec,session)=>{
      const composerSpec = await composerRuntime.prepareLaunch(spec,session);
      const target = composerRuntime.targetFor(session.id);
      const composed = await prepareStopReply(composerSpec, hooksSettingsPath, target);
      const unknown = unknownCaptureMetadata();
      const host = assessCaptureCapability(unknown, []);
      try {
        if (dependencies.companion?.capability === undefined && target && captureQualifications.length > 0 &&
            !host.available && host.reason === "UNQUALIFIED_BUILD") {
          try {
            // The activation-wide probe memoizes success; capture needs this final launch's observed release.
            const probe = dependencies.claudeCapabilities ?? new ClaudeCapabilityProbe(createNodeClaudeHelpRunner(
              5_000, {modProbeDirectory:attentionChannel?.path, environment:composed.env}
            ));
            const metadata = await probe.get(composed.executable);
            const current = composerRuntime.targetFor(session.id);
            if (current?.claudeSessionId === target.claudeSessionId && current.generation === target.generation &&
                metadata.completionReporter === "available" && typeof metadata.version === "string" &&
                /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(metadata.version)) {
              // C4 cliBuild is the exact release label, not a hash or immutable executable attestation.
              captureMetadata.set(composed, {...unknown, cliVersion:metadata.version, cliBuild:metadata.version,
                pluginAvailable:hooksSettingsPath !== undefined});
            }
          } catch { /* Unknown metadata disables capture; ordinary launch remains available. */ }
        }
        return await companionRuntime?.prepareLaunch(composed,session) ?? composed;
      } finally {
        captureMetadata.delete(composed);
      }
    },
    beforeTerminate:()=>composerRuntime?.controller.flush() ?? Promise.resolve(),
    flushSessionSignals: (session, spec) =>
      session.claudeSessionId !== null && hooksSettingsPath !== undefined &&
        spec.args[0] === "--settings" && spec.args[1] === hooksSettingsPath
        ? flushAttentionSignals?.() : undefined,
    ptyFactory: {spawn: spec => companionRuntime?.observeSpawn(baseFactory,spec) ?? baseFactory.spawn(spec)},
    createId: () => randomUUID(),
    now,
    logger,
    notifications: { notify: (notification) => controller?.notify(notification) },
    isSessionViewVisible: () => sessionViewVisible,
    ...(attentionChannel === undefined ? {} : { attentionChannelPath: attentionChannel.path })
  });
  let attentionSignalResources: DisposableLike | undefined;
  let attentionSignalProcessor: AttentionSignalProcessor | undefined;
  if (attentionChannel !== undefined) {
    const notificationResources: DisposableLike[] = [];
    let attentionNotifications = dependencies.attentionNotifications;
    if (attentionNotifications === undefined) {
      const executablePath = vscode.Uri.joinPath(
        context.extensionUri,
        "media",
        "attention",
        "snoretoast",
        "SnoreToast.exe"
      ).fsPath;
      try {
        await installSnoreToastIdentity({
          executablePath,
          appId: SNORETOAST_APP_ID,
          shortcutPath: SNORETOAST_SHORTCUT_PATH,
          ...(dependencies.snoreToastShortcutFileSystem === undefined
            ? {}
            : { shortcutFileSystem: dependencies.snoreToastShortcutFileSystem }),
          ...(dependencies.snoreToastLaunch === undefined
            ? {}
            : { launch: dependencies.snoreToastLaunch })
        });
      } catch {
        logger.attentionNotificationFailure();
        attentionNotifications = { notify: () => undefined };
      }
      if (attentionNotifications === undefined) {
        let activationServer;
        let keepActivationAlive: (() => void) | undefined;
        try {
          const liveSessionIds = new Set<string>();
          activationServer = await openSnoreToastActivationServer({
            isSessionLive: (sessionId) => liveSessionIds.has(sessionId),
            onError: () => logger.attentionNotificationFailure(),
            onCallback: (action, matched) => logger.attentionNotificationCallback(action, matched)
          });
          notificationResources.push(activationServer);
          const activator = createSnoreToastActivator({
            executablePath,
            hasPendingNotifications: activationServer.hasPendingNotifications,
            onError: () => logger.attentionNotificationFailure(),
            ...(dependencies.snoreToastLaunch === undefined
              ? {}
              : { launch: dependencies.snoreToastLaunch })
          });
          notificationResources.push(activator);
          const synchronizeSessionNotifications = (sessions: readonly ManagedSessionSnapshot[]): void => {
            liveSessionIds.clear();
            for (const session of sessions) {
              if (session.state !== "closing") { liveSessionIds.add(session.id); }
            }
            // Prune closed correlations and stop owned helpers without awaiting the next renewal.
            activator.ensureRunning();
          };
          synchronizeSessionNotifications(manager.sessions);
          notificationResources.push(manager.onDidChangeSessions(synchronizeSessionNotifications));
          keepActivationAlive = activator.ensureRunning;
        } catch {
          logger.attentionNotificationFailure();
        }
        attentionNotifications = createSnoreToastNotificationSink({
          executablePath,
          appId: SNORETOAST_APP_ID,
          ...(activationServer === undefined ? {} : { activationServer }),
          ...(keepActivationAlive === undefined ? {} : { keepActivationAlive }),
          onError: () => logger.attentionNotificationFailure(),
          ...(dependencies.snoreToastLaunch === undefined
            ? {}
            : { launch: dependencies.snoreToastLaunch })
        });
      }
    }
    const selectNotificationSession = createAttentionNotificationSelectionHandler({
      sessions: () => manager.sessions,
      isPanelAvailable: () => currentWorkspace().isEligible,
      revealPanel: async () => {
        logger.attentionNotificationEvent("panel-focus-requested");
        await commands.executeCommand(SESSION_VIEW_FOCUS_COMMAND_ID);
        logger.attentionNotificationEvent("panel-focus-completed");
      },
      activateSession: (sessionId) => {
        manager.activate(sessionId);
        if (manager.activeSessionId === sessionId) {
          logger.attentionNotificationEvent("session-activated");
        }
      },
      requestWindowAttention: async () => {
        logger.attentionNotificationEvent("window-focus-requested");
        await commands.executeCommand(WINDOW_FOCUS_COMMAND_ID);
        logger.attentionNotificationEvent("window-focus-completed");
      },
      focusSession: (sessionId) => {
        sidebarProvider?.focusSession(sessionId);
        logger.attentionNotificationEvent("terminal-focus-requested");
      },
      showWarning: (message) => notifications.showWarningMessage(message)
    });
    const selectionSubscription = attentionNotifications.onDidSelect?.((sessionId) => {
      void selectNotificationSession(sessionId).catch(() =>
        logger.attentionNotificationFailure()
      );
    });
    if (selectionSubscription !== undefined) {
      notificationResources.push(selectionSubscription);
    }
    const isWaitingSessionNotificationEnabled = (): boolean =>
      workspaceApi.getConfiguration?.("claudeWorkspaces")
        .get<boolean>("waitingSessionNotifications", true) ?? true;
    const coordinateNotification = createAttentionNotificationCoordinator({
      sessions: () => manager.sessions,
      isWindowFocused: dependencies.isWindowFocused ?? (() => vscode.window.state.focused),
      isNotificationsEnabled: isWaitingSessionNotificationEnabled,
      notify: (notification) => {
        logger.attentionNotificationEvent("launch-requested");
        attentionNotifications.notify(notification);
      },
      onError: () => logger.attentionNotificationFailure()
    });
    const processor = createAttentionSignalProcessor(
      manager,
      coordinateNotification,
      (sessionId) => sessionViewVisible && manager.activeSessionId === sessionId,
      (sessionId) => {
        if (!controller.expectsCompletionReporter(sessionId)) {
          return;
        }
        void notifications.showWarningMessage(
        "Background activity tracking is unavailable: the completion reporter did not load. " +
        "Claude safe mode, disabled hooks, organization policy, or Anthropic's mod rollout can prevent loading."
        );
      },
      (record) => activityDiagnostics.record(record),
      () => activityDiagnostics.active,
      (id, previousId, nextId) => controller.recordSessionClear(id, previousId, nextId)
    );
    attentionSignalProcessor = processor;
    try {
      const watcher = await startAttentionChannelWatcher(
        attentionChannel.path,
        processor,
        () => logger.attentionChannelFailure("watch")
      );
      flushAttentionSignals = () => watcher.flush();
      attentionSignalResources = {
        dispose: () => {
          watcher.dispose();
          processor.dispose();
          notificationResources.forEach((resource) => resource.dispose());
        }
      };
    } catch {
      processor.dispose();
      attentionSignalProcessor = undefined;
      notificationResources.forEach((resource) => resource.dispose());
      hooksSettingsPath = undefined;
      logger.attentionChannelFailure("watch");
    }
  }
  const claudeCapabilities=dependencies.claudeCapabilities ?? new ClaudeCapabilityProbe(createNodeClaudeHelpRunner(
    5_000,{modProbeDirectory:attentionChannel?.path}
  ));
  const controller = new LaunchController({
    store,
    forgetComposerState:uuid=>composerRuntime.controller.forget(uuid),
    confirmForgetSession: async (session, recoveredDirectory) => {
      const message = `Forget “${session.displayName}” and permanently delete its local Claude transcript?`;
      const sessionDetail = `Session ${session.claudeSessionId}. Close this session in any other window or terminal first.`;
      const detail = recoveredDirectory === undefined
        ? sessionDetail : `${sessionDetail}\n\nClaude configuration folder: ${recoveredDirectory}`;
      const action = "Forget and Delete";
      const choice = await (notifications.showModalWarningMessage?.(message, detail, action) ??
        notifications.showWarningMessage(`${message} ${detail}`, action));
      return choice === action;
    },
    pickTranscriptDirectory: dependencies.pickTranscriptDirectory ?? (async () => {
      const [directory] = await vscode.window.showOpenDialog({
        title: "Locate the Claude transcript",
        openLabel: "Select Claude Config Folder",
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false
      }) ?? [];
      if (directory !== undefined && directory.scheme !== "file") {
        throw new Error("The Claude configuration folder must be local.");
      }
      return directory?.fsPath;
    }),
    verifyTranscriptDirectory: async (uuid, directory) => {
      const canonicalDirectory = await canonicalTranscriptDirectory(directory);
      await verifySessionTranscript(uuid, canonicalDirectory);
      return canonicalDirectory;
    },
    deleteTranscript: deleteSessionTranscript,
    resolveTranscriptDirectory: resolveClaudeTranscriptDirectory,
    now,
    createClaudeSessionId: dependencies.createClaudeSessionId ?? (() => randomUUID()),
    claudeCapabilities,
    manager,
    logger,
    setup,
    currentWorkspace,
    availability: dependencies.availability ?? createRootAvailability(),
    executable: dependencies.executable ?? (() =>
      vscode.workspace.getConfiguration("claudeWorkspaces").get<string>("claudeExecutable")
    ),
    hooksSettingsPath: () => hooksSettingsPath,
    completionPluginPath: () => hooksSettingsPath === undefined ? undefined : vscode.Uri.joinPath(
      context.extensionUri, "media", "attention"
    ).fsPath,
    selectRoot: dependencies.selectRoot ?? createRootSelector(),
    notifications,
    commands
  });

  const composerStoragePath=context.globalStorageUri?.fsPath ?? context.storageUri?.fsPath;
  const composerAdapter=dependencies.composerAdapter ?? (composerStoragePath===undefined?unavailableComposerAdapter():await createClaudeComposerAdapter({
    storagePath:composerStoragePath,platform:dependencies.attentionHost?.platform ?? process.platform,
    remoteName:dependencies.attentionHost?.remoteName ?? vscode.env.remoteName,
    resolveTarget:id=>composerRuntime?.targetFor(id),
    writeQueue:async(target,keys)=>{
      const current=composerRuntime?.targetFor(target.sessionId);
      if(current===undefined || current.claudeSessionId!==target.claudeSessionId || current.generation!==target.generation)throw new Error("Composer session retired.");
      manager.write(target.sessionId,keys);
    },onFailure:()=>logger.panelFailure("action-failed")
  }));
  const composerRuntime:ComposerRuntime=new ComposerRuntime({store:composerStore,adapter:composerAdapter,sessions:manager,
    documentId:()=>sidebarProvider?.composerDocumentId,emit:message=>sidebarProvider?.postComposer(message),
    getCapabilities:executable=>claudeCapabilities.get(executable),expectsReporter:id=>controller.expectsCompletionReporter(id),
    onDraftImport: (save, reason, sessionId) => {
      logger.composerDraftImport(save, reason, sessionId);
      if (save !== "saved") return;
      const launch = manager.getLaunchSpec(sessionId);
      if (launch !== undefined) {
        void logger.composerDraftShortcuts(sessionId, launch, context.extension?.packageJSON).catch(() => undefined);
      }
    },
    setFocusContext:async(focused,pickerFocused,viewFocused)=>{
      if(!viewFocused)await commands.executeCommand("setContext","claudeWorkspaces.viewFocused",false);
      await commands.executeCommand("setContext","claudeWorkspaces.composerFocused",focused);
      await commands.executeCommand("setContext","claudeWorkspaces.composerPickerFocused",pickerFocused);
      if(viewFocused)await commands.executeCommand("setContext","claudeWorkspaces.viewFocused",true);
    },
    configureShortcuts:()=>commands.executeCommand("workbench.action.openGlobalKeybindings","claudeWorkspaces.composer"),
    validateRestore:async source=>controller.canRestoreDraft(source),launchRestore:source=>controller.launchDraftRestore(source),
    ownsResumable:uuid=>store.sessions.some(session=>session.claudeSessionId===uuid),operationPending:uuid=>controller.isSessionOperationPending(uuid),
    forgetResumable:uuid=>controller.forgetSession(uuid),onPromptAccepted:id=>attentionSignalProcessor?.promptSubmitted(id),
    files:{findFiles:async(root,limit)=>(await vscode.workspace.findFiles(new vscode.RelativePattern(root,"**/*"),undefined,limit)).map(uri=>uri.fsPath),
      isExcluded:(file,root)=>isComposerFileExcluded(file,root,(workspaceApi.getConfiguration?.("files",vscode.Uri.file(root)) ?? vscode.workspace.getConfiguration("files",vscode.Uri.file(root))).get<Record<string,unknown>>("exclude",{})),
      pick:async items=>(await vscode.window.showQuickPick(items,{placeHolder:"Insert a file reference from this session's folders",matchOnDescription:true}))?.path},
    onFailure:reason=>{
      logger.panelFailure("action-failed");
      if(reason==="restore")void notifications.showErrorMessage("Draft could not be restored. Its text has been retained; check that its original workspace folder is available.");
    }
  });

  const stopReplyCapture = new StopReplyCapture(id => composerRuntime.targetFor(id));
  const prepareStopReply = createStopReplyPreparation({
    capture: stopReplyCapture,
    observedVersion: executable => dependencies.panelProvider === undefined
      ? claudeCapabilities.observedVersion?.(executable) : undefined
  });

  // This activation-local reference is retained by the factory after global shutdown slots clear.
  companionRuntime = new CompanionRuntime({
    capture: dependencies.companion?.capture ?? {storageRoot: composerStoragePath ?? ""},
    currentTarget: id => composerRuntime.targetFor(id),
    capability: dependencies.companion?.capability ?? (spec => captureMetadata.get(spec) ?? {...unknownCaptureMetadata(),pluginAvailable:false}),
    qualifiedBuilds: dependencies.companion?.qualifiedBuilds,
    now: dependencies.companion?.now, schedule: dependencies.companion?.schedule,
    emit: message => sidebarProvider?.postCompanion(message),
    renewDocument: () => sidebarProvider?.renewCompanionDocument(),
    runningTarget: id => manager.sessions.some(session => session.id === id && session.state === "running")
      ? composerRuntime.targetFor(id) : undefined,
    clipboard: value => vscode.env.clipboard.writeText(value),
    writeInput: (id, data) => manager.write(id, data),
    revealRaw: target => {
      void Promise.resolve(commands.executeCommand(SESSION_VIEW_FOCUS_COMMAND_ID)).then(() => {
        const current = composerRuntime.targetFor(target.sessionId);
        if (manager.activeSessionId === target.sessionId && current?.generation === target.generation &&
          current.claudeSessionId === target.claudeSessionId) sidebarProvider?.focusSession(target.sessionId);
      }).catch(() => logger.panelFailure("action-failed"));
    },
    diagnostic: () => logger.panelFailure("action-failed")
  });
  const companion = companionRuntime;
  let companionSelection = manager.activeSessionId;
  companion.selectSession(companionSelection);
  const companionChanges = manager.onDidChangeSessions(() => {
    stopReplyCapture.refresh();
    companion.refresh();
    if (companionSelection !== manager.activeSessionId) {
      companionSelection = manager.activeSessionId;
      companion.selectSession(companionSelection);
    }
  });

  const composerCommand=async(action:Parameters<ComposerRuntime["command"]>[0]):Promise<void>=>{
    if(action==="focus" || action==="toggle")await commands.executeCommand(SESSION_VIEW_FOCUS_COMMAND_ID);
    await composerRuntime?.command(action);
  };
  let result;
  try {
    result = await activateWorkspace(workspace, {
      setContext: (key, value) =>
        commands.executeCommand("setContext", key, value),
      registerCommand: (commandId, handler) => commands.registerCommand(commandId, handler),
      onDidChangeWorkspaceFolders: (listener) =>
        workspaceApi.onDidChangeWorkspaceFolders(() => {
          sidebarProvider?.cancelWorkspaceConfiguration();
          return listener();
        })
    }, {
      setup,
      currentWorkspace,
      reportSetupError: (error) =>
        dependencies.reportSetupError?.(error) ??
        console.error("Claude Workspaces setup failed.", error),
      commandHandlers: {
        ...controller.commandHandlers,
        "claudeWorkspaces.composer.submit":()=>composerCommand("submit"),
        "claudeWorkspaces.composer.toggle":()=>composerCommand("toggle"),
        "claudeWorkspaces.composer.focus":()=>composerCommand("focus"),
        "claudeWorkspaces.composer.pickCommand":()=>composerCommand("pickCommand"),
        "claudeWorkspaces.composer.find":()=>composerCommand("find"),
        "claudeWorkspaces.composer.replace":()=>composerCommand("replace"),
        "claudeWorkspaces.composer.undo":()=>composerCommand("undo"),
        "claudeWorkspaces.composer.redo":()=>composerCommand("redo"),
        "claudeWorkspaces.composer.configureShortcuts":()=>composerCommand("configureShortcuts"),
        "claudeWorkspaces.captureActivityDiagnostics": () => {
          activityDiagnostics.toggle();
          logger.show();
        },
        "claudeWorkspaces.captureTerminalDiagnostics": () => {
          logger.show();
          if (terminalDiagnostics.active && sidebarProvider !== undefined) { return sidebarProvider.stopTerminalDiagnostics(); }
          terminalDiagnostics.toggle();
        },
        "claudeWorkspaces.show": () =>
          commands.executeCommand(SESSION_VIEW_FOCUS_COMMAND_ID)
      },
      isActivityDiagnosticCaptureActive: () => activityDiagnostics.active,
      isTerminalDiagnosticCaptureActive: () => terminalDiagnostics.active
    });
  } catch (error) {
    activityDiagnostics.dispose();
    terminalDiagnostics.dispose();
    configurationListener?.dispose();
    attentionSignalResources?.dispose();
    stopReplyCapture.dispose();
    companion.beginShutdown();
    companionChanges.dispose();
    const cleanup = await Promise.allSettled([manager.terminateAll(), composerRuntime.close(), companion.close()]);
    if (cleanup.some(result => result.status === "rejected")) logger.panelFailure("action-failed");
    composerStore.dispose();
    manager.dispose();
    store.dispose();
    await attentionChannel?.close().catch(() => logger.attentionChannelFailure("cleanup"));
    if (ownsLogger) {
      logger.dispose();
    }
    throw error;
  }

  activeCompanionRuntime=companion;
  activeStopReplyCapture=stopReplyCapture;
  activeComposerRuntime=composerRuntime;
  activeSessionManager = manager;
  activeAttentionChannel = attentionChannel;
  activeAttentionSignalResources = attentionSignalResources;
  reportActiveAttentionCleanupFailure = attentionChannel === undefined
    ? undefined
    : () => logger.attentionChannelFailure("cleanup");
  const ownedSubscriptionsStart = context.subscriptions.length;
  try {
    context.subscriptions.push(companionChanges, stopReplyCapture, {dispose:()=>{companion.beginShutdown();void companion.close();}}, ...result.disposables, activityDiagnostics, terminalDiagnostics, logger, manager, store, composerRuntime, composerStore);
    if (attentionSignalResources !== undefined) {
      context.subscriptions.push(attentionSignalResources);
    }
    if (configurationListener !== undefined) {
      context.subscriptions.push(configurationListener);
    }
    const lifecycle = dependencies.lifecycle ?? createExtensionLifecycleApi();
    context.subscriptions.push(registerEarlyShutdown(manager, lifecycle,
      () => Promise.all([composerRuntime.close(), companion.close()]).then(() => undefined),
      () => {
        stopReplyCapture.dispose();
        companion.beginShutdown();
      }
    ));
    if (dependencies.panelProvider === undefined) {
      const panelProvider = createSessionPanelProvider(
        context.extensionUri,
        manager,
        controller,
        store,
        logger,
        dependencies.terminalFont ?? readTerminalFontMetrics(),
        attentionSignalProcessor,
        (visible) => {
          sessionViewVisible = visible;
          if (visible && manager.activeSessionId !== undefined) {
            manager.markViewed(manager.activeSessionId);
          }
        },
        workspaceApi,
        terminalDiagnostics,
        composerRuntime,
        composerStore,
        companion,
        stopReplyCapture
      );
      sidebarProvider = panelProvider;
      context.subscriptions.push(
        views.registerWebviewViewProvider(
          SESSION_VIEW_ID,
          panelProvider,
          SESSION_VIEW_REGISTRATION_OPTIONS
        ),
        panelProvider
      );
    } else {
      context.subscriptions.push(
        views.registerWebviewViewProvider(
          SESSION_VIEW_ID,
          dependencies.panelProvider,
          SESSION_VIEW_REGISTRATION_OPTIONS
        ),
        dependencies.panelProvider
      );
    }
    panelRegistered();
    return { ...result.api, launchController: controller, resumableSessions: store };
  } catch (error) {
    await deactivate().catch(() => logger.panelFailure("action-failed"));
    sidebarProvider?.dispose();
    for (const subscription of context.subscriptions.splice(ownedSubscriptionsStart)) {
      try { subscription.dispose(); } catch { /* Preserve the original activation failure. */ }
    }
    throw error;
  }
}

export async function deactivate(): Promise<void> {
  activeStopReplyCapture?.dispose();
  activeStopReplyCapture = undefined;
  const companion=activeCompanionRuntime;
  activeCompanionRuntime=undefined;
  companion?.beginShutdown();
  const composer=activeComposerRuntime;
  activeComposerRuntime=undefined;
  const manager = activeSessionManager;
  const attentionChannel = activeAttentionChannel;
  const attentionSignalResources = activeAttentionSignalResources;
  const reportCleanupFailure = reportActiveAttentionCleanupFailure;
  activeSessionManager = undefined;
  activeAttentionChannel = undefined;
  activeAttentionSignalResources = undefined;
  reportActiveAttentionCleanupFailure = undefined;
  try {
    const terminating=manager?.terminateAll();
    try { await Promise.all([composer?.close(),companion?.close()]); } finally { await terminating; }
  } finally {
    attentionSignalResources?.dispose();
    await attentionChannel?.close().catch(() => reportCleanupFailure?.());
  }
}

/** Draft editing remains available when this host has no local bridge storage. */
function unavailableComposerAdapter():ManagedClaudeComposerAdapter {
  return {prepareLaunch:async spec=>spec,isAvailable:()=>false,listCommands:async()=>[],
    submit:async request=>({status:"rejected",submissionId:request.submissionId,reason:"unavailable"}),disposeSession:async()=>{},close:async()=>{}};
}

async function activateAttentionChannel(
  context: vscode.ExtensionContext,
  dependencies: ExtensionActivationDependencies,
  logger: OutputLogger
): Promise<AttentionChannel | undefined> {
  const storagePath = context.globalStorageUri?.fsPath;
  if (storagePath === undefined) {
    return undefined;
  }
  const host = dependencies.attentionHost ?? {
    platform: process.platform,
    remoteName: vscode.env.remoteName,
    processId: process.pid
  };
  const factory = dependencies.attentionChannelFactory ?? openAttentionChannel;
  let result: AttentionChannelResult;
  try {
    result = await factory({
      storagePath,
      ...host,
      onCleanupFailure: (entryName) => logger.attentionChannelFailure("prune", entryName)
    });
  } catch {
    logger.attentionChannelFailure("initialize");
    return undefined;
  }
  if (result.status === "disabled") {
    logger.attentionChannelDisabled(result.reason);
    return undefined;
  }
  logger.attentionChannelReady(result.channel.id);
  return result.channel;
}

async function activateAttentionHookSettings(
  context: vscode.ExtensionContext,
  attentionChannel: AttentionChannel | undefined,
  logger: OutputLogger
): Promise<string | undefined> {
  if (attentionChannel === undefined) {
    return undefined;
  }
  try {
    return await writeAttentionHookSettings(
      attentionChannel.path,
      vscode.Uri.joinPath(
        context.extensionUri,
        "media",
        "attention",
        "report-activity.ps1"
      ).fsPath
    );
  } catch {
    logger.attentionChannelFailure("settings");
    return undefined;
  }
}

function createExtensionCommandsApi(): ExtensionCommandsApi {
  return {
    executeCommand: (commandId, ...args) =>
      vscode.commands.executeCommand(commandId, ...args),
    registerCommand: (commandId, handler) =>
      vscode.commands.registerCommand(commandId, handler)
  };
}

function createExtensionWorkspaceApi(): ExtensionWorkspaceApi {
  return {
    get workspaceFile() {
      return vscode.workspace.workspaceFile;
    },
    get workspaceFolders() {
      return vscode.workspace.workspaceFolders;
    },
    getConfiguration: (section,scope) => vscode.workspace.getConfiguration(section,scope),
    onDidChangeWorkspaceFolders: (listener) =>
      vscode.workspace.onDidChangeWorkspaceFolders(listener),
    onDidChangeConfiguration: (listener) =>
      vscode.workspace.onDidChangeConfiguration(listener)
  };
}

/** Creates the production adapter that registers VS Code webview-view providers. */
function createExtensionViewsApi(): ExtensionViewsApi {
  return {
    registerWebviewViewProvider: (viewId, provider, options) =>
      vscode.window.registerWebviewViewProvider(viewId, provider, options)
  };
}

/** Creates a UI-only provider until launch orchestration injects a live session-backed provider. */
function createSessionPanelProvider(
  extensionUri: vscode.Uri,
  manager: SessionManager,
  controller: LaunchController,
  store: ResumableSessionStore,
  logger: OutputLogger,
  terminalFont: TerminalFontMetrics,
  attentionSignalProcessor: AttentionSignalProcessor | undefined,
  onDidChangeVisibility: (visible: boolean) => void,
  workspaceApi: ExtensionWorkspaceApi,
  terminalDiagnostics: TerminalDiagnosticCapture,
  composerRuntime:ComposerRuntime,
  composerStore:ComposerStore,
  companion:CompanionRuntime,
  stopReplyCapture: StopReplyCapture
): SessionPanelProvider {
  return new SessionPanelProvider({
    companion,
    stopReplies: {source: stopReplyCapture, targetFor: id => composerRuntime.targetFor(id)},
    terminalDiagnostics,
    composer:{store:composerStore,handle:message=>composerRuntime.handle(message),ready:()=>composerRuntime.documentReady(),
      viewDisposed:()=>{void composerRuntime.documentDisposed().catch(()=>logger.panelFailure("action-failed"));}},
    extensionUri,
    sessions: manager,
    resumableSessions: store,
    checkConversationEligibility,
    checkAlternateTranscript: async (id, directory) => directory === claudeConfigDirectory()
      ? "absent" : await checkConversationEligibility(id, directory),
    terminalFont,
    onDidChangeVisibility,
    reportTerminalFocus: (result) => logger.attentionTerminalFocus(
      result.phase, result.documentHasFocus, result.terminalHasFocus
    ),
    actions: {
      input: (id, data, isPromptSubmission) => {
        manager.write(id, data);
        if (isPromptSubmission) {
          attentionSignalProcessor?.promptSubmitted(id);
        }
      },
      resize: (id, columns, rows) => manager.resize(id, columns, rows),
      selectSession: (id) => {manager.activate(id);companion.selectSession(manager.activeSessionId);},
      renameSession: (id, displayName) => controller.renameSession(id, displayName),
      newSession: () => controller.launch({ rootMode: "default" }),
      newInFolder: () => controller.newInFolder(),
      resumeSession: (id) => controller.resumeSession(id),
      forgetSession: (id) => composerRuntime.forget(id),
      forgetDraft: (id) => composerRuntime.forgetDraft(id),
      closeSession: (id) => manager.close(id),
      restartFresh: (id) => controller.restartFresh(id),
      previousSession: () => manager.activatePrevious(),
      nextSession: () => manager.activateNext(),
      configureWorkspace: () => controller.configureWorkspace()
    },
    log: (reason) => logger.panelFailure(reason)
  });
}

/** Reads the same font inputs VS Code's integrated terminal uses for xterm cell measurement. */
function readTerminalFontMetrics(): TerminalFontMetrics {
  const terminal = vscode.workspace.getConfiguration("terminal.integrated");
  const editor = vscode.workspace.getConfiguration("editor");
  return resolveTerminalFontMetrics({
    terminalFontFamily: terminal.get<string>("fontFamily"),
    editorFontFamily: editor.get<string>("fontFamily"),
    fontSize: terminal.get<number>("fontSize"),
    letterSpacing: terminal.get<number>("letterSpacing"),
    lineHeight: terminal.get<number>("lineHeight"),
    platform: process.platform
  });
}

/** Minimal VS Code QuickPick boundary used by workspace setup. */
export interface WorkspaceSetupQuickInputApi {
  showQuickPick(
    items: readonly SetupQuickPickItem[],
    options: vscode.QuickPickOptions & { readonly canPickMany: true }
  ): Thenable<readonly SetupQuickPickItem[] | undefined>;
  createQuickPick(): vscode.QuickPick<SetupQuickPickItem>;
}

/** Creates the VS Code QuickPick sequence used to configure workspace access. */
export function createWorkspaceSetupPicker(
  quickInput: WorkspaceSetupQuickInputApi = createWorkspaceSetupQuickInputApi()
): WorkspaceSetupPicker {
  return {
    async chooseDefaultRootImport(initialSelection): Promise<boolean | undefined> {
      const items: SetupQuickPickItem[] = [
        { label: "Automatically include the default root", autoDefaultRootImport: true,
          description: "Add the effective default folder to sessions started in other folders" },
        { label: "Use only selected imports", autoDefaultRootImport: false,
          description: "Include only the folders explicitly selected below" }
      ];
      const selected = await showSingleSelectionQuickPick(
        quickInput.createQuickPick(), items,
        items.find(item => item.autoDefaultRootImport === initialSelection),
        "Include the default workspace root in sessions from other folders?"
      );
      return selected?.autoDefaultRootImport;
    },
    async chooseDefaultRoot(
      roots,
      initialSelection
    ): Promise<string | null | undefined> {
      const defaultItem: SetupQuickPickItem = {
        label: "Use the first workspace folder",
        description: roots[0]?.label,
        useFirstWorkspaceRoot: true
      };
      const rootItems = roots.map(toQuickPickItem);
      const items = [defaultItem, ...rootItems];
      const initialItem = initialSelection === null
        ? defaultItem
        : rootItems.find(({ rootId }) => rootId === initialSelection);
      const selected = await showSingleSelectionQuickPick(
        quickInput.createQuickPick(),
        items,
        initialItem,
        "Choose the default root for new Claude sessions"
      );
      if (selected === undefined) {
        return undefined;
      }
      return selected.useFirstWorkspaceRoot ? null : selected.rootId;
    },

    async chooseImports(
      source: WorkspaceSetupRoot,
      targets: readonly WorkspaceSetupRoot[],
      initialSelection: readonly string[]
    ): Promise<readonly string[] | undefined> {
      const selected = await quickInput.showQuickPick(
        withInitialSelections(targets.map(toQuickPickItem), initialSelection),
        {
          canPickMany: true,
          placeHolder: `Choose roots that ${source.label} may import`
        }
      );
      return selected?.flatMap(({ rootId }) => (rootId === undefined ? [] : [rootId]));
    }
  };
}

/** Adapts the VS Code window API to the setup picker's narrow input boundary. */
function createWorkspaceSetupQuickInputApi(): WorkspaceSetupQuickInputApi {
  return {
    showQuickPick: (items, options) => vscode.window.showQuickPick(items, options),
    createQuickPick: () => vscode.window.createQuickPick<SetupQuickPickItem>()
  };
}

/** Represents one root or safe-default option displayed by a setup QuickPick. */
interface SetupQuickPickItem extends vscode.QuickPickItem {
  readonly autoDefaultRootImport?: boolean;
  readonly rootId?: string;
  readonly useFirstWorkspaceRoot?: true;
}

/** Converts a workspace root into a labeled setup QuickPick item. */
function toQuickPickItem(root: WorkspaceSetupRoot): SetupQuickPickItem {
  return {
    label: root.label,
    description: root.id,
    rootId: root.id
  };
}


/** Adapts VS Code notification presentation without leaking it into lifecycle code. */
function createNotificationsApi(): ExtensionNotificationsApi {
  return {
    showWarningMessage: (message, ...items) => vscode.window.showWarningMessage(message, ...items),
    showModalWarningMessage: (message, detail, action) => vscode.window.showWarningMessage(
      message, { modal: true, detail }, action
    ),
    showErrorMessage: (message, ...items) => vscode.window.showErrorMessage(message, ...items)
  };
}

/** Picks one current root for an explicit-folder launch. */
function createRootSelector(): (roots: readonly WorkspaceSetupRoot[]) => Promise<string | undefined> {
  return async (roots) => (await vscode.window.showQuickPick(roots.map(toQuickPickItem), {
    placeHolder: "Choose a workspace folder for the Claude session"
  }))?.rootId;
}

/** Checks root availability through the VS Code filesystem boundary. */
function createRootAvailability(): RootAvailability {
  return {
    timeoutMs: 5_000,
    maxConcurrency: 4,
    maxOutstandingProbes: 8,
    totalTimeoutMs: 10_000,
    isAvailable: async (root) => {
      await vscode.workspace.fs.stat(root.uri);
      return true;
    }
  };
}

/** Registers bounded early owned-session cleanup for process termination signals. */
function registerEarlyShutdown(
  manager: SessionManager,
  lifecycle: ExtensionLifecycleApi,
  flushComposer:()=>Promise<void>,
  beginCaptureShutdown:()=>void
): DisposableLike {
  let terminatingSignal: HostTerminationSignal | undefined;
  return lifecycle.onTerminationSignal((signal) => {
    if (terminatingSignal !== undefined) {
      return;
    }
    terminatingSignal = signal;
    let resumed = false;
    const resumeTermination = (): void => {
      if (resumed) {
        return;
      }
      resumed = true;
      timeout.dispose();
      lifecycle.reemit(signal);
    };
    const timeout = lifecycle.schedule(resumeTermination, EARLY_SHUTDOWN_TIMEOUT_MS);
    beginCaptureShutdown();
    const terminating=manager.terminateAll();
    void Promise.all([terminating,flushComposer()]).then(resumeTermination,resumeTermination);
  });
}

/** Bridges SIGINT/SIGTERM without retaining a handler after cleanup resumes termination. */
function createExtensionLifecycleApi(): ExtensionLifecycleApi {
  return {
    onTerminationSignal: (listener) => {
      const listeners: Array<{ signal: HostTerminationSignal; listener: () => void }> = [];
      for (const signal of ["SIGINT", "SIGTERM"] as const) {
        const signalListener = (): void => listener(signal);
        process.once(signal, signalListener);
        listeners.push({ signal, listener: signalListener });
      }
      return {
        dispose: () => {
          listeners.forEach(({ signal, listener: signalListener }) => {
            process.removeListener(signal, signalListener);
          });
        }
      };
    },
    schedule: (callback, delayMs) => {
      const timeout = setTimeout(callback, delayMs);
      return { dispose: () => clearTimeout(timeout) };
    },
    reemit: (signal) => process.kill(process.pid, signal)
  };
}
