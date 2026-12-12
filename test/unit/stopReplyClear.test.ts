import assert from "node:assert/strict";
import http from "node:http";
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
const fourth = "44444444-4444-4444-8444-444444444444";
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
  }
  /** Open a Stop request but withhold the end of its body; `finish` completes it and resolves with the status. */
  async function openStop(token: string, claudeSessionId: string, text: string) {
    const body = Buffer.from(JSON.stringify({hook_event_name: "Stop", session_id: claudeSessionId, last_assistant_message: text}));
    const split = Math.floor(body.length / 2);
    const request = http.request({
      host: "127.0.0.1", port, path: "/stop", method: "POST",
      headers: {"content-type": "application/json", authorization: `Bearer ${token}`, "content-length": body.length}
    });
    const status = new Promise<number | undefined>((resolve, reject) => {
      request.on("response", response => { response.resume(); response.on("end", () => resolve(response.statusCode)); });
      request.on("error", reject);
    });
    await new Promise<void>(resolve => request.write(body.subarray(0, split), () => resolve()));
    // An unauthorised request is acknowledged immediately on its own connection, so once it returns the
    // receiver has already parsed the earlier, still-open request and authorised it against its binding.
    await fetch(`http://127.0.0.1:${port}/stop`, {method: "POST", headers: {"content-type": "application/json", authorization: `Bearer ${"0".repeat(64)}`}, body: "{}"});
    return {
      async finish(): Promise<number | undefined> { request.end(body.subarray(split)); return status; }
    };
  }
  return {
    manager, runtime, capture, spec, stop, openStop, tokens,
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

  it("ignores a continuation whose next identity is not the manager's current target", async () => {
    const h = await harness();
    try {
      const launched = await h.manager.launch(h.spec, {claudeSessionId: first});
      assert.ok(launched);
      const before = h.runtime.targetFor(launched.id);
      assert.ok(before);
      const token = h.tokens.get(launched.id)!;
      // The manager still reports `first`, so neither a new Claude id nor a forged generation is current.
      h.capture.continueLaunch(before, {...before, claudeSessionId: second});
      h.capture.continueLaunch(before, {...before, claudeSessionId: second, generation: "elsewhere"});
      assert.equal(h.capture.stateFor(before)?.status, "waiting", "Mismatched continuations changed nothing");
      await h.stop(token, first, "Still the original launch.");
      assert.equal(h.capture.stateFor(before)?.reply?.text, "Still the original launch.");
      await h.stop(token, second, "Never admitted.");
      assert.equal(h.capture.stateFor(before)?.reply?.text, "Still the original launch.", "The unconfirmed id was not adopted");
    } finally {
      await h.close();
    }
  });

  it("treats a continuation to the same Claude session id as a no-op that keeps the captured reply", async () => {
    const h = await harness();
    try {
      const launched = await h.manager.launch(h.spec, {claudeSessionId: first});
      assert.ok(launched);
      h.manager.replaceClaudeSessionId(launched.id, first, second);
      const current = h.runtime.targetFor(launched.id);
      assert.ok(current);
      const token = h.tokens.get(launched.id)!;
      await h.stop(token, second, "After clear.");
      assert.equal(h.capture.stateFor(current)?.reply?.text, "After clear.");
      // The manager really is at `second`, so only the same-id guard stands between this and a state reset.
      h.capture.continueLaunch(current, {...current});
      assert.equal(h.capture.stateFor(current)?.reply?.text, "After clear.", "A same-id continuation must not reset the binding");
    } finally {
      await h.close();
    }
  });

  it("does not bridge a relay between two real launches, in either direction", async () => {
    const h = await harness();
    try {
      const a = await h.manager.launch(h.spec, {claudeSessionId: first});
      const b = await h.manager.launch(h.spec, {claudeSessionId: fourth});
      assert.ok(a && b && a.id !== b.id);
      const tokenA = h.tokens.get(a.id)!;
      const tokenB = h.tokens.get(b.id)!;
      assert.notEqual(tokenA, tokenB);
      h.manager.replaceClaudeSessionId(b.id, fourth, second);
      const targetA = h.runtime.targetFor(a.id);
      const targetB = h.runtime.targetFor(b.id);
      assert.ok(targetA && targetB);
      assert.equal(targetA.claudeSessionId, first);
      assert.equal(targetB.claudeSessionId, second);

      // Both targets are current, so only the same-session guard stops either launch taking the other's identity.
      h.capture.continueLaunch(targetA, targetB);
      h.capture.continueLaunch(targetB, targetA);

      await h.stop(tokenA, first, "Launch A reply.");
      await h.stop(tokenB, second, "Launch B reply.");
      assert.equal(h.capture.stateFor(targetA)?.reply?.text, "Launch A reply.", "Launch A kept its own binding");
      assert.equal(h.capture.stateFor(targetB)?.reply?.text, "Launch B reply.", "Launch B kept its own binding");
      // A token still reaches only its own launch.
      await h.stop(tokenA, second, "A's token with B's id.");
      await h.stop(tokenB, first, "B's token with A's id.");
      assert.equal(h.capture.stateFor(targetA)?.reply?.text, "Launch A reply.");
      assert.equal(h.capture.stateFor(targetB)?.reply?.text, "Launch B reply.");
    } finally {
      await h.close();
    }
  });

  it("does not carry a relay to a non-canonical Claude session id once the manager has moved", async () => {
    const h = await harness();
    try {
      const launched = await h.manager.launch(h.spec, {claudeSessionId: first});
      assert.ok(launched);
      const before = h.runtime.targetFor(launched.id);
      assert.ok(before);
      const token = h.tokens.get(launched.id)!;
      h.manager.replaceClaudeSessionId(launched.id, first, "not-a-uuid");
      assert.equal(h.runtime.targetFor(launched.id), undefined, "A non-canonical id has no composer target");
      h.capture.continueLaunch(before, {...before, claudeSessionId: "not-a-uuid"});
      await h.stop(token, "not-a-uuid", "Never admitted.");
      await h.stop(token, first, "Never admitted either.");
      assert.equal(h.capture.stateFor(before), undefined, "The launch is unbound rather than bridged");
    } finally {
      await h.close();
    }
  });

  it("drops a Stop that was in flight under the old identity when /clear replaces the session id", async () => {
    const h = await harness();
    try {
      const launched = await h.manager.launch(h.spec, {claudeSessionId: first});
      assert.ok(launched);
      const token = h.tokens.get(launched.id)!;
      const inFlight = await h.openStop(token, first, "Reply from the cleared conversation.");

      h.manager.replaceClaudeSessionId(launched.id, first, second);
      const after = h.runtime.targetFor(launched.id);
      assert.ok(after);
      assert.equal(h.capture.stateFor(after)?.status, "waiting");
      const changes: string[] = [];
      const watch = h.capture.onDidChange(sessionId => changes.push(sessionId));

      assert.equal(await inFlight.finish(), 204, "The hook is still acknowledged");
      assert.equal(h.capture.stateFor(after)?.status, "waiting", "The old conversation's reply was not captured");
      assert.equal(h.capture.stateFor(after)?.reply, undefined);
      assert.deepEqual(changes, [], "The stale request did not touch any binding");
      watch.dispose();

      await h.stop(token, second, "After clear.");
      assert.equal(h.capture.stateFor(after)?.reply?.text, "After clear.", "A Stop carrying the new id is captured");
    } finally {
      await h.close();
    }
  });
});
