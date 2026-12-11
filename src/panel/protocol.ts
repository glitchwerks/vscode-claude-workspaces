import { decodeCompanionHostMessage, decodeCompanionWebviewMessage, type CompanionHostMessage, type CompanionWebviewMessage } from "./companionProtocol";
import {
  decodeSavedReplyHostMessage, decodeSavedReplyWebviewMessage,
  type SavedReplyHostMessage, type SavedReplyWebviewMessage
} from "./savedReplyProtocol";
import type { ManagedSessionSnapshot, SessionId } from "../sessions/sessionTypes";
import type { WorkspaceSetupRoot } from "../config/setupController";
import { parseWorkspaceConfig, type WorkspaceConfig } from "../config/workspaceConfig";
import type { ResumableSessionSnapshot } from "../sessions/resumableSessionStore";
import { decodeComposerHostMessage, decodeComposerWebviewMessage, type ComposerHostMessage, type ComposerWebviewMessage } from "./composerProtocol";
import { isTerminalProbeTag, type TerminalProbeTag } from "../diagnostics/terminalProbe";
import { isTerminalMetricFrame, type TerminalMetricFrame } from "../diagnostics/terminalMetricWindow";
import {
  isCalendarValidRfc3339Timestamp,
  isCanonicalUuid
} from "../sessions/resumableSessionValidation";

const MAX_TERMINAL_DIMENSION = 1000;

export type ResumableSessionView = Omit<ResumableSessionSnapshot, "transcriptConfigDirectory"> & {
  readonly forgetOnly?: true;
};


/** Payload-free focus observations from the embedded terminal document. */
export interface TerminalFocusResult {
  readonly phase: "immediate" | "settled";
  readonly documentHasFocus: boolean;
  readonly terminalHasFocus: boolean;
}

/** Literal font metrics used by xterm for terminal-cell measurement and rendering. */
export interface TerminalFontMetrics {
  readonly fontFamily: string;
  readonly fontSize: number;
  readonly letterSpacing: number;
  readonly lineHeight: number;
}

/** Messages the webview may send to the extension host. */
export type WebviewMessage =
  | { readonly type: "companion"; readonly payload: CompanionWebviewMessage }
  | ComposerWebviewMessage
  | SavedReplyWebviewMessage
  | { readonly type: "workspaceConfigurationSave"; readonly requestId: string; readonly config: WorkspaceConfig }
  | { readonly type: "workspaceConfigurationCancel"; readonly requestId: string }
  | { readonly type: "terminalDiagnosticsStopped"; readonly documentId: string; readonly captureId: string; readonly sequence: number }
  | { readonly type: "terminalTimingWindow"; readonly documentId: string; readonly captureId: string; readonly sequence: number; readonly frame: TerminalMetricFrame }
  | {
      readonly type: "terminalOutputAck";
      readonly documentId: string;
      readonly sessionId: SessionId;
      readonly probe: TerminalProbeTag;
      readonly parseMs: number;
      readonly pendingWrites: number;
    }
  | ({ readonly type: "terminalFocusResult"; readonly sessionId: SessionId } & TerminalFocusResult)
  | { readonly type: "ready"; readonly documentId?: string }
  | {
      readonly type: "input";
      readonly sessionId: SessionId;
      readonly data: string;
      readonly isPromptSubmission: boolean;
      readonly probe?: TerminalProbeTag;
    }
  | { readonly type: "requestPaste"; readonly sessionId: SessionId }
  | { readonly type: "openExternal"; readonly sessionId: SessionId; readonly uri: string }
  | {
      readonly type: "resize";
      readonly sessionId: SessionId;
      readonly columns: number;
      readonly rows: number;
    }
  | { readonly type: "selectSession"; readonly sessionId: SessionId }
  | { readonly type: "requestRenameSession"; readonly sessionId: SessionId }
  | { readonly type: "newSession" }
  | { readonly type: "newInFolder" }
  | { readonly type: "resumeSession"; readonly claudeSessionId: string }
  | { readonly type: "forgetSession"; readonly claudeSessionId: string }
  | { readonly type: "forgetDraft"; readonly claudeSessionId: string }
  | { readonly type: "closeSession"; readonly sessionId: SessionId }
  | { readonly type: "restartFresh"; readonly sessionId: SessionId }
  | { readonly type: "previousSession" }
  | { readonly type: "nextSession" }
  | { readonly type: "configureWorkspace" };

/** Messages the extension host may send to the webview. */
export type HostMessage =
  | { readonly type: "companion"; readonly payload: CompanionHostMessage }
  | ComposerHostMessage
  | SavedReplyHostMessage
  | WorkspaceConfigurationMessage
  | { readonly type: "terminalDiagnostics"; readonly documentId: string; readonly captureId: string | null }
  | {
      readonly type: "terminalInputAck";
      readonly documentId: string;
      readonly sessionId: SessionId;
      readonly probe: TerminalProbeTag;
      readonly queueMs: number;
      readonly actionMs: number;
    }
  | {
      readonly type: "hydrate";
      readonly sessions: readonly ManagedSessionSnapshot[];
      readonly resumableSessions: readonly ResumableSessionView[];
      readonly activeSessionId: SessionId | undefined;
      readonly terminalFont: TerminalFontMetrics;
    }
  | { readonly type: "resumableSessionsChanged"; readonly sessions: readonly ResumableSessionView[] }
  | { readonly type: "sessionAdded"; readonly session: ManagedSessionSnapshot }
  | { readonly type: "sessionUpdated"; readonly session: ManagedSessionSnapshot }
  | { readonly type: "sessionRemoved"; readonly sessionId: SessionId }
  | { readonly type: "sessionData"; readonly sessionId: SessionId; readonly data: string; readonly probe?: TerminalProbeTag }
  | { readonly type: "paste"; readonly sessionId: SessionId; readonly data: string }
  | { readonly type: "focusSession"; readonly sessionId: SessionId }
  | {
      readonly type: "activeSessionChanged";
      readonly activeSessionId: SessionId | undefined;
    };

export type WorkspaceConfigurationMessage =
  | { readonly type: "workspaceConfigurationOpen"; readonly requestId: string; readonly roots: readonly WorkspaceSetupRoot[]; readonly config: WorkspaceConfig }
  | { readonly type: "workspaceConfigurationClose" | "workspaceConfigurationError"; readonly requestId: string };

/** Successful or rejected result from a closed-protocol decoder. */
export type DecodeResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

/** A saved reply belongs to one running launch of a managed session. */
export function savedReplySessionIdentity(session: ManagedSessionSnapshot | undefined): string | undefined {
  return session?.state === "running"
    ? JSON.stringify([session.id, session.claudeSessionId, session.launchedAt])
    : undefined;
}

/** Decodes and validates an untrusted message delivered from the webview. */
export function decodeWebviewMessage(value: unknown): DecodeResult<WebviewMessage> {
  if (isRecord(value) && (value.type === "savedReplyImport" || value.type === "savedReplyCopy")) {
    return decodeSavedReplyWebviewMessage(value);
  }
  if (isRecord(value) && value.type === "companion") {
    if (!hasExactKeys(value, ["type", "payload"])) return rejected("Invalid companion envelope.");
    // The directional decoder counts this exact wrapper, including escaped UTF-8 bytes.
    const result = decodeCompanionWebviewMessage(value.payload);
    return result.ok ? accepted({ type: "companion", payload: result.value }) : result;
  }
  if (isRecord(value) && typeof value.type === "string" && value.type.startsWith("composer")) {
    return decodeComposerWebviewMessage(value);
  }
  if (!isRecord(value) || typeof value.type !== "string") {
    return rejected("Message must be an object with a type.");
  }

  switch (value.type) {
    case "workspaceConfigurationSave": {
      const config = parseWorkspaceConfig(value.config);
      return hasExactKeys(value, ["type", "requestId", "config"]) && isSessionId(value.requestId) && config !== undefined
        ? accepted({ type: value.type, requestId: value.requestId, config })
        : rejected("Invalid workspace configuration.");
    }
    case "workspaceConfigurationCancel":
      return hasExactKeys(value, ["type", "requestId"]) && isSessionId(value.requestId)
        ? accepted({ type: value.type, requestId: value.requestId })
        : rejected("Invalid workspace configuration request.");
    case "terminalDiagnosticsStopped":
      return hasExactKeys(value, ["type", "documentId", "captureId", "sequence"]) &&
        isCanonicalUuid(value.documentId) && isCanonicalUuid(value.captureId) &&
        typeof value.sequence === "number" && Number.isSafeInteger(value.sequence) && value.sequence >= 0 && value.sequence <= 256
        ? accepted({ type: "terminalDiagnosticsStopped", documentId: value.documentId, captureId: value.captureId, sequence: value.sequence })
        : rejected("Final timing acknowledgements require exact bounded sequence and identities.");
    case "terminalTimingWindow":
      return hasExactKeys(value, ["type", "documentId", "captureId", "sequence", "frame"]) &&
        isCanonicalUuid(value.documentId) && isCanonicalUuid(value.captureId) &&
        typeof value.sequence === "number" && Number.isInteger(value.sequence) && value.sequence >= 1 && value.sequence <= 256 &&
        isTerminalMetricFrame(value.frame, true)
        ? accepted({ type: "terminalTimingWindow", documentId: value.documentId, captureId: value.captureId,
          sequence: value.sequence, frame: value.frame })
        : rejected("Frontend timing windows require exact bounded numeric aggregates and identities.");
    case "terminalOutputAck":
      return hasExactKeys(value, ["type", "documentId", "sessionId", "probe", "parseMs", "pendingWrites"]) &&
        isCanonicalUuid(value.documentId) && isSessionId(value.sessionId) && isTerminalProbeTag(value.probe) &&
        isDiagnosticDuration(value.parseMs) && typeof value.pendingWrites === "number" &&
        Number.isSafeInteger(value.pendingWrites) && value.pendingWrites >= 0
        ? accepted({ type: "terminalOutputAck", documentId: value.documentId, sessionId: value.sessionId,
          probe: value.probe, parseMs: value.parseMs, pendingWrites: value.pendingWrites })
        : rejected("Output timing acknowledgements require exact bounded numeric fields and identities.");
    case "terminalFocusResult":
      return hasExactKeys(value, ["type", "sessionId", "phase", "documentHasFocus", "terminalHasFocus"]) &&
        isSessionId(value.sessionId) &&
        (value.phase === "immediate" || value.phase === "settled") &&
        typeof value.documentHasFocus === "boolean" && typeof value.terminalHasFocus === "boolean"
        ? accepted({ type: "terminalFocusResult", sessionId: value.sessionId, phase: value.phase,
          documentHasFocus: value.documentHasFocus, terminalHasFocus: value.terminalHasFocus })
        : rejected("Terminal focus results require only a session id, phase and focus flags.");
    case "ready":
      if (hasExactKeys(value, ["type"])) {
        return accepted({ type: "ready" });
      }
      return hasExactKeys(value, ["type", "documentId"]) && isCanonicalUuid(value.documentId)
        ? accepted({ type: "ready", documentId: value.documentId })
        : rejected("Ready messages require only a canonical renderer document UUID.");
    case "newSession":
    case "newInFolder":
    case "previousSession":
    case "nextSession":
    case "configureWorkspace":
      return hasExactKeys(value, ["type"])
        ? accepted(value as WebviewMessage)
        : rejected("Message contains unsupported fields.");
    case "resumeSession":
    case "forgetSession":
    case "forgetDraft":
      return hasExactKeys(value, ["type", "claudeSessionId"]) && isCanonicalUuid(value.claudeSessionId)
        ? accepted({ type: value.type, claudeSessionId: value.claudeSessionId })
        : rejected("Saved-session actions require only a canonical Claude session UUID.");
    case "input":
      return hasExactKeysWithOptional(value, ["type", "sessionId", "data", "isPromptSubmission"], "probe") &&
        isSessionId(value.sessionId) &&
        typeof value.data === "string" &&
        typeof value.isPromptSubmission === "boolean"
        ? accepted({
            type: "input",
            sessionId: value.sessionId,
            data: value.data,
            isPromptSubmission: value.isPromptSubmission,
            ...diagnosticProbeFields(value.probe)
          })
        : rejected("Input requires a session id, string data, and submission intent.");
    case "resize":
      return hasExactKeys(value, ["type", "sessionId", "columns", "rows"]) &&
        isSessionId(value.sessionId) &&
        isDimension(value.columns) &&
        isDimension(value.rows)
        ? accepted({
            type: "resize",
            sessionId: value.sessionId,
            columns: value.columns,
            rows: value.rows
          })
        : rejected("Resize requires a session id and positive safe integer dimensions.");
    case "openExternal":
      return hasExactKeys(value, ["type", "sessionId", "uri"]) &&
        isSessionId(value.sessionId) &&
        typeof value.uri === "string" &&
        value.uri.length > 0
        ? accepted({ type: "openExternal", sessionId: value.sessionId, uri: value.uri })
        : rejected("External navigation requires a session id and URI string.");
    case "selectSession":
    case "requestPaste":
    case "requestRenameSession":
    case "closeSession":
    case "restartFresh":
      return hasExactKeys(value, ["type", "sessionId"]) && isSessionId(value.sessionId)
        ? accepted({ type: value.type, sessionId: value.sessionId })
        : rejected("Session action requires a session id.");
    default:
      return rejected("Message type is not supported.");
  }
}

/** Decodes host messages before they are consumed by the webview renderer. */
export function decodeHostMessage(value: unknown): DecodeResult<HostMessage> {
  if (isRecord(value) && (value.type === "savedReplyImported" || value.type === "savedReplyFeedback" || value.type === "savedReplyCaptured")) {
    return decodeSavedReplyHostMessage(value);
  }
  if (isRecord(value) && value.type === "companion") {
    if (!hasExactKeys(value, ["type", "payload"])) return rejected("Invalid companion envelope.");
    // The directional decoder counts this exact wrapper, including escaped UTF-8 bytes.
    const result = decodeCompanionHostMessage(value.payload);
    return result.ok ? accepted({ type: "companion", payload: result.value }) : result;
  }
  if (isRecord(value) && typeof value.type === "string" && value.type.startsWith("composer")) {
    return decodeComposerHostMessage(value);
  }
  if (!isRecord(value) || typeof value.type !== "string") {
    return rejected("Message must be an object with a type.");
  }

  switch (value.type) {
    case "workspaceConfigurationOpen": {
      const config = parseWorkspaceConfig(value.config);
      return hasExactKeys(value, ["type", "requestId", "roots", "config"]) && isSessionId(value.requestId) &&
        isArrayOf(value.roots, (root): root is WorkspaceSetupRoot => isRecord(root) &&
          hasExactKeys(root, ["id", "label"]) && isSessionId(root.id) && typeof root.label === "string") &&
        config !== undefined && value.roots.length === config.configuredRoots.length &&
        value.roots.every(({ id }, index) => id === config.configuredRoots[index])
        ? accepted({ type: value.type, requestId: value.requestId, roots: value.roots, config })
        : rejected("Invalid workspace configuration snapshot.");
    }
    case "workspaceConfigurationClose":
    case "workspaceConfigurationError":
      return hasExactKeys(value, ["type", "requestId"]) && isSessionId(value.requestId)
        ? accepted({ type: value.type, requestId: value.requestId })
        : rejected("Invalid workspace configuration response.");
    case "terminalDiagnostics":
      return hasExactKeys(value, ["type", "documentId", "captureId"]) && isCanonicalUuid(value.documentId) &&
        (value.captureId === null || isCanonicalUuid(value.captureId))
        ? accepted({ type: "terminalDiagnostics", documentId: value.documentId, captureId: value.captureId })
        : rejected("Terminal capture controls require exact canonical document and capture identities.");
    case "terminalInputAck":
      return hasExactKeys(value, ["type", "documentId", "sessionId", "probe", "queueMs", "actionMs"]) &&
        isCanonicalUuid(value.documentId) && isSessionId(value.sessionId) && isTerminalProbeTag(value.probe) &&
        isDiagnosticDuration(value.queueMs) && isDiagnosticDuration(value.actionMs)
        ? accepted({ type: "terminalInputAck", documentId: value.documentId, sessionId: value.sessionId,
          probe: value.probe, queueMs: value.queueMs, actionMs: value.actionMs })
        : rejected("Input timing acknowledgements require exact bounded numeric fields and identities.");
    case "hydrate":
      return hasExactKeysWithOptional(value, ["type", "sessions", "resumableSessions", "terminalFont"], "activeSessionId") &&
        isArrayOf(value.sessions, isSession) &&
        isResumableSessions(value.resumableSessions) &&
        isOptionalSessionId(value.activeSessionId) &&
        isTerminalFontMetrics(value.terminalFont)
        ? accepted({
            type: "hydrate",
            sessions: value.sessions,
            resumableSessions: value.resumableSessions,
            activeSessionId: value.activeSessionId,
            terminalFont: value.terminalFont
          })
        : rejected("Hydration requires valid live and resumable sessions, active session id, and terminal font metrics.");
    case "resumableSessionsChanged":
      return hasExactKeys(value, ["type", "sessions"]) && isResumableSessions(value.sessions)
        ? accepted({ type: "resumableSessionsChanged", sessions: value.sessions })
        : rejected("Resumable updates require valid unique session records.");
    case "sessionAdded":
    case "sessionUpdated":
      return hasExactKeys(value, ["type", "session"]) && isSession(value.session)
        ? accepted({ type: value.type, session: value.session })
        : rejected("Session updates require a valid session.");
    case "focusSession":
    case "sessionRemoved":
      return hasExactKeys(value, ["type", "sessionId"]) && isSessionId(value.sessionId)
        ? accepted({ type: value.type, sessionId: value.sessionId })
        : rejected("Session removal and focus require a session id.");
    case "sessionData":
      return hasExactKeysWithOptional(value, ["type", "sessionId", "data"], "probe") &&
        isSessionId(value.sessionId) && typeof value.data === "string"
        ? accepted({ type: "sessionData", sessionId: value.sessionId, data: value.data,
          ...diagnosticProbeFields(value.probe) })
        : rejected("Session data requires a session id and string data with only optional timing metadata.");
    case "paste":
      return hasExactKeys(value, ["type", "sessionId", "data"]) &&
        isSessionId(value.sessionId) &&
        typeof value.data === "string"
        ? accepted({ type: value.type, sessionId: value.sessionId, data: value.data })
        : rejected("Session data requires a session id and string data.");
    case "activeSessionChanged":
      return hasExactKeysWithOptional(value, ["type"], "activeSessionId") &&
        isOptionalSessionId(value.activeSessionId)
        ? accepted({ type: "activeSessionChanged", activeSessionId: value.activeSessionId })
        : rejected("Active session changes require a valid optional session id.");
    default:
      return rejected("Message type is not supported.");
  }
}

/** Invalid optional diagnostics never discard otherwise valid terminal input or output. */
function diagnosticProbeFields(value: unknown): { readonly probe?: TerminalProbeTag } {
  return isTerminalProbeTag(value) ? { probe: { captureId: value.captureId, sequence: value.sequence } } : {};
}

/** Bounds local timing spans independently of either process's clock origin. */
function isDiagnosticDuration(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 300_000;
}

/** Identifies JSON-like object records while excluding arrays and null. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Confirms that a message carries only the fields allowed by its type. */
function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actualKeys = Object.keys(value);
  return actualKeys.length === keys.length && actualKeys.every((key) => keys.includes(key));
}

/** Allows one JSON-omittable field while requiring every other field exactly once. */
function hasExactKeysWithOptional(
  value: Record<string, unknown>,
  requiredKeys: readonly string[],
  ...optionalKeys: string[]
): boolean {
  const actualKeys = Object.keys(value);
  return requiredKeys.every((key) => Object.hasOwn(value, key)) &&
    actualKeys.every((key) => optionalKeys.includes(key) || requiredKeys.includes(key));
}

/** Accepts non-empty string session identifiers. */
function isSessionId(value: unknown): value is SessionId {
  return typeof value === "string" && value.length > 0;
}

/** Accepts the absence of an active session or a non-empty session identifier. */
function isOptionalSessionId(value: unknown): value is SessionId | undefined {
  return value === undefined || isSessionId(value);
}

/** Validates every own array element without accepting sparse or inherited entries. */
function isArrayOf<T>(
  value: unknown,
  isElement: (entry: unknown) => entry is T
): value is readonly T[] {
  if (!Array.isArray(value)) {
    return false;
  }

  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index) || !isElement(value[index])) {
      return false;
    }
  }

  return true;
}

/** Accepts bounded positive terminal-cell dimensions safe for the managed PTY boundary. */
function isDimension(value: unknown): value is number {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= MAX_TERMINAL_DIMENSION;
}

/** Accepts finite, positive terminal metrics and a literal non-empty font family. */
function isTerminalFontMetrics(value: unknown): value is TerminalFontMetrics {
  return isRecord(value) &&
    hasExactKeys(value, ["fontFamily", "fontSize", "letterSpacing", "lineHeight"]) &&
    typeof value.fontFamily === "string" &&
    value.fontFamily.trim().length > 0 &&
    typeof value.fontSize === "number" &&
    Number.isFinite(value.fontSize) &&
    value.fontSize >= 6 &&
    value.fontSize <= 100 &&
    typeof value.letterSpacing === "number" &&
    Number.isInteger(value.letterSpacing) &&
    value.letterSpacing >= -5 &&
    typeof value.lineHeight === "number" &&
    Number.isFinite(value.lineHeight) &&
    value.lineHeight >= 1;
}

/** Validates the immutable session snapshot passed to presentation code. */
function isSession(value: unknown): value is ManagedSessionSnapshot {
  return isRecord(value) &&
    hasExactKeysWithOptional(value, [
      "id",
      "claudeSessionId",
      "rootId",
      "displayName",
      "ordinalWithinRoot",
      "state",
      "activity",
      "hasUnreadResponse",
      "launchedImportIds",
      "launchedAddDirPaths",
      "launchedRootLabel",
      "launchedRootPath",
      "launchedAt"
    ],"activeAgentCount") &&
    isSessionId(value.id) &&
    (value.claudeSessionId === null || typeof value.claudeSessionId === "string") &&
    typeof value.rootId === "string" &&
    typeof value.displayName === "string" &&
    typeof value.ordinalWithinRoot === "number" &&
    Number.isInteger(value.ordinalWithinRoot) &&
    value.ordinalWithinRoot > 0 &&
    (value.state === "starting" || value.state === "running" || value.state === "closing") &&
    (value.activity === "idle" || value.activity === "working" || value.activity === "waiting") &&
    typeof value.hasUnreadResponse === "boolean" &&
    (value.activeAgentCount === undefined || (typeof value.activeAgentCount === "number" && Number.isSafeInteger(value.activeAgentCount) && value.activeAgentCount >= 0)) &&
    isArrayOf(value.launchedImportIds, (id): id is string => typeof id === "string") &&
    isArrayOf(
      value.launchedAddDirPaths,
      (path): path is string => typeof path === "string" && path.length > 0
    ) &&
    [value.launchedRootLabel, value.launchedRootPath].every(
      (field) => typeof field === "string" && field.trim().length > 0
    ) &&
    typeof value.launchedAt === "number" &&
    Number.isFinite(value.launchedAt);
}

/** Validates complete resumable records identically for hydration and incremental updates. */
function isResumableSession(value: unknown): value is ResumableSessionView {
  return isRecord(value) && hasExactKeysWithOptional(value, [
    "claudeSessionId", "displayName", "rootId", "rootLabel", "rootPath", "createdAt", "lastLaunchedAt"
  ], "forgetPending", "forgetOnly") && (value.forgetPending === undefined || value.forgetPending === true) &&
    (value.forgetOnly === undefined || value.forgetOnly === true) &&
    isCanonicalUuid(value.claudeSessionId) &&
    [value.displayName, value.rootId, value.rootLabel, value.rootPath].every(
      (field) => typeof field === "string" && field.trim().length > 0
    ) && [value.createdAt, value.lastLaunchedAt].every(isCalendarValidRfc3339Timestamp);
}

/** Rejects sparse records and repeated identities before presentation consumes the array. */
function isResumableSessions(value: unknown): value is readonly ResumableSessionView[] {
  return isArrayOf(value, isResumableSession) &&
    new Set(value.map((session) => session.claudeSessionId)).size === value.length;
}

/** Creates a typed successful decode result. */
function accepted<T>(value: T): DecodeResult<T> {
  return { ok: true, value };
}

/** Creates a typed rejected decode result without throwing on untrusted data. */
function rejected<T>(error: string): DecodeResult<T> {
  return { ok: false, error };
}
