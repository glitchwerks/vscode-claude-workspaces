import { SavedReplyController } from "../../src/companion/savedReply";
import type { HostMessage } from "../../src/panel/protocol";
import { savedReplySessionIdentity } from "../../src/panel/protocol";
import type { SavedReplyCaptureStatus, SavedReplyDisplay, SavedReplyFeedbackStatus } from "../../src/panel/savedReplyProtocol";
import type { ManagedSessionSnapshot } from "../../src/sessions/sessionTypes";
import { fixtureUuid, liveSession } from "./fixtures";
import type { WebviewHarness } from "./webviewPage";
import { documentId } from "./composerFixtures";

/**
 * Synthetic replies built with the production SavedReplyController, so the
 * nodes and copy targets are exactly what the host would send.
 */

export const WIDE_COMMAND = "node scripts/a-really-long-command-name.js --flag-one value --flag-two \"quoted value with spaces\" " +
  "--flag-three another-value --flag-four yet-another-value | tee build-output.log";

export const LINK_URL = "https://example.invalid/docs/page?query=1&b=two#fragment";

/** Covers 215-companion.md C01, C03, C05, C06/C07, C08, C09, C10 and C15. */
export const REPLY_TEXT = [
  "I ran the build and it passed. Use this:",
  "",
  "```bash",
  "npm run build && npm test",
  "```",
  "",
  "A command wider than the panel:",
  "",
  "```bash",
  WIDE_COMMAND,
  "```",
  "",
  "The same short command again:",
  "",
  "```bash",
  "npm run build && npm test",
  "```",
  "",
  "Generic code:",
  "",
  "```ts",
  "const answer = 42;",
  "```",
  "",
  "Edit `src/panel/My File ü.ts` next. Maybe ./notes/todo.md:12, too.",
  "",
  `See [the docs](${LINK_URL}) or https://example.invalid/plain and the word src.`,
  "",
  "<b>not bold</b> <img src=x onerror=alert(1)>"
].join("\n");

export function replySession(index = 0): ManagedSessionSnapshot {
  return liveSession(index, { claudeSessionId: fixtureUuid(800 + index) });
}

export function buildReply(session: ManagedSessionSnapshot, text = REPLY_TEXT): SavedReplyDisplay {
  const identity = savedReplySessionIdentity(session)!;
  const controller = new SavedReplyController({ readText: async () => "", writeText: async () => undefined });
  controller.select(identity);
  const result = controller.capture(identity, 1, text);
  if (result.status !== "captured") throw new Error(`fixture reply was not captured: ${result.status}`);
  return result.reply;
}

let updateId = 0;
export async function capture(
  h: WebviewHarness,
  session: ManagedSessionSnapshot,
  status: SavedReplyCaptureStatus,
  reply?: SavedReplyDisplay | null
): Promise<void> {
  await h.post({
    type: "savedReplyCaptured",
    documentId: await documentId(h),
    sessionId: session.id,
    identity: savedReplySessionIdentity(session)!,
    updateId: ++updateId,
    status,
    ...(reply === undefined ? {} : { reply })
  } as HostMessage);
}

/** Answers the most recent import / copy request with host feedback or an imported reply. */
export async function respond(
  h: WebviewHarness,
  session: ManagedSessionSnapshot,
  answer: { feedback: SavedReplyFeedbackStatus } | { imported: SavedReplyDisplay }
): Promise<void> {
  const request = [...await h.sent()].reverse().find((m) => m.type === "savedReplyImport" || m.type === "savedReplyCopy");
  if (!request || !("requestId" in request)) throw new Error("no pending reply request");
  const coordinates = { documentId: await documentId(h), sessionId: session.id, requestId: request.requestId };
  await h.post(("feedback" in answer
    ? { type: "savedReplyFeedback", ...coordinates, status: answer.feedback }
    : { type: "savedReplyImported", ...coordinates, reply: answer.imported }) as HostMessage);
}
