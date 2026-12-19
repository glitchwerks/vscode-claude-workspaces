import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import type * as vscode from "vscode";
import { ComposerRuntime, type ComposerRuntimeOptions } from "../../src/composer/composerRuntime";
import { ComposerCatalog } from "../../src/composer/composerCatalog";
import { ComposerStore } from "../../src/composer/composerStore";
import type { ComposerTarget } from "../../src/composer/composerTypes";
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

/**
 * Composition of extension.ts after the fix for #298: the capture is refreshed only through the runtime's
 * `onSessionsSynchronized` hook, so retirement always follows every continuation.
 */
async function harness(extra: Partial<ComposerRuntimeOptions> = {}) {
  const factory = new FakeManagedPtyFactory();
  const root = path.resolve(".tmp/stop-reply-order-root");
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
  const holder: {runtime?: ComposerRuntime; prepare?: ReturnType<typeof createStopReplyPreparation>} = {};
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
  holder.prepare = createStopReplyPreparation({observedVersion: () => "2.1.337", capture});
  const store = new ComposerStore(new ComposerMemento());
  const runtime = new ComposerRuntime({
    store, adapter, sessions: manager, documentId: () => undefined, emit: () => {},
    getCapabilities: async () => ({sessionPersistence: true, settingsFile: true, completionReporter: "available", version: "2.1.337"}),
    expectsReporter: () => true, setFocusContext: async () => {}, configureShortcuts: async () => {},
    validateRestore: async () => true, launchRestore: async () => undefined, ownsResumable: () => false,
    operationPending: () => false, forgetResumable: async () => {}, files: {findFiles: async () => [], pick: async () => undefined},
    onSessionContinued: (previous, next) => capture.continueLaunch(previous, next),
    onSessionsSynchronized: () => capture.refresh(),
    ...extra
  });
  holder.runtime = runtime;
  const port = await capture.start();
  assert.ok(port, "The loopback receiver started");
  async function stop(token: string, claudeSessionId: string, text: string): Promise<void> {
    const response = await fetch(`http://127.0.0.1:${port}/stop`, {
      method: "POST", headers: {"content-type": "application/json", authorization: `Bearer ${token}`},
      body: JSON.stringify({hook_event_name: "Stop", session_id: claudeSessionId, last_assistant_message: text})
    });
    assert.equal(response.status, 204);
  }
  return {
    manager, runtime, capture, spec, stop, tokens,
    async close() { capture.dispose(); await runtime.close(); manager.dispose(); store.dispose(); }
  };
}

describe("Stop reply continuation does not depend on listener subscription order (#298)", () => {
  it("keeps the launch's capture across a matched /clear when refresh runs only after synchronisation", async () => {
    const h = await harness();
    try {
      const launched = await h.manager.launch(h.spec, {claudeSessionId: first});
      assert.ok(launched);
      const before = h.runtime.targetFor(launched.id);
      const token = h.tokens.get(launched.id);
      assert.ok(before && token);

      h.manager.replaceClaudeSessionId(launched.id, first, second);
      const after = h.runtime.targetFor(launched.id);
      assert.ok(after);
      assert.ok(h.capture.stateFor(after), "The successor identity stays bound; a missing state reads 'Automatic capture is unavailable for this launch.'");
      assert.equal(h.capture.stateFor(before), undefined, "The previous identity is retired after the continuation");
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

  it("runs onSessionsSynchronized after onSessionContinued on a /clear", async () => {
    const calls: string[] = [];
    const h = await harness({
      onSessionContinued: () => { calls.push("continued"); },
      onSessionsSynchronized: () => { calls.push("synchronized"); }
    });
    try {
      const launched = await h.manager.launch(h.spec, {claudeSessionId: first});
      assert.ok(launched);
      calls.length = 0;
      h.manager.replaceClaudeSessionId(launched.id, first, second);
      assert.deepEqual(calls, ["continued", "synchronized"]);
    } finally {
      await h.close();
    }
  });

  it("runs onSessionsSynchronized on a plain session change", async () => {
    let synchronized = 0;
    const h = await harness({onSessionsSynchronized: () => { synchronized += 1; }});
    try {
      const launched = await h.manager.launch(h.spec, {claudeSessionId: first});
      assert.ok(launched);
      const baseline = synchronized;
      h.manager.rename(launched.id, "Renamed");
      assert.ok(synchronized > baseline, "A change that is not a continuation still reports synchronisation");
    } finally {
      await h.close();
    }
  });

  it("reports a throwing onSessionsSynchronized without breaking later changes", async () => {
    let attempts = 0;
    const h = await harness({onSessionsSynchronized: () => { attempts += 1; throw new Error("refresh failed"); }});
    try {
      const launched = await h.manager.launch(h.spec, {claudeSessionId: first});
      assert.ok(launched);
      h.manager.rename(launched.id, "One");
      h.manager.rename(launched.id, "Two");
      assert.ok(attempts >= 2, "The hook was invoked for each change despite throwing");
    } finally {
      await h.close();
    }
  });

  it("still retires the binding when the session is closed", async () => {
    const h = await harness();
    try {
      const launched = await h.manager.launch(h.spec, {claudeSessionId: first});
      assert.ok(launched);
      const target = h.runtime.targetFor(launched.id);
      const token = h.tokens.get(launched.id);
      assert.ok(target && token);
      assert.ok(h.capture.stateFor(target), "A fresh launch is bound");

      await h.manager.close(launched.id);
      assert.equal(h.capture.stateFor(target), undefined, "A closed launch is retired through the synchronisation hook");
    } finally {
      await h.close();
    }
  });

  it("does not hand a closed launch's binding to a relaunch", async () => {
    const h = await harness();
    try {
      const launched = await h.manager.launch(h.spec, {claudeSessionId: first});
      assert.ok(launched);
      const target = h.runtime.targetFor(launched.id);
      assert.ok(target);
      await h.manager.close(launched.id);
      const relaunched = await h.manager.launch(h.spec, {claudeSessionId: first});
      assert.ok(relaunched);
      assert.equal(h.capture.stateFor(target), undefined, "The previous launch's identity is not adopted by the relaunch");
    } finally {
      await h.close();
    }
  });

  it("continues a launch even when the catalog invalidate throws", async () => {
    const proto = ComposerCatalog.prototype as unknown as {invalidate: (target: ComposerTarget) => void};
    const original = proto.invalidate;
    let thrown = 0;
    proto.invalidate = function () { thrown += 1; throw new Error("invalidate failed"); };
    const continued: Array<[ComposerTarget, ComposerTarget]> = [];
    const h = await harness({onSessionContinued: (previous, next) => { continued.push([previous, next]); }});
    try {
      const launched = await h.manager.launch(h.spec, {claudeSessionId: first});
      assert.ok(launched);
      const before = h.runtime.targetFor(launched.id);
      assert.ok(before);
      h.manager.replaceClaudeSessionId(launched.id, first, second);
      const after = h.runtime.targetFor(launched.id);
      assert.ok(after);
      assert.ok(thrown > 0, "Fixture check: the stubbed catalog invalidate was reached");
      assert.equal(continued.length, 1, "onSessionContinued still ran for the retired target");
      assert.deepEqual(continued[0], [before, after]);
    } finally {
      proto.invalidate = original;
      await h.close();
    }
  });
});

describe("extension.ts wiring for Stop reply refresh (#298)", () => {
  const source = readFileSync(path.resolve("src/extension.ts"), "utf8");

  it("refreshes the capture through the runtime's onSessionsSynchronized option", () => {
    assert.match(source, /onSessionsSynchronized\s*:\s*\(\s*\)\s*=>\s*\{?\s*stopReplyCapture\.refresh\(\s*\)/);
  });

  it("does not refresh the capture from a separate onDidChangeSessions subscription", () => {
    assert.doesNotMatch(source, /onDidChangeSessions\s*\(\s*\(\s*[^)]*\)\s*=>\s*\{?\s*stopReplyCapture\.refresh/);
    assert.doesNotMatch(source, /onDidChangeSessions\s*\([^)]*stopReplyCapture\.refresh/);
  });
});
