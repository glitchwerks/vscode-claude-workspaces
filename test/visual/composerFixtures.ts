import type { ComposerCommand, ComposerTarget, DraftState } from "../../src/composer/composerTypes";
import type { HostMessage } from "../../src/panel/protocol";
import type { ManagedSessionSnapshot } from "../../src/sessions/sessionTypes";
import { fixtureUuid, liveSession } from "./fixtures";
import type { WebviewHarness } from "./webviewPage";

/** Synthetic composer host traffic for the visual harness. */

export function composerSession(index = 0): ManagedSessionSnapshot {
  return liveSession(index, { claudeSessionId: fixtureUuid(900 + index) });
}

export function composerTarget(session: ManagedSessionSnapshot): ComposerTarget {
  return { sessionId: session.id, claudeSessionId: session.claudeSessionId!, generation: fixtureUuid(950 + session.ordinalWithinRoot) };
}

export function draft(text: string, revision = 1): DraftState {
  return { revision, text, selection: { anchor: text.length, head: text.length } };
}

export function composerHydrate(
  session: ManagedSessionSnapshot,
  text = "",
  options: { splitRatio?: number; canSubmit?: boolean; favorites?: readonly string[] } = {}
): HostMessage {
  return {
    type: "composerHydrate",
    capability: { status: "available", target: composerTarget(session) },
    session: {
      claudeSessionId: session.claudeSessionId!,
      rootId: session.rootId,
      rootPath: session.launchedRootPath,
      displayName: session.displayName,
      draft: draft(text),
      recent: ["An earlier synthetic prompt"]
    },
    visible: true,
    layout: { splitRatio: options.splitRatio ?? 0.5 },
    favorites: [...(options.favorites ?? [])],
    canSubmit: options.canSubmit ?? true
  } as HostMessage;
}

/** A catalog with ordinary, long and plugin-namespaced entries. */
export const CATALOG: readonly ComposerCommand[] = [
  { invocation: "/review", description: "Review the current change for correctness bugs.", source: "built-in" },
  { invocation: "/release-notes", description: "Draft release notes from the changelog.", source: "project" },
  {
    invocation: "/an-exceptionally-long-skill-name-that-will-not-fit-in-a-narrow-panel-without-ellipsis",
    description: "A deliberately long description that keeps going well past the width of any of the documented " +
      "panel sizes so that wrapping, ellipsis and the scrollable detail tooltip all have something to do.",
    source: "user"
  },
  { invocation: "/acme:deploy-preview", description: "Plugin command with a namespace.", source: "plugin", plugin: "acme" }
];

/** Opens the Prompt editor for `session` and answers its catalog request. */
export async function openComposer(
  h: WebviewHarness,
  session: ManagedSessionSnapshot,
  text = "",
  options: Parameters<typeof composerHydrate>[2] = {}
): Promise<void> {
  await h.page.click("[data-bottom-pane=prompt]");
  await h.post(composerHydrate(session, text, options));
  await h.page.waitForSelector(".composer-pane .cm-content");
  await answerCatalog(h, session);
}

export async function answerCatalog(h: WebviewHarness, session: ManagedSessionSnapshot): Promise<void> {
  const request = [...await h.sent()].reverse().find((m) => m.type === "composerRequestCatalog");
  if (request && "requestId" in request) {
    await h.post({
      type: "composerCatalog", target: composerTarget(session), requestId: request.requestId,
      commands: [...CATALOG], status: "ready"
    } as HostMessage);
  }
}

export async function documentId(h: WebviewHarness): Promise<string> {
  const ready = (await h.sent()).find((m) => m.type === "ready");
  if (!ready || !("documentId" in ready) || typeof ready.documentId !== "string") {
    throw new Error("webview did not announce a documentId");
  }
  return ready.documentId;
}
