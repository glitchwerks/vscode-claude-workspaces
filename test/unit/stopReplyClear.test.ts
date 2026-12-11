import assert from "node:assert/strict";
import path from "node:path";
import type * as vscode from "vscode";
import { ComposerRuntime } from "../../src/composer/composerRuntime";
import { ComposerStore } from "../../src/composer/composerStore";
import type { ManagedClaudeComposerAdapter } from "../../src/composer/claudeComposerAdapter";
import type { LaunchSpec } from "../../src/launch/launchPlanner";
import { createStopReplyPreparation } from "../../src/companion/stopReplyPreparation";
import { StopReplyCapture } from "../../src/companion/stopReplyCapture";
import { OutputLogger } from "../../src/logging/outputLogger";
import { SessionManager } from "../../src/sessions/sessionManager";
import { FakeManagedPtyFactory } from "../support/fakeManagedPty";
import { ComposerMemento, composerFirstUuid as first, composerSecondUuid as second } from "../support/composerHarness";

const settings = "C:/private/.hooks-settings.json";
const third = "33333333-3333-4333-8333-333333333333";
const tokenKey = "CLAUDE_WORKSPACES_STOP_REPLY_TOKEN";

/** The launch-time composition of extension.ts: manager -> composer targets -> Stop preparation -> loopback receiver. */
async function harness() {
  const factory = new FakeManagedPtyFactory();
  const root = path.resolve(".tmp/stop-reply-root");
  const spec: LaunchSpec = {
    executable: "fixture-claude", args: ["--settings", settings], env: {}, cwd: root,
    root: {id: "root", label: "Fixture", uri: {fsPath: root, scheme: "file"} as vscode.Uri},
    importedRoots: [], skippedImportIds: []
  };
  const adapter: ManagedClaudeComposerAdapter = {
    prepareLaunch: async launch => launch, isAvailable: () => false, listCommands: async () => [],
    readDraft: async () => undefined, clearDraft: async () => false,
    submit: async request => ({status: "accepted", submissionId: request.submissionId, revision: request.draft.revision}),
    disposeSession: async () => undefined, close: async () => undefined
  };
  const tokens = new Map<string, string>();
  let ids = 0;
  const holder: {runtime?: ComposerRuntime; capture?: StopReplyCapture; prepare?: ReturnType<typeof createStopReplyPreparation>} = {};
  const manager: SessionManager = new SessionManager({
    ptyFactory: factory, createId: () => `pty-${++ids}`, now: () => 0,
    logger: new OutputLogger({name: "Fixture", append: () => {}, appendLine: () => {}, replace: () => {}, clear: () => {}, show: () => {}, hide: () => {}, dispose: () => {}}),
    notifications: {notify: () => {}},
    prepareLaunch: async (launch, session) => {
      const composed = await holder.runtime!.prepareLaunch(launch, session);
      const prepared = await holder.prepare!(composed, settings, holder.runtime!.targetFor(session.id));
      const token = prepared.env[tokenKey];
      if (token !== undefined) tokens.set(session.id, token);
      return prepared;
    }
  });
  const capture = new StopReplyCapture(id => holder.runtime?.targetFor(id));
  holder.capture = capture;
  holder.prepare = createStopReplyPreparation({observedVersion: () => "2.1.337", capture});
  const store = new ComposerStore(new ComposerMemento());
  const runtime = new ComposerRuntime({
    store, adapter, sessions: manager, documentId: () => undefined, emit: () => {},
    getCapabilities: async () => ({sessionPersistence: true, settingsFile: true, completionReporter: "available", version: "2.1.337"}),
    expectsReporter: () => true, setFocusContext: async () => {}, configureShortcuts: async () => {},
    validateRestore: async () => true, launchRestore: async () => undefined, ownsResumable: () => false,
    operationPending: () => false, forgetResumable: async () => {}, files: {findFiles: async () => [], pick: async () => undefined},
    onSessionContinued: (previous, next) => capture.continueLaunch(previous, next)
  });
  holder.runtime = runtime;
  // extension.ts also retires bindings on every session change.
  const retire = manager.onDidChangeSessions(() => capture.refresh());
  const port = await capture.start();
  assert.ok(port, "The loopback receiver started");
  async function stop(token: string, claudeSessionId: string, text: string): Promise<void> {
    const response = await fetch(`http://127.0.0.1:${port}/stop`, {
      method: "POST", headers: {"content-type": "application/json", authorization: `Bearer ${token}`},
      body: JSON.stringify({hook_event_name: "Stop", session_id: claudeSessionId, last_assistant_message: text})
    });
    assert.equal(response.status, 204);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  return {
    manager, runtime, capture, spec, stop, tokens,
    async close() { retire.dispose(); capture.dispose(); await runtime.close(); manager.dispose(); store.dispose(); }
  };
}

describe("Stop reply capture across a managed launch", () => {
  it("keeps the launch's capture after a matched /clear replaces its Claude session id", async () => {
    const h = await harness();
    try {
      const launched = await h.manager.launch(h.spec, {claudeSessionId: first});
      assert.ok(launched);
      const before = h.runtime.targetFor(launched.id);
      const token = h.tokens.get(launched.id);
      assert.ok(before && token, "The launch was prepared with a private Stop relay");
      assert.equal(h.capture.stateFor(before)?.status, "waiting", "A fresh launch is bound");
      await h.stop(token, first, "Before clear.");
      assert.equal(h.capture.stateFor(before)?.reply?.text, "Before clear.");

      // recordSessionClear performs exactly this manager call after the matched SessionStart(clear) signal.
      h.manager.replaceClaudeSessionId(launched.id, first, second);
      const after = h.runtime.targetFor(launched.id);
      assert.ok(after);
      assert.equal(after.claudeSessionId, second);
      const state = h.capture.stateFor(after);
      assert.ok(state, "A missing state is what the panel reports as 'Automatic capture is unavailable for this launch.'");
      assert.equal(state.status, "waiting");
      assert.equal(state.reply, undefined, "The cleared conversation's reply is not carried over");
      assert.equal(h.capture.stateFor(before), undefined, "The previous identity is retired");

      await h.stop(token, first, "Late reply from the cleared conversation.");
      assert.equal(h.capture.stateFor(after)?.status, "waiting", "The old Claude session id stays rejected");
      await h.stop(token, second, "After clear.");
      assert.equal(h.capture.stateFor(after)?.reply?.text, "After clear.");

      h.manager.replaceClaudeSessionId(launched.id, second, third);
      const later = h.runtime.targetFor(launched.id);
      assert.ok(later);
      await h.stop(token, third, "After a second clear.");
      assert.equal(h.capture.stateFor(later)?.reply?.text, "After a second clear.");
    } finally {
      await h.close();
    }
  });

  it("does not carry a relay to a different launch or to an unqualified identity", async () => {
    const h = await harness();
    try {
      const launched = await h.manager.launch(h.spec, {claudeSessionId: first});
      assert.ok(launched);
      const before = h.runtime.targetFor(launched.id);
      assert.ok(before);
      const token = h.tokens.get(launched.id)!;
      const next = {...before, claudeSessionId: second, generation: "elsewhere"};
      h.capture.continueLaunch(before, next);
      h.capture.continueLaunch(before, {...before, sessionId: "pty-other", claudeSessionId: second});
      h.capture.continueLaunch(before, {...before, claudeSessionId: "not-a-uuid"});
      assert.equal(h.capture.stateFor(before)?.status, "waiting", "Mismatched continuations changed nothing");
      await h.stop(token, first, "Still the original launch.");
      assert.equal(h.capture.stateFor(before)?.reply?.text, "Still the original launch.");
    } finally {
      await h.close();
    }
  });
});
