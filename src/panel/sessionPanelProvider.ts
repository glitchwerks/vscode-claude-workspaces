import { SavedReplyController } from "../companion/savedReply";
import type { ManagedCaptureIdentity } from "../companion/companionTypes";
import type { StopReplySource } from "../companion/stopReplyCapture";
import type { SavedReplyCaptureStatus, SavedReplyDisplay, SavedReplyWebviewMessage } from "./savedReplyProtocol";
import type { CompanionDocument, CompanionRuntime } from "../companion/companionRuntime";
import { randomBytes, randomUUID } from "node:crypto";

import * as vscode from "vscode";
import type { ComposerStore } from "../composer/composerStore";
import type { WorkspaceSetupRoot } from "../config/setupController";
import type { WorkspaceConfig } from "../config/workspaceConfig";
import type { RecoveryCursor } from "../composer/composerTypes";
import type { ComposerHostMessage, ComposerWebviewMessage } from "./composerProtocol";
import type { PanelFailureReason } from "../logging/outputLogger";
import type { TerminalDiagnosticCapture } from "../diagnostics/terminalDiagnostics";
import { createTerminalProbeTracker } from "../diagnostics/terminalProbe";

import {
  decodeWebviewMessage,
  savedReplySessionIdentity,
  type HostMessage,
  type ResumableSessionView,
  type TerminalFontMetrics,
  type TerminalFocusResult,
  type WorkspaceConfigurationMessage,
  type WebviewMessage
} from "./protocol";
import type { ResumableSessionSnapshot } from "../sessions/resumableSessionStore";
import type {
  ManagedSessionSnapshot,
  SessionDataEvent,
  SessionId
} from "../sessions/sessionTypes";

const SESSION_VIEW_ID = "claudeWorkspaces.sessions";
const RECENT_OUTPUT_LIMIT = 256 * 1024;

interface DiagnosticDeliveryState {
  active: boolean;
  pending: number;
  readonly captureId: string;
  readonly documentId: string | undefined;
  readonly capture: TerminalDiagnosticCapture;
}

/** Retired promises retain only a weak handle, never the provider or its capture state. */
function completeDiagnosticDelivery(reference: WeakRef<DiagnosticDeliveryState>): void {
  const state = reference.deref();
  if (state?.active !== true || state.capture.captureId !== state.captureId) { return; }
  state.pending -= 1;
  state.capture.record("pendingMessages", state.pending);
}

/** Read-only session data made available to the session panel. */
export interface SessionPanelSessionSource {
  readonly sessions: readonly ManagedSessionSnapshot[];
  readonly activeSessionId: SessionId | undefined;
  readonly onDidChangeSessions: vscode.Event<readonly ManagedSessionSnapshot[]>;
  readonly onDidReceiveData: vscode.Event<SessionDataEvent>;
}

/** Read-only persisted session metadata, with no process or persistence mutation authority. */
export interface SessionPanelResumableSource {
  readonly sessions: readonly ResumableSessionSnapshot[];
  readonly onDidChangeSessions: vscode.Event<readonly ResumableSessionSnapshot[]>;
}

type VisibleSavedSession = ResumableSessionSnapshot & Pick<ResumableSessionView, "forgetOnly">;
type ConversationCheckResult = "present" | "absent" | "unknown";

/** Validated intents the panel may request without process-level access. */
export interface SessionPanelActions {
  input(
    sessionId: SessionId,
    data: string,
    isPromptSubmission: boolean
  ): void | PromiseLike<void>;
  resize(sessionId: SessionId, columns: number, rows: number): void | PromiseLike<void>;
  selectSession(sessionId: SessionId): void | PromiseLike<void>;
  renameSession(sessionId: SessionId, displayName: string): void | PromiseLike<void>;
  newSession(): void | PromiseLike<void>;
  newInFolder(): void | PromiseLike<void>;
  resumeSession(claudeSessionId: string): void | PromiseLike<void>;
  forgetSession(claudeSessionId: string): void | PromiseLike<void>;
  forgetDraft?(claudeSessionId: string): void | PromiseLike<void>;
  closeSession(sessionId: SessionId): void | PromiseLike<void>;
  restartFresh(sessionId: SessionId): void | PromiseLike<void>;
  previousSession(): void | PromiseLike<void>;
  nextSession(): void | PromiseLike<void>;
  configureWorkspace(): void | PromiseLike<void>;
}

/** Dependencies for rendering and operating the constrained session panel. */
export interface SessionPanelProviderDependencies {
  readonly companion?: Pick<CompanionRuntime, "openDocument">;
  readonly stopReplies?: {
    readonly source: StopReplySource;
    readonly targetFor: (sessionId: string) => Readonly<ManagedCaptureIdentity> | undefined;
  };
  readonly composer?: {
    readonly store: Pick<ComposerStore,"recoveryPage"|"getRecoverable"|"onDidChangeRecovery">;
    handle(message: ComposerWebviewMessage): PromiseLike<void>;
    ready(): PromiseLike<void>;
    viewDisposed(): void;
  };
  readonly terminalDiagnostics?: TerminalDiagnosticCapture;
  readonly diagnosticNow?: () => number;
  readonly checkConversationEligibility?: (sessionId: string) => PromiseLike<ConversationCheckResult>;
  readonly checkAlternateTranscript?: (sessionId: string, configDirectory: string) => PromiseLike<ConversationCheckResult>;
  readonly extensionUri: vscode.Uri;
  readonly sessions: SessionPanelSessionSource;
  readonly resumableSessions: SessionPanelResumableSource;
  readonly actions: SessionPanelActions;
  readonly terminalFont: TerminalFontMetrics;
  readonly readClipboardText?: () => PromiseLike<string>;
  readonly writeClipboardText?: (text: string) => PromiseLike<void>;
  readonly openExternal?: (url: string) => PromiseLike<boolean>;
  readonly requestSessionName?: (
    options: vscode.InputBoxOptions
  ) => PromiseLike<string | undefined>;
  readonly onDidChangeVisibility?: (visible: boolean) => void;
  readonly reportTerminalFocus?: (result: TerminalFocusResult) => void;
  readonly log?: (reason: PanelFailureReason) => void;
}

/** Provides the Claude-only webview panel from immutable session state and validated intents. */
export class SessionPanelProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private workspaceConfiguration: {
    readonly snapshot: Extract<WorkspaceConfigurationMessage, { type: "workspaceConfigurationOpen" }>;
    readonly save: (config: WorkspaceConfig) => Promise<WorkspaceConfig>;
    readonly resolve: (config: WorkspaceConfig | undefined) => void;
    saving: boolean;
    invalidated: boolean;
  } | undefined;
  private readonly providerSubscriptions: vscode.Disposable[] = [];
  private readonly viewSubscriptions: vscode.Disposable[] = [];
  private view: vscode.WebviewView | undefined;
  private companionDocument: CompanionDocument | undefined;
  private messageSubscription: vscode.Disposable | undefined;
  private visible: boolean | undefined;
  private sessions = new Map<SessionId, ManagedSessionSnapshot>();
  private resumableSessions: readonly ResumableSessionView[] = [];
  private readonly recentOutput = new Map<SessionId, string>();
  private readonly discardingOutputLine = new Set<SessionId>();
  private activeSessionId: SessionId | undefined;
  private viewGeneration = 0;
  private eligibilityGeneration = 0;
  private checkingEligibility = false;
  private eligibilityRefreshPending = false;
  private eligibilityRetry: ReturnType<typeof setTimeout> | undefined;
  private ready = false;
  private readonly savedReply: SavedReplyController;
  private savedReplyDocumentId: string | undefined;
  private savedReplyRequestId = 0;
  private stopReplyUpdateId = 0;
  private stopReplyProjection: {
    readonly identity: string;
    readonly generation: string | undefined;
    readonly status: SavedReplyCaptureStatus;
    readonly sequence: number | undefined;
  } | undefined;
  private recoveryRevision = 0;
  private recoveryStoreRevision: number | undefined;
  private readonly recoveryCursors = new Set<string>();
  private readonly readyDocumentIds = new Set<string>();
  private pasteQueue: Promise<void> = Promise.resolve();
  private diagnosticDocumentId: string | undefined;
  private diagnosticCaptureId: string | undefined;
  private diagnosticWindowSequence = 0;
  private diagnosticStop: { captureId: string; documentId: string; viewGeneration: number;
    promise: Promise<void>; resolve: () => void; timer: ReturnType<typeof setTimeout> } | undefined;
  private readonly diagnosticNow: () => number;
  private readonly outputProbes: ReturnType<typeof createTerminalProbeTracker>;
  private diagnosticDeliveries: DiagnosticDeliveryState | undefined;
  private readonly retiredDiagnosticSessions = new Map<string, number>();

  constructor(private readonly dependencies: SessionPanelProviderDependencies) {
    this.savedReply = new SavedReplyController({
      readText: () => dependencies.readClipboardText?.() ?? vscode.env.clipboard.readText(),
      writeText: text => dependencies.writeClipboardText?.(text) ?? vscode.env.clipboard.writeText(text)
    });
    this.diagnosticNow = dependencies.diagnosticNow ?? (() => performance.now());
    this.outputProbes = createTerminalProbeTracker({ now: this.diagnosticNow,
      activeSessionId: () => this.activeSessionId,
      onCounter: (metric, count) => dependencies.terminalDiagnostics?.record(metric, count) });
    this.replaceSessionSnapshot(dependencies.sessions.sessions);
    this.activeSessionId = dependencies.sessions.activeSessionId;
    this.updateResumableSessions();
    const recoverySubscription=dependencies.composer?.store.onDidChangeRecovery(()=>this.invalidateRecovery());
    if(recoverySubscription!==undefined)this.providerSubscriptions.push(recoverySubscription);
    this.providerSubscriptions.push(
      dependencies.sessions.onDidChangeSessions((sessions) => this.handleSessionsChanged(sessions)),
      dependencies.sessions.onDidReceiveData((event) => this.handleSessionData(event)),
      dependencies.resumableSessions.onDidChangeSessions(() => this.updateResumableSessions())
    );
    const captureSubscription = dependencies.stopReplies?.source.onDidChange(sessionId => {
      if (sessionId === this.activeSessionId) this.publishStopReply();
    });
    if (captureSubscription !== undefined) this.providerSubscriptions.push(captureSubscription);
  }

  /** Configures a resolved view with local resources, nonce CSP, and the closed protocol listener. */
  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.resetTerminalDiagnostics();
    if (this.view !== undefined) {
      this.dependencies.composer?.viewDisposed();
      this.reportVisibility(false);
    }
    this.disposeViewSubscriptions();
    this.view = webviewView;
    this.updateWaitingBadge();
    this.reportVisibility(webviewView.visible);
    this.ready = false;
    this.readyDocumentIds.clear();
    this.updateResumableSessions();
    this.scheduleEligibilityRetry();
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.dependencies.extensionUri]
    };
    this.installCompanionDocument(webviewView);
    const visibilitySubscription = webviewView.onDidChangeVisibility?.(() => {
      if (this.view === webviewView) {
        this.reportVisibility(webviewView.visible);
        if (webviewView.visible) {
          this.updateResumableSessions();
          if (this.workspaceConfiguration !== undefined) {
            this.post(this.workspaceConfiguration.snapshot);
          }
        }
        // Hiding keeps the pending configuration draft alive; showing re-posts it above.
      }
    });
    if (visibilitySubscription !== undefined) {
      this.viewSubscriptions.push(visibilitySubscription);
    }
    this.viewSubscriptions.push(
      webviewView.onDidDispose(() => {
        if (this.view === webviewView) {
          this.cancelWorkspaceConfiguration();
          this.dependencies.composer?.viewDisposed();
          this.resetTerminalDiagnostics();
          this.reportVisibility(false);
          this.view = undefined;
          this.viewGeneration += 1;
          this.ready = false;
          this.readyDocumentIds.clear();
          this.eligibilityGeneration += 1;
          clearTimeout(this.eligibilityRetry);
          this.disposeViewSubscriptions();
        }
      })
    );
  }

  /** Replace only the HTML-owned lease/listener; view visibility and disposal remain installed. */
  private installCompanionDocument(webviewView: vscode.WebviewView): void {
    this.resetSavedReplyDocument();
    this.companionDocument?.dispose();
    const generation = ++this.viewGeneration;
    this.messageSubscription?.dispose();
    this.ready = false;
    this.readyDocumentIds.clear();
    const document = this.dependencies.companion?.openDocument();
    this.companionDocument = document;
    this.messageSubscription = webviewView.webview.onDidReceiveMessage((message: unknown) => {
      this.handleWebviewMessage(message, generation, document);
    });
    webviewView.webview.html = this.renderHtml(webviewView.webview, document?.viewId);
  }

  /** Runtime renewal replaces the carrier once; old queued callbacks retain their old lease. */
  renewCompanionDocument(): void {
    if (this.view === undefined) return;
    this.dependencies.composer?.viewDisposed();
    this.resetTerminalDiagnostics();
    this.installCompanionDocument(this.view);
  }

  /** Return the real platform carrier promise so pending source remains charged by the runtime. */
  postCompanion(message: Extract<HostMessage, {type: "companion"}>): Thenable<boolean> | undefined {
    if (!this.ready || this.companionDocument?.viewId !== message.payload.viewId) return;
    return this.view?.webview.postMessage(message);
  }

  /** Opens workspace configuration in this view after its renderer is ready. */
  editWorkspaceConfiguration(
    roots: readonly WorkspaceSetupRoot[],
    config: WorkspaceConfig,
    save: (config: WorkspaceConfig) => Promise<WorkspaceConfig>
  ): Promise<WorkspaceConfig | undefined> {
    this.cancelWorkspaceConfiguration();
    this.view?.show(false);
    return new Promise((resolve) => {
      this.workspaceConfiguration = {
        snapshot: {
          type: "workspaceConfigurationOpen",
          requestId: randomUUID(),
          roots: roots.map(({ id, label }) => ({ id, label })),
          config
        },
        save, resolve, saving: false, invalidated: false
      };
      this.post(this.workspaceConfiguration.snapshot);
    });
  }

  /** Discards the current draft when its view or folder snapshot is retired. */
  cancelWorkspaceConfiguration(): void {
    const editor = this.workspaceConfiguration;
    if (editor !== undefined) {
      if (editor.saving) {
        editor.invalidated = true;
      } else {
        this.finishWorkspaceConfiguration(editor.snapshot.requestId);
      }
    }
  }

  private finishWorkspaceConfiguration(requestId: string, config?: WorkspaceConfig): void {
    const editor = this.workspaceConfiguration;
    if (editor?.snapshot.requestId === requestId) {
      this.workspaceConfiguration = undefined;
      editor.resolve(config);
      this.post({ type: "workspaceConfigurationClose", requestId });
    }
  }

  private async saveWorkspaceConfiguration(requestId: string, config: WorkspaceConfig): Promise<void> {
    const editor = this.workspaceConfiguration;
    if (editor?.snapshot.requestId !== requestId || editor.saving) {
      return;
    }
    editor.saving = true;
    try {
      this.finishWorkspaceConfiguration(requestId, await editor.save(config));
    } catch {
      editor.saving = false;
      if (editor.invalidated || this.view === undefined || !this.view.visible) {
        this.cancelWorkspaceConfiguration();
      } else {
        this.post({ type: "workspaceConfigurationError", requestId });
      }
    }
  }

  /** Refocuses a live selected terminal even when selecting it did not change session state. */
  focusSession(sessionId: SessionId): void {
    if (
      sessionId !== this.dependencies.sessions.activeSessionId ||
      !this.sessions.has(sessionId)
    ) {
      return;
    }
    // A loading renderer focuses the selected terminal during its initial hydration.
    this.post({ type: "focusSession", sessionId });
  }

  /** Releases panel subscriptions without touching the session or PTY lifecycle. */
  dispose(): void {
    this.cancelWorkspaceConfiguration();
    this.dependencies.composer?.viewDisposed();
    this.resetTerminalDiagnostics();
    this.reportVisibility(false);
    this.view = undefined;
    this.viewGeneration += 1;
    this.ready = false;
    this.readyDocumentIds.clear();
    this.eligibilityGeneration += 1;
    clearTimeout(this.eligibilityRetry);
    this.disposeViewSubscriptions();
    for (const subscription of this.providerSubscriptions.splice(0)) {
      subscription.dispose();
    }
  }

  /** Flushes the current renderer before retiring capture, without blocking terminal actions. */
  stopTerminalDiagnostics(): Promise<void> {
    const capture = this.dependencies.terminalDiagnostics;
    if (!capture?.active) { return Promise.resolve(); }
    const captureId = capture.captureId;
    const pending = this.diagnosticStop;
    if (pending !== undefined && pending.captureId === captureId) { return pending.promise; }
    if (!this.ready || this.diagnosticDocumentId === undefined || captureId === undefined || this.diagnosticCaptureId !== captureId) {
      capture.toggle();
      this.refreshTerminalDiagnostics();
      return Promise.resolve();
    }
    let resolve!: () => void;
    const promise = new Promise<void>((complete) => { resolve = complete; });
    const timer = setTimeout(() => this.finishDiagnosticStop(true), 1_000);
    timer.unref();
    this.diagnosticStop = { captureId, documentId: this.diagnosticDocumentId,
      viewGeneration: this.viewGeneration, promise, resolve, timer };
    this.postDiagnostic({ type: "terminalDiagnostics", documentId: this.diagnosticDocumentId, captureId: null });
    return promise;
  }

  private cancelDiagnosticStop(): void {
    const pending = this.diagnosticStop;
    this.diagnosticStop = undefined;
    if (pending !== undefined) { clearTimeout(pending.timer); pending.resolve(); }
  }

  private finishDiagnosticStop(timedOut = false): void {
    const pending = this.diagnosticStop;
    if (pending === undefined) { return; }
    this.cancelDiagnosticStop();
    const capture = this.dependencies.terminalDiagnostics;
    if (capture?.captureId === pending.captureId && this.diagnosticDocumentId === pending.documentId &&
      this.viewGeneration === pending.viewGeneration) {
      if (timedOut) { capture.record("frontendDrainTimeout", 1); }
      if (capture.captureId === pending.captureId) { capture.toggle(); }
      this.refreshTerminalDiagnostics();
    }
  }

  /** Synchronizes capture controls only with the currently hydrated renderer document. */
  refreshTerminalDiagnostics(): void {
    const next = this.ready && this.diagnosticDocumentId !== undefined
      ? this.dependencies.terminalDiagnostics?.captureId : undefined;
    if (next !== this.diagnosticCaptureId) {
      this.cancelDiagnosticStop();
      this.retireDiagnosticDeliveries();
      this.retiredDiagnosticSessions.clear();
      this.diagnosticCaptureId = next;
      this.diagnosticWindowSequence = 0;
      this.outputProbes.setCapture(next);
      if (this.diagnosticDocumentId !== undefined) {
        this.postDiagnostic({ type: "terminalDiagnostics", documentId: this.diagnosticDocumentId, captureId: next ?? null });
      }
    }
    this.outputProbes.sweep();
    this.sweepRetiredDiagnosticSessions();
  }

  private resetTerminalDiagnostics(): void {
    this.cancelDiagnosticStop();
    this.retireDiagnosticDeliveries();
    if (this.diagnosticDocumentId !== undefined && this.dependencies.terminalDiagnostics?.active) {
      this.dependencies.terminalDiagnostics.toggle();
    }
    this.diagnosticDocumentId = undefined;
    this.diagnosticCaptureId = undefined;
    this.diagnosticWindowSequence = 0;
    this.retiredDiagnosticSessions.clear();
    this.outputProbes.setCapture(undefined);
  }

  private retireDiagnosticDeliveries(): void {
    if (this.diagnosticDeliveries !== undefined) { this.diagnosticDeliveries.active = false; }
    this.diagnosticDeliveries = undefined;
  }

  private sweepRetiredDiagnosticSessions(): void {
    if (this.diagnosticCaptureId === undefined) { this.retiredDiagnosticSessions.clear(); return; }
    const cutoff = this.diagnosticNow() - 30_000;
    for (const [id, timestamp] of this.retiredDiagnosticSessions) {
      if (timestamp <= cutoff) { this.retiredDiagnosticSessions.delete(id); }
    }
  }

  private postDiagnostic(message: HostMessage): void {
    try { if (this.ready) { void Promise.resolve(this.view?.webview.postMessage(message)).catch(() => undefined); } }
    catch { /* Diagnostic delivery cannot interrupt terminal actions. */ }
  }

  /** Releases listeners owned by the current webview resolution. */
  private disposeViewSubscriptions(): void {
    this.resetSavedReplyDocument();
    this.companionDocument?.dispose();
    this.companionDocument = undefined;
    this.messageSubscription?.dispose();
    this.messageSubscription = undefined;
    for (const subscription of this.viewSubscriptions.splice(0)) {
      subscription.dispose();
    }
  }

  /** Reports only visibility transitions for the currently resolved view. */
  private reportVisibility(visible: boolean): void {
    if (visible === this.visible) {
      return;
    }
    this.visible = visible;
    this.dependencies.onDidChangeVisibility?.(visible);
  }

  /** Renders the shell that loads only bundled local assets with a unique script nonce. */
  private renderHtml(webview: vscode.Webview, companionViewId?: string): string {
    const nonce = randomBytes(16).toString("base64");
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(
      this.dependencies.extensionUri,
      "dist",
      "panel",
      "webview",
      "index.js"
    ));
    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(
      this.dependencies.extensionUri,
      "dist",
      "panel",
      "webview",
      "index.css"
    ));
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${styleUri}">
<title>Claude Workspaces</title>
</head>
<body>
<main id="app"${companionViewId === undefined ? "" : ` data-companion-view-id="${companionViewId}"`} aria-label="Claude sessions"></main>
<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }

  /** Rejects malformed messages and forwards only allow-listed intents to injected host actions. */
  private handleWebviewMessage(message: unknown, viewGeneration: number, document?: CompanionDocument): void {
    if (viewGeneration !== this.viewGeneration) return;
    const decoded = decodeWebviewMessage(message);
    if (!decoded.ok) {
      this.log("invalid-message");
      return;
    }

    const action = this.actionFor(decoded.value, viewGeneration, document);
    if (action !== undefined) {
      const enteredAt = decoded.value.type === "input" && this.dependencies.terminalDiagnostics?.active ? this.diagnosticNow() : undefined;
      void Promise.resolve().then(() => {
        if (viewGeneration !== this.viewGeneration) {
          return;
        }
        if (enteredAt === undefined || decoded.value.type !== "input") { return action(); }
        const input = decoded.value;
        const started = this.diagnosticNow();
        const queueMs = started - enteredAt;
        const captureId = this.diagnosticCaptureId;
        const documentId = this.diagnosticDocumentId;
        this.dependencies.terminalDiagnostics?.record("inputQueueMs", queueMs, input.sessionId);
        const finished = (): void => {
          const actionMs = this.diagnosticNow() - started;
          this.dependencies.terminalDiagnostics?.record("inputActionMs", actionMs, input.sessionId);
          if (captureId !== undefined && captureId === this.dependencies.terminalDiagnostics?.captureId &&
            captureId === input.probe?.captureId && documentId !== undefined && documentId === this.diagnosticDocumentId &&
            this.sessions.has(input.sessionId) && viewGeneration === this.viewGeneration &&
            queueMs >= 0 && queueMs <= 300_000 && actionMs >= 0 && actionMs <= 300_000) {
            this.postDiagnostic({ type: "terminalInputAck", documentId, sessionId: input.sessionId, probe: input.probe, queueMs, actionMs });
          }
        };
        return Promise.resolve(action()).then(finished, (error: unknown) => { finished(); throw error; });
      }).catch(() => {
        this.log("action-failed");
      });
    }
  }

  /** Maps a validated protocol message to its process-free host action. */
  private actionFor(
    message: WebviewMessage,
    viewGeneration: number,
    document?: CompanionDocument
  ): (() => void | PromiseLike<void>) | undefined {
    if (message.type === "companion") return () => document?.receive(message.payload);
    if(message.type.startsWith("composer"))return ()=>this.handleComposerMessage(message as ComposerWebviewMessage);
    switch (message.type) {
      case "savedReplyImport":
      case "savedReplyCopy":
        return () => this.handleSavedReply(message, viewGeneration);
      case "workspaceConfigurationSave":
        return () => this.saveWorkspaceConfiguration(message.requestId, message.config);
      case "workspaceConfigurationCancel":
        return () => {
          if (this.workspaceConfiguration?.snapshot.requestId === message.requestId) {
            this.cancelWorkspaceConfiguration();
          }
        };
      case "terminalDiagnosticsStopped":
        return () => {
          const pending = this.diagnosticStop;
          if (pending !== undefined && message.captureId === pending.captureId &&
            message.captureId === this.dependencies.terminalDiagnostics?.captureId && message.documentId === pending.documentId &&
            pending.viewGeneration === viewGeneration && message.sequence === this.diagnosticWindowSequence) {
            this.finishDiagnosticStop();
          }
        };
      case "terminalTimingWindow":
        return () => {
          this.sweepRetiredDiagnosticSessions();
          if (message.captureId !== this.diagnosticCaptureId || message.captureId !== this.dependencies.terminalDiagnostics?.captureId ||
            message.documentId !== this.diagnosticDocumentId || message.sequence <= this.diagnosticWindowSequence ||
            message.frame.sessions.some((session) => session.sessionId !== null && !this.sessions.has(session.sessionId) &&
              !this.retiredDiagnosticSessions.has(session.sessionId))) { return; }
          this.diagnosticWindowSequence = message.sequence;
          let omittedSamples = message.frame.omittedSamples;
          const sessions = message.frame.sessions.filter((session) => {
            if (session.sessionId === null || this.sessions.has(session.sessionId)) { return true; }
            for (const metric of session.metrics) { omittedSamples = Math.min(Number.MAX_SAFE_INTEGER, omittedSamples + metric.count); }
            return false;
          });
          this.dependencies.terminalDiagnostics.merge({ sessions, omittedSamples });
        };
      case "terminalOutputAck":
        return () => {
          if (message.documentId !== this.diagnosticDocumentId || message.probe.captureId !== this.dependencies.terminalDiagnostics?.captureId ||
            !this.sessions.has(message.sessionId)) { return; }
          const elapsed = this.outputProbes.complete(message.probe, message.sessionId);
          if (elapsed !== undefined) { this.dependencies.terminalDiagnostics?.record("outputRoundTripMs", elapsed, message.sessionId); }
        };
      case "terminalFocusResult":
        return () => {
          if (message.sessionId === this.dependencies.sessions.activeSessionId && this.sessions.has(message.sessionId)) {
            this.dependencies.reportTerminalFocus?.({ phase: message.phase,
              documentHasFocus: message.documentHasFocus, terminalHasFocus: message.terminalHasFocus });
          }
        };
      case "ready":
        return () => {
          this.hydrate(message.documentId);
          if (message.documentId !== undefined) document?.legacyReady(message.documentId);
        };
      case "input":
        return () => this.dependencies.actions.input(
          message.sessionId,
          message.data,
          message.isPromptSubmission
        );
      case "requestPaste":
        return () => this.queuePaste(message.sessionId, viewGeneration);
      case "openExternal":
        return () => this.openExternal(message.sessionId, message.uri, viewGeneration);
      case "resize":
        return () => this.dependencies.actions.resize(message.sessionId, message.columns, message.rows);
      case "selectSession":
        return () => this.dependencies.actions.selectSession(message.sessionId);
      case "requestRenameSession":
        return () => this.requestRenameSession(message.sessionId, viewGeneration);
      case "newSession":
        return () => this.dependencies.actions.newSession();
      case "newInFolder":
        return () => this.dependencies.actions.newInFolder();
      case "resumeSession":
        return () => {
          const saved = this.resumableSessions.find((session) => session.claudeSessionId === message.claudeSessionId);
          if (!saved?.forgetOnly && !saved?.forgetPending) {
            return this.dependencies.actions.resumeSession(message.claudeSessionId);
          }
        };
      case "forgetSession":
        return () => this.dependencies.actions.forgetSession(message.claudeSessionId);
      case "forgetDraft":
        return () => this.dependencies.actions.forgetDraft?.(message.claudeSessionId);
      case "closeSession":
        return () => this.dependencies.actions.closeSession(message.sessionId);
      case "restartFresh":
        return () => this.dependencies.actions.restartFresh(message.sessionId);
      case "previousSession":
        return () => this.dependencies.actions.previousSession();
      case "nextSession":
        return () => this.dependencies.actions.nextSession();
      case "configureWorkspace":
        return () => this.dependencies.actions.configureWorkspace();
    }
  }

  private resetSavedReplyDocument(documentId?: string): void {
    this.savedReplyDocumentId = documentId;
    this.savedReplyRequestId = 0;
    this.stopReplyUpdateId = 0;
    this.stopReplyProjection = undefined;
    this.savedReply.select(undefined);
  }

  private syncSavedReplySelection(): void {
    const session = this.activeSessionId === undefined ? undefined : this.sessions.get(this.activeSessionId);
    const identity = this.savedReplyDocumentId === undefined ? undefined : savedReplySessionIdentity(session);
    if (this.stopReplyProjection?.identity !== identity) this.stopReplyProjection = undefined;
    this.savedReply.select(identity);
  }

  /** Project only the launch selected by the host and already sent to the current webview. */
  private publishStopReply(): void {
    const capture = this.dependencies.stopReplies;
    const sessionId = this.activeSessionId;
    const documentId = this.savedReplyDocumentId;
    if (!capture || !sessionId || !documentId || !this.ready || !this.view ||
        this.dependencies.sessions.activeSessionId !== sessionId) return;

    const session = this.sessions.get(sessionId);
    const identity = savedReplySessionIdentity(session);
    const liveSession = this.dependencies.sessions.sessions.find(item => item.id === sessionId);
    if (identity === undefined || identity !== savedReplySessionIdentity(liveSession)) return;

    const target = capture.targetFor(sessionId);
    const belongsToSession = target?.sessionId === sessionId && target.claudeSessionId === session?.claudeSessionId;
    const generation = belongsToSession ? target.generation : undefined;
    const state = belongsToSession ? capture.source.stateFor(target) : undefined;
    const status = state?.status ?? "unavailable";
    const sequence = state?.reply?.sequence;
    const previous = this.stopReplyProjection;
    if (previous?.identity === identity && previous.generation === generation && previous.status === status &&
        previous.sequence === sequence) return;

    let reply: SavedReplyDisplay | null | undefined;
    if (previous?.identity === identity &&
        (previous.generation !== generation || (previous.status !== "unavailable" && state === undefined)) &&
        this.savedReply.clearCapture()) reply = null;

    const latest = state?.reply;
    let displayStatus: SavedReplyCaptureStatus = status;
    if (latest !== undefined && (status === "captured" || status === "gap")) {
      const projected = this.savedReply.capture(identity, latest.sequence, latest.text);
      if (projected.status === "captured") reply = projected.reply;
      if (projected.status === "invalid") displayStatus = "gap";
    } else if (status === "captured") {
      displayStatus = "gap";
    }

    this.stopReplyProjection = {identity, generation, status, sequence};
    this.post({
      type: "savedReplyCaptured", documentId, sessionId, identity, updateId: ++this.stopReplyUpdateId,
      status: displayStatus, ...(reply === undefined ? {} : {reply})
    });
  }

  private async handleSavedReply(message: SavedReplyWebviewMessage, viewGeneration: number): Promise<void> {
    const identity = savedReplySessionIdentity(this.sessions.get(message.sessionId));
    const isCurrent = (): boolean => identity !== undefined && this.ready &&
      this.viewGeneration === viewGeneration && this.savedReplyDocumentId === message.documentId &&
      this.activeSessionId === message.sessionId && this.dependencies.sessions.activeSessionId === message.sessionId &&
      savedReplySessionIdentity(this.sessions.get(message.sessionId)) === identity &&
      savedReplySessionIdentity(this.dependencies.sessions.sessions.find(item => item.id === message.sessionId)) === identity;
    if (!isCurrent() || message.requestId <= this.savedReplyRequestId) return;
    this.savedReplyRequestId = message.requestId;
    const envelope = {documentId: message.documentId, sessionId: message.sessionId, requestId: message.requestId};
    if (message.type === "savedReplyImport") {
      const result = await this.savedReply.import();
      if (!isCurrent()) return;
      if (result.status !== "imported") {
        this.post({type: "savedReplyFeedback", ...envelope, status: result.status});
      } else if (this.savedReply.reply !== result.reply) {
        this.post({type: "savedReplyFeedback", ...envelope, status: "stale"});
      } else {
        this.post({type: "savedReplyImported", ...envelope, reply: result.reply});
      }
      return;
    }
    this.publishStopReply();
    const status = await this.savedReply.copy(message.replyId, message.targetId, message.editedValue);
    if (isCurrent()) this.post({type: "savedReplyFeedback", ...envelope, status});
  }

  /** Prompts for and applies a presentation-only name to a still-live session. */
  private async requestRenameSession(
    sessionId: SessionId,
    viewGeneration: number
  ): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session === undefined || viewGeneration !== this.viewGeneration) {
      return;
    }
    const options: vscode.InputBoxOptions = {
      title: "Rename Claude Session",
      prompt: "Enter a name for this live session.",
      value: session.displayName,
      valueSelection: [0, session.displayName.length],
      validateInput: (value) =>
        value.trim().length === 0 ? "Session name cannot be blank." : undefined
    };
    const displayName = await (
      this.dependencies.requestSessionName?.(options) ?? vscode.window.showInputBox(options)
    );
    const normalizedName = displayName?.trim();
    if (
      normalizedName === undefined ||
      normalizedName.length === 0 ||
      viewGeneration !== this.viewGeneration ||
      !this.sessions.has(sessionId)
    ) {
      return;
    }
    await this.dependencies.actions.renameSession(sessionId, normalizedName);
  }

  /** Opens a validated web URI only for the still-current active session and webview. */
  private async openExternal(
    sessionId: SessionId,
    candidate: string,
    viewGeneration: number
  ): Promise<void> {
    if (
      viewGeneration !== this.viewGeneration ||
      sessionId !== this.activeSessionId ||
      !this.sessions.has(sessionId)
    ) {
      return;
    }
    const url = validateExternalWebUrl(candidate);
    if (url === undefined) return;
    if (this.dependencies.openExternal === undefined) {
      // Passing a string preserves percent-encoded query values through VS Code.
      await vscode.commands.executeCommand("vscode.open", url);
    } else if (!await this.dependencies.openExternal(url)) {
      this.log("external-open-failed");
    }
  }

  /** Serializes host clipboard reads so repeated paste requests retain invocation order. */
  private queuePaste(sessionId: SessionId, viewGeneration: number): Promise<void> {
    const operation = this.pasteQueue.then(() =>
      this.pasteIntoActiveSession(sessionId, viewGeneration)
    );
    this.pasteQueue = operation.catch(() => undefined);
    return operation;
  }

  /** Returns trusted clipboard data only to the still-current active terminal. */
  private async pasteIntoActiveSession(
    sessionId: SessionId,
    viewGeneration: number
  ): Promise<void> {
    if (
      viewGeneration !== this.viewGeneration ||
      sessionId !== this.activeSessionId ||
      !this.sessions.has(sessionId)
    ) {
      return;
    }
    const text = await (
      this.dependencies.readClipboardText?.() ?? vscode.env.clipboard.readText()
    );
    if (
      text.length === 0 ||
      viewGeneration !== this.viewGeneration ||
      sessionId !== this.activeSessionId ||
      !this.sessions.has(sessionId)
    ) {
      return;
    }
    this.post({ type: "paste", sessionId, data: text });
  }

  /** Sends the latest immutable session snapshot after the webview declares readiness. */
  private hydrate(documentId?: string): void {
    if (documentId === undefined ? this.ready : this.readyDocumentIds.has(documentId)) {
      return;
    }
    if (this.diagnosticDocumentId !== undefined && this.diagnosticDocumentId !== documentId) { this.resetTerminalDiagnostics(); }
    this.diagnosticDocumentId = documentId;
    if (documentId !== this.savedReplyDocumentId) this.resetSavedReplyDocument(documentId);
    this.syncSavedReplySelection();
    this.ready = true;
    if (documentId !== undefined) {
      this.readyDocumentIds.add(documentId);
    }
    this.post({
      type: "hydrate",
      sessions: [...this.sessions.values()],
      resumableSessions: this.resumableSessions,
      activeSessionId: this.activeSessionId,
      terminalFont: this.dependencies.terminalFont
    });
    this.publishStopReply();
    for (const sessionId of this.sessions.keys()) {
      const data = this.recentOutput.get(sessionId);
      if (data !== undefined) {
        this.dependencies.terminalDiagnostics?.record("replayCharacters", data.length, sessionId);
        this.post({ type: "sessionData", sessionId, data });
      }
    }
    this.refreshTerminalDiagnostics();
    if (this.workspaceConfiguration !== undefined) {
      this.post(this.workspaceConfiguration.snapshot);
    }
    if(documentId!==undefined && this.dependencies.composer!==undefined){
      void Promise.resolve(this.dependencies.composer.ready()).catch(()=>this.log("action-failed"));
      this.invalidateRecovery();
    }
  }

  /** Retains output across unavailable webviews while continuing live delivery. */
  private handleSessionData(event: SessionDataEvent): void {
    if (!this.sessions.has(event.sessionId)) {
      return;
    }
    let replayableData = event.data;
    if (this.discardingOutputLine.has(event.sessionId)) {
      const newlineIndex = replayableData.indexOf("\n");
      if (newlineIndex < 0) {
        this.postLiveData(event);
        return;
      }
      this.discardingOutputLine.delete(event.sessionId);
      replayableData = replayableData.slice(newlineIndex + 1);
    }
    const combined = (this.recentOutput.get(event.sessionId) ?? "") + replayableData;
    const retained = boundReplayableOutput(combined);
    if (retained.output === "") {
      this.recentOutput.delete(event.sessionId);
    } else {
      this.recentOutput.set(event.sessionId, retained.output);
    }
    if (retained.discardedUnterminatedLine) {
      this.discardingOutputLine.add(event.sessionId);
    }
    this.postLiveData(event);
  }

  private postLiveData(event: SessionDataEvent): void {
    if (this.diagnosticCaptureId !== this.dependencies.terminalDiagnostics?.captureId) { this.refreshTerminalDiagnostics(); }
    const probe = this.outputProbes.begin(event.sessionId);
    this.post({ type: "sessionData", sessionId: event.sessionId, data: event.data, ...(probe === undefined ? {} : { probe }) });
  }

  /** Diffs launch-ordered session snapshots into the closed renderer update stream. */
  private handleSessionsChanged(nextSessions: readonly ManagedSessionSnapshot[]): void {
    const previous = this.sessions;
    const next = new Map(nextSessions.map((session) => [session.id, session]));
    for (const sessionId of previous.keys()) {
      if (!next.has(sessionId)) {
        this.outputProbes.forgetSession(sessionId);
        if (this.diagnosticCaptureId !== undefined && this.diagnosticCaptureId === this.dependencies.terminalDiagnostics?.captureId) {
          this.sweepRetiredDiagnosticSessions();
          if (this.retiredDiagnosticSessions.size >= 128) {
            this.retiredDiagnosticSessions.delete(this.retiredDiagnosticSessions.keys().next().value!);
            this.dependencies.terminalDiagnostics.record("dropped", 1);
          }
          this.retiredDiagnosticSessions.set(sessionId, this.diagnosticNow());
        }
        this.recentOutput.delete(sessionId);
        this.discardingOutputLine.delete(sessionId);
        this.post({ type: "sessionRemoved", sessionId });
      }
    }
    for (const session of nextSessions) {
      const prior = previous.get(session.id);
      if (prior === undefined) {
        this.post({ type: "sessionAdded", session });
      } else if (!sameSession(prior, session)) {
        this.post({ type: "sessionUpdated", session });
      }
    }
    this.sessions = next;
    const previousUuids=[...previous.values()].map(session=>session.claudeSessionId).sort();
    const nextUuids=nextSessions.map(session=>session.claudeSessionId).sort();
    if(JSON.stringify(previousUuids)!==JSON.stringify(nextUuids))this.invalidateRecovery();
    this.updateWaitingBadge();
    const activeSessionId = this.dependencies.sessions.activeSessionId;
    if (activeSessionId !== this.activeSessionId) {
      this.activeSessionId = activeSessionId;
      this.post({ type: "activeSessionChanged", activeSessionId });
    }
    this.syncSavedReplySelection();
    this.publishStopReply();
    this.updateResumableSessions();
    if ([...previous.keys()].some((id) => !next.has(id))) {
      this.scheduleEligibilityRetry();
    }
  }

  /** Recomputes the resume list whenever either source changes, excluding all live UUIDs. */
  private updateResumableSessions(): void {
    const generation = ++this.eligibilityGeneration;
    const liveIds = new Set([...this.sessions.values()]
      .map((session) => session.claudeSessionId).filter((id) => id !== null));
    const next = this.dependencies.resumableSessions.sessions.filter(
      (session) => !liveIds.has(session.claudeSessionId)
    );
    const check = this.dependencies.checkConversationEligibility;
    if (check === undefined) {
      this.publishResumableSessions(next);
      return;
    }
    // Newly discovered candidates stay hidden until checked. Already checked rows remain
    // stable during refresh, while forgotten and live records disappear immediately.
    const retained = new Map(this.resumableSessions.map((session) => [session.claudeSessionId, session]));
    this.publishResumableSessions(next.flatMap((session): VisibleSavedSession[] => {
      const previous = retained.get(session.claudeSessionId);
      if (session.forgetPending || previous !== undefined) {
        return previous?.forgetOnly && !session.forgetPending ? [{ ...session, forgetOnly: true }] : [session];
      }
      return [];
    }));
    if (this.view === undefined) {
      return;
    }
    if (this.checkingEligibility) {
      this.eligibilityRefreshPending = true;
      return;
    }
    this.checkingEligibility = true;
    void this.checkResumableSessions(next, generation, check).finally(() => {
      this.checkingEligibility = false;
      if (this.eligibilityRefreshPending) {
        this.eligibilityRefreshPending = false;
        this.updateResumableSessions();
      }
    });
  }

  /** Checks one candidate at a time and ignores superseded snapshots after every await. */
  private async checkResumableSessions(
    candidates: readonly ResumableSessionSnapshot[],
    generation: number,
    check: NonNullable<SessionPanelProviderDependencies["checkConversationEligibility"]>
  ): Promise<void> {
    const eligible: VisibleSavedSession[] = [];
    const checkAlternate = this.dependencies.checkAlternateTranscript;
    for (const session of candidates) {
      if (session.forgetPending) {
        eligible.push(session);
        continue;
      }
      const result = await checkEligibility(() => check(session.claudeSessionId));
      if (generation !== this.eligibilityGeneration) {
        return;
      }
      if (result !== "absent") {
        eligible.push(session);
      } else if (session.transcriptConfigDirectory === null) {
        eligible.push({ ...session, forgetOnly: true });
      } else if (checkAlternate !== undefined && typeof session.transcriptConfigDirectory === "string") {
        const directory = session.transcriptConfigDirectory;
        const alternate = await checkEligibility(() => checkAlternate(session.claudeSessionId, directory));
        if (generation !== this.eligibilityGeneration) {
          return;
        }
        if (alternate !== "absent") {
          eligible.push({ ...session, forgetOnly: true });
        }
      }
    }
    if (generation === this.eligibilityGeneration) {
      this.publishResumableSessions(eligible);
    }
  }

  /** Retries once after close or view resolution to accommodate delayed CLI transcript flushes. */
  private scheduleEligibilityRetry(): void {
    clearTimeout(this.eligibilityRetry);
    if (this.dependencies.checkConversationEligibility !== undefined) {
      this.eligibilityRetry = setTimeout(() => this.updateResumableSessions(), 1000);
      this.eligibilityRetry.unref();
    }
  }

  /** Publishes changed eligible metadata only, leaving the persistence store untouched. */
  private publishResumableSessions(next: readonly VisibleSavedSession[]): void {
    if (next.length === this.resumableSessions.length && next.every((session, index) => {
      const previous = this.resumableSessions[index]!;
      return session.claudeSessionId === previous.claudeSessionId &&
        session.displayName === previous.displayName && session.rootId === previous.rootId &&
        session.rootLabel === previous.rootLabel && session.rootPath === previous.rootPath &&
        session.createdAt === previous.createdAt && session.lastLaunchedAt === previous.lastLaunchedAt &&
        session.forgetPending === previous.forgetPending && session.forgetOnly === previous.forgetOnly;
    })) {
      return;
    }
    this.resumableSessions = next.map((session) => ({
      claudeSessionId: session.claudeSessionId,
      displayName: session.displayName,
      rootId: session.rootId,
      rootLabel: session.rootLabel,
      rootPath: session.rootPath,
      createdAt: session.createdAt,
      lastLaunchedAt: session.lastLaunchedAt,
      ...(session.forgetPending ? { forgetPending: session.forgetPending } : {}),
      ...(session.forgetOnly ? { forgetOnly: session.forgetOnly } : {})
    }));
    this.post({ type: "resumableSessionsChanged", sessions: this.resumableSessions });
    this.invalidateRecovery();
  }

  /** Replaces locally retained snapshots without emitting pre-resolution updates. */
  private replaceSessionSnapshot(sessions: readonly ManagedSessionSnapshot[]): void {
    this.sessions = new Map(sessions.map((session) => [session.id, session]));
  }

  /** Mirrors the number of live waiting sessions in VS Code's native panel badge. */
  private updateWaitingBadge(): void {
    if (this.view === undefined) {
      return;
    }
    const waitingCount = [...this.sessions.values()].filter(
      (session) => session.state === "running" && session.activity === "waiting"
    ).length;
    this.view.badge = waitingCount === 0 ? undefined : {
      value: waitingCount,
      tooltip: waitingCount === 1
        ? "1 session waiting for input"
        : `${waitingCount} sessions waiting for input`
    };
  }

  /** The current renderer document is the only recipient of composer actions. */
  get composerDocumentId(): string | undefined { return this.ready?this.diagnosticDocumentId:undefined; }

  postComposer(message:ComposerHostMessage): void {
    if(this.composerDocumentId===undefined || ("documentId" in message && message.documentId!==this.composerDocumentId))return;
    this.post(message);
  }

  private invalidateRecovery():void {
    this.recoveryRevision+=1;this.recoveryStoreRevision=undefined;this.recoveryCursors.clear();
    const documentId=this.composerDocumentId;
    if(documentId!==undefined && this.dependencies.composer!==undefined)
      this.postComposer({type:"composerRecoveryInvalidated",documentId,revision:this.recoveryRevision});
  }

  private async handleComposerMessage(message:ComposerWebviewMessage):Promise<void> {
    const composer=this.dependencies.composer;
    if(composer===undefined || this.composerDocumentId===undefined || ("documentId" in message && message.documentId!==this.composerDocumentId))return;
    if(message.type==="composerRequestRecovery"){
      const cursor=message.cursor;
      if(cursor!==undefined && (cursor.revision!==this.recoveryRevision || !this.recoveryCursors.has(cursor.afterUuid) || this.recoveryStoreRevision===undefined)){
        this.invalidateRecovery();return;
      }
      let page;
      try{page=composer.store.recoveryPage(cursor===undefined?undefined:{...cursor,revision:this.recoveryStoreRevision!});}
      catch{this.invalidateRecovery();return;}
      if(cursor===undefined){this.recoveryCursors.clear();this.recoveryStoreRevision=page.revision;}
      const live=new Set([...this.sessions.values()].map(session=>session.claudeSessionId));
      const eligible=new Set(this.resumableSessions.filter(session=>!session.forgetOnly).map(session=>session.claudeSessionId));
      const rows=page.rows.filter(row=>!live.has(row.claudeSessionId));
      const nextCursor:RecoveryCursor|undefined=page.nextCursor===undefined?undefined:{...page.nextCursor,revision:this.recoveryRevision};
      if(nextCursor!==undefined)this.recoveryCursors.add(nextCursor.afterUuid);
      this.postComposer({type:"composerRecoveryPage",documentId:message.documentId,requestId:message.requestId,
        page:{revision:this.recoveryRevision,rows,...(nextCursor===undefined?{}:{nextCursor})},actions:rows.map(row=>eligible.has(row.claudeSessionId)?"resume":"restoreDraft")});
      return;
    }
    if(message.type==="composerRestoreDraft"){
      const source=composer.store.getRecoverable(message.claudeSessionId);
      if(source===undefined || source.draft.revision!==message.expectedRevision || [...this.sessions.values()].some(session=>session.claudeSessionId===message.claudeSessionId))return;
    }
    await composer.handle(message);
  }

  /** Posts a typed host message only while a view remains resolved. */
  private post(message: HostMessage): void {
    if (this.ready) {
      const capture = this.dependencies.terminalDiagnostics;
      if (capture?.captureId !== undefined) {
        if (this.diagnosticDeliveries?.captureId !== capture.captureId || this.diagnosticDeliveries.documentId !== this.diagnosticDocumentId) {
          this.retireDiagnosticDeliveries();
          this.diagnosticDeliveries = { active: true, pending: 0, captureId: capture.captureId,
            documentId: this.diagnosticDocumentId, capture };
        }
        const state = this.diagnosticDeliveries;
        if (state.pending < 128) {
          state.pending += 1;
          capture.record("pendingMessages", state.pending);
          const completed = completeDiagnosticDelivery.bind(undefined, new WeakRef(state));
          try { void Promise.resolve(this.view?.webview.postMessage(message)).then(completed, completed); }
          catch (error) { completed(); throw error; }
          return;
        }
        capture.record("dropped", 1);
      }
      void this.view?.webview.postMessage(message);
    }
  }

  /** Writes rejected protocol and action failures to the supplied host logger. */
  private log(reason: PanelFailureReason): void {
    this.dependencies.log?.(reason);
  }
}

/** Filesystem and parser errors must not hide a saved entry or enter logs. */
async function checkEligibility(check: () => PromiseLike<ConversationCheckResult>): Promise<ConversationCheckResult> {
  try {
    return await check();
  } catch {
    return "unknown";
  }
}

/** Compares complete snapshot values so session state changes reach the webview. */
function sameSession(left: ManagedSessionSnapshot, right: ManagedSessionSnapshot): boolean {
  return left.id === right.id &&
    left.claudeSessionId === right.claudeSessionId &&
    left.rootId === right.rootId &&
    left.displayName === right.displayName &&
    left.ordinalWithinRoot === right.ordinalWithinRoot &&
    left.state === right.state &&
    left.activity === right.activity &&
    left.hasUnreadResponse === right.hasUnreadResponse &&
    (left.activeAgentCount ?? 0) === (right.activeAgentCount ?? 0) &&
    left.launchedRootLabel === right.launchedRootLabel &&
    left.launchedRootPath === right.launchedRootPath &&
    left.launchedAt === right.launchedAt &&
    left.launchedImportIds.length === right.launchedImportIds.length &&
    left.launchedImportIds.every((rootId, index) => rootId === right.launchedImportIds[index]) &&
    left.launchedAddDirPaths.length === right.launchedAddDirPaths.length &&
    left.launchedAddDirPaths.every((path, index) => path === right.launchedAddDirPaths[index]);
}

/** Accepts only canonical absolute HTTP(S) URLs from the untrusted webview boundary. */
function validateExternalWebUrl(candidate: string): string | undefined {
  if (candidate.trim() !== candidate) {
    return undefined;
  }
  try {
    const parsed = new URL(candidate);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.hostname.length === 0 ||
      parsed.username.length !== 0 || parsed.password.length !== 0 ||
      !/^https?:\/\//iu.test(candidate)
    ) {
      return undefined;
    }
    return parsed.href;
  } catch {
    return undefined;
  }
}

/** Bounds UTF-8 replay data by discarding complete leading lines instead of partial terminal data. */
function boundReplayableOutput(output: string): {
  readonly output: string;
  readonly discardedUnterminatedLine: boolean;
} {
  const encoded = Buffer.from(output, "utf8");
  if (encoded.byteLength <= RECENT_OUTPUT_LIMIT) {
    return { output, discardedUnterminatedLine: false };
  }
  const excessBytes = encoded.byteLength - RECENT_OUTPUT_LIMIT;
  const newlineIndex = encoded.indexOf(0x0a, excessBytes);
  return newlineIndex < 0
    ? { output: "", discardedUnterminatedLine: true }
    : {
        output: encoded.subarray(newlineIndex + 1).toString("utf8"),
        discardedUnterminatedLine: false
      };
}

export { SESSION_VIEW_ID };
