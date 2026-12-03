import type * as vscode from "vscode";

import { type EventLogLevel, type LogLevel, shouldLog } from "./logLevel";
import { composerShortcutDefaults, readClaudeBackspaceBindings } from "./composerShortcutTrace";
import type { DraftImportReason, DraftImportSave } from "../composer/composerTypes";
import type { LaunchSpec } from "../launch/launchPlanner";
import type { SessionLifecycleLogger } from "../sessions/sessionTypes";
import type { RootId } from "../workspace/workspaceModel";
import type { AttentionCaptureMessage } from "../attention/attentionDiagnostics";
import type { TerminalDiagnosticMessage } from "../diagnostics/terminalDiagnostics";
import type { SnoreToastCallbackAction } from "../attention/snoreToastActivationServer";

const REDACTED_VALUE = "[redacted]";

export type PanelFailureReason = "invalid-message" | "action-failed" | "external-open-failed";
export type AttentionChannelFailureOperation = "initialize" | "cleanup" | "prune" | "settings" | "watch";

/** Removes workspace and MCP configuration paths while retaining diagnostic flag structure. */
export function redactLaunchArgs(args: readonly string[]): readonly string[] {
  return args.map((argument, index) => {
    if (args[index - 1] === "--mcp-config" || args[index - 1] === "--add-dir") {
      return REDACTED_VALUE;
    }

    return argument.replace(/^(--mcp-config|--add-dir)=.*$/su, `$1=${REDACTED_VALUE}`);
  });
}

/** Writes structured Claude Workspaces diagnostics to one VS Code output channel. */
export class OutputLogger implements vscode.Disposable, SessionLifecycleLogger {
  private level: LogLevel;
  private readonly now: () => Date;

  constructor(
    private readonly channel: vscode.OutputChannel,
    options: Readonly<{ level?: LogLevel; now?: () => Date }> = {}
  ) {
    this.level = options.level ?? "info";
    this.now = options.now ?? (() => new Date());
  }

  setLevel(level: LogLevel): void {
    this.level = level;
  }

  configurationSummary(
    rootCount: number,
    savedWorkspace: boolean,
    logLevel: LogLevel,
    customExecutableConfigured: boolean
  ): void {
    this.write("debug", "configuration-summary", () => ({ rootCount, savedWorkspace, logLevel, customExecutableConfigured }));
  }

  capabilityStarted(): void {
    this.write("trace", "capability-started");
  }

  capabilityResult(outcome: "supported" | "unsupported" | "failed"): void {
    this.write("debug", "capability-result", () => ({ outcome }));
  }

  launchRequest(rootMode: "default" | "explicit", resume: boolean): void {
    this.write("trace", "launch-request", () => ({ rootMode, resume }));
  }

  persistenceWrite(
    operation: "create" | "resume" | "rename" | "forget" | "clear",
    outcome: "success" | "failed",
    sessionId: string
  ): void {
    this.write(outcome === "failed" ? "error" : "debug", "persistence-write", () => ({ operation, outcome, sessionId }));
  }

  resumeRejected(
    reason: "unknown-session" | "forget-pending" | "already-live" | "root-unavailable" | "unsupported" | "process-failed",
    sessionId?: string
  ): void {
    this.write("debug", "resume-rejected", () => ({ reason, ...(sessionId === undefined ? {} : { sessionId }) }));
  }

  resumeRequested(sessionId?: string): void {
    this.write("trace", "resume-requested", () => sessionId === undefined ? {} : { sessionId });
  }

  composerDraftImport(save: DraftImportSave, reason: DraftImportReason, sessionId: string): void {
    this.write("trace", "composer-draft-import", () => ({ sessionId, save, reason }));
  }

  async composerDraftShortcuts(sessionId: string, launch: Pick<LaunchSpec, "cwd" | "env">, manifest: unknown): Promise<void> {
    if (!shouldLog(this.level, "trace")) return;
    const claude = await readClaudeBackspaceBindings(launch);
    this.write("trace", "composer-draft-shortcuts", () => ({
      sessionId,
      claude,
      vscode: { extensionDefaults: composerShortcutDefaults(manifest) }
    }));
  }

  panelFailure(reason: PanelFailureReason): void {
    this.write("error", "panel-failure", () => ({ reason }));
  }

  attentionChannelDisabled(reason: "non-windows" | "remote-host"): void {
    this.write("info", "attention-channel-disabled", () => ({ reason }));
  }

  attentionChannelReady(channelId: string): void {
    this.write("debug", "attention-channel-ready", () => ({ channelId }));
  }

  attentionChannelFailure(
    operation: AttentionChannelFailureOperation,
    channelEntry?: string
  ): void {
    this.write("warn", "attention-channel-failure", () => ({
      operation,
      ...(channelEntry === undefined ? {} : { channelEntry })
    }));
  }

  attentionNotificationFailure(): void {
    this.write("warn", "attention-notification-failure");
  }

  attentionNotificationEvent(
    stage: "launch-requested" | "panel-focus-requested" | "panel-focus-completed" | "session-activated" |
      "window-focus-requested" | "window-focus-completed" | "terminal-focus-requested"
  ): void {
    this.write("debug", "attention-notification-stage", () => ({ stage }));
  }

  attentionNotificationCallback(action: SnoreToastCallbackAction, matched: boolean): void {
    this.write("debug", "attention-notification-callback", () => ({ action, matched }));
  }

  attentionTerminalFocus(phase: "immediate" | "settled", documentHasFocus: boolean, terminalHasFocus: boolean): void {
    this.write("debug", "attention-terminal-focus-result", () => ({ phase, documentHasFocus, terminalHasFocus }));
  }

  attentionHooksDisabled(reason: "unsupported" | "failed"): void {
    this.write("info", "attention-hooks-disabled", () => ({ reason }));
  }

  configurationReset(error: unknown): void {
    this.write("warn", "configuration-reset", () => ({ message: redactSensitiveText(errorMessage(error)) }));
  }

  launchPlan(spec: LaunchSpec): void {
    this.write("debug", "launch-plan", () => ({
      executable: spec.executable,
      args: redactLaunchArgs(spec.args),
      rootId: REDACTED_VALUE,
      importedRootCount: spec.importedRoots.length,
      skippedImportCount: spec.skippedImportIds.length
    }));
  }

  skippedImports(_rootId: RootId, skippedRootIds: readonly RootId[]): void {
    this.write("warn", "skipped-imports", () => ({ rootId: REDACTED_VALUE, skippedImportCount: skippedRootIds.length }));
  }

  startupError(error: unknown): void {
    this.write("error", "startup-error", () => ({ message: redactSensitiveText(errorMessage(error)) }));
  }

  sessionStarting(sessionId: string): void {
    this.write("info", "session-starting", () => ({ sessionId }));
  }

  sessionRunning(sessionId: string): void {
    this.write("info", "session-running", () => ({ sessionId }));
  }

  inputQueued(sessionId: string, characterCount: number): void {
    this.write("trace", "session-input-queued", () => ({ sessionId, characterCount }));
  }

  inputWritten(sessionId: string, characterCount: number): void {
    this.write("trace", "session-input-written", () => ({ sessionId, characterCount }));
  }

  outputReceived(sessionId: string, characterCount: number): void {
    this.write("trace", "session-output-received", () => ({ sessionId, characterCount }));
  }

  processExit(sessionId: string, exitCode: number, signal?: number): void {
    const level = exitCode === 0 && (signal === undefined || signal === 0) ? "info" : "warn";
    this.write(level, "process-exit", () => ({ sessionId, exitCode, ...(signal === undefined ? {} : { signal }) }));
  }

  shutdown(sessionIds: readonly string[]): void {
    this.write("info", "shutdown", () => ({ sessionIds }));
  }

  terminationDelayed(sessionId: string): void {
    this.write("warn", "termination-delayed", () => ({ sessionId }));
  }

  terminationError(sessionId: string, error: unknown): void {
    this.write("error", "termination-error", () => ({ sessionId, message: redactSensitiveText(errorMessage(error)) }));
  }

  dispose(): void {
    this.channel.dispose();
  }

  /** Reveals the extension-owned diagnostics channel on demand. */
  show(): void {
    this.channel.show(true);
  }

  /** Explicit temporary capture is visible even when ordinary logging is off. */
  attentionDiagnostic(message: AttentionCaptureMessage): void {
    try {
      this.channel.appendLine(JSON.stringify({ diagnostic: "activity", ...message }));
    } catch {
      // Capture does not affect session activity when Output is unavailable.
    }
  }

  /** Explicit payload-free terminal capture is independent of ordinary verbosity. */
  terminalDiagnostic(message: TerminalDiagnosticMessage): void {
    try { this.channel.appendLine(JSON.stringify({ diagnostic: "terminal", ...message })); }
    catch { /* Output-channel failures cannot affect terminal input or rendering. */ }
  }

  private write(
    level: EventLogLevel,
    event: string,
    context: () => Readonly<Record<string, unknown>> = () => ({})
  ): void {
    if (!shouldLog(this.level, level)) {
      return;
    }

    let timestamp = "1970-01-01T00:00:00.000Z";
    try {
      timestamp = this.now().toISOString();
      this.channel.appendLine(JSON.stringify({ timestamp, level, event, ...context() }));
    } catch {
      try {
        this.channel.appendLine(JSON.stringify({ timestamp, level: "error", event: "logging-serialization-failed" }));
      } catch {
        // Diagnostics are best-effort, including when the output channel itself is unavailable.
      }
    }
  }
}

function errorMessage(error: unknown): string {
  try {
    return String(error instanceof Error ? error.message : error);
  } catch {
    return "Unknown error";
  }
}

function redactSensitiveText(value: string): string {
  return value
    .replace(
      /--(mcp-config|add-dir)=(?:"[^"]*"|'[^']*'|[\s\S]*?)(?=\s+--[\w-]+(?:=|\s|$)|$)/gu,
      `--$1=${REDACTED_VALUE}`
    )
    .replace(
      /--(mcp-config|add-dir)\s+(?:"[^"]*"|'[^']*'|[\s\S]*?)(?=\s+--[\w-]+(?:=|\s|$)|$)/gu,
      `--$1 ${REDACTED_VALUE}`
    );
}
