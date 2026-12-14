import assert from "node:assert/strict";
import { renameSync } from "node:fs";
import { access, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ResumableSessionStore } from "../../src/sessions/resumableSessionStore";

import * as vscode from "vscode";
import type { Uri, WorkspaceFolder } from "vscode";

import type { AttentionNotificationRequest } from "../../src/attention/attentionNotificationCoordinator";
import type { AttentionNotificationSink } from "../../src/attention/snoreToastNotificationSink";
import type {
  ExtensionActivationDependencies,
  ExtensionLifecycleApi
} from "../../src/extension";
import { activateWithDependencies as activateExtension, deactivate } from "../../src/extension";
import type { RootAvailability } from "../../src/launch/launchPlanner";
import { OutputLogger } from "../../src/logging/outputLogger";
import type { HostMessage } from "../../src/panel/protocol";
import type { ManagedSessionSnapshot } from "../../src/sessions/sessionTypes";
import { FakeManagedPtyFactory } from "../support/fakeManagedPty";
import type { FakeManagedPty } from "../support/fakeManagedPty";
import { MemoryMemento } from "../support/memoryMemento";

/** Keeps unrelated lifecycle fixtures independent of the machine's installed Claude CLI. */
function activateWithDependencies(context: vscode.ExtensionContext, dependencies: ExtensionActivationDependencies) {
  const defaults = {
    claudeCapabilities: {
      get: async () => ({ sessionPersistence: false, settingsFile: false })
    }
  };
  return activateExtension(context, { ...defaults, ...dependencies });
}

const commandIds = {
  newSession: "claudeWorkspaces.newSession",
  newInFolder: "claudeWorkspaces.newInFolder",
  closeSession: "claudeWorkspaces.closeSession",
  restartFresh: "claudeWorkspaces.restartFresh",
  previousSession: "claudeWorkspaces.previousSession",
  nextSession: "claudeWorkspaces.nextSession",
  configureWorkspace: "claudeWorkspaces.configureWorkspace"
} as const;

class CommandRegistry {
  readonly handlers = new Map<string, () => unknown | PromiseLike<unknown>>();
  readonly executed: Array<{ commandId: string; args: readonly unknown[] }> = [];

  async executeCommand(commandId: string, ...args: unknown[]): Promise<void> {
    this.executed.push({ commandId, args });
  }

  registerCommand(
    commandId: string,
    handler: () => unknown | PromiseLike<unknown>
  ): vscode.Disposable {
    this.handlers.set(commandId, handler);
    return { dispose: () => undefined };
  }

  async run(commandId: string): Promise<void> {
    await this.handlers.get(commandId)?.();
  }
}

class SelectableAttentionNotificationSink implements AttentionNotificationSink {
  readonly notifications: AttentionNotificationRequest[] = [];
  private selectionListener: ((sessionId: string) => unknown) | undefined;

  notify(notification: AttentionNotificationRequest): void {
    this.notifications.push(notification);
  }

  onDidSelect(listener: (sessionId: string) => unknown): vscode.Disposable {
    this.selectionListener = listener;
    return { dispose: () => { this.selectionListener = undefined; } };
  }

  select(sessionId: string): void {
    this.selectionListener?.(sessionId);
  }
}

type TerminationSignal = Parameters<ExtensionLifecycleApi["reemit"]>[0];

class LifecycleSignals implements ExtensionLifecycleApi {
  readonly reemitted: TerminationSignal[] = [];
  private legacyListener: (() => void) | undefined;
  private terminationListener: ((signal: TerminationSignal) => void) | undefined;
  private timeoutCallback: (() => void) | undefined;
  private readonly reemitWaiters = new Set<() => void>();

  onWillShutdown(listener: () => void): vscode.Disposable {
    this.legacyListener = listener;
    return { dispose: () => (this.legacyListener = undefined) };
  }

  onTerminationSignal(listener: (signal: TerminationSignal) => void): vscode.Disposable {
    this.terminationListener = listener;
    return { dispose: () => (this.terminationListener = undefined) };
  }

  schedule(callback: () => void): vscode.Disposable {
    this.timeoutCallback = callback;
    return { dispose: () => (this.timeoutCallback = undefined) };
  }

  reemit(signal: TerminationSignal): void {
    this.reemitted.push(signal);
    this.reemitWaiters.forEach((resolve) => resolve());
    this.reemitWaiters.clear();
  }

  fire(signal: TerminationSignal = "SIGTERM"): void {
    this.terminationListener?.(signal);
    this.legacyListener?.();
  }

  expireTimeout(): void {
    this.timeoutCallback?.();
  }

  waitForReemit(): Promise<void> {
    if (this.reemitted.length > 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => this.reemitWaiters.add(resolve));
  }
}

function uri(value: string): Uri {
  return {
    fsPath: value.replace("file:///", "C:/"),
    scheme: "file",
    toString: () => value
  } as Uri;
}

function folder(name: string, path: string, index: number): WorkspaceFolder {
  return { index, name, uri: uri(path) };
}

function logger(): OutputLogger {
  return new OutputLogger({
    name: "lifecycle-test",
    append: () => undefined,
    appendLine: () => undefined,
    replace: () => undefined,
    clear: () => undefined,
    show: () => undefined,
    hide: () => undefined,
    dispose: () => undefined
  });
}

async function waitForFileRemoval(filePath: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    try {
      await access(filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return;
      }
      throw error;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for signal cleanup: ${filePath}`);
}

/** Creates activation dependencies for persisted-session lifecycle scenarios. */
function resumeLifecycleHarness() {
  const state = new MemoryMemento();
  const commands = new CommandRegistry();
  const ptys = new FakeManagedPtyFactory();
  const roots = [folder("alpha", "file:///projects/alpha", 0)];
  const claudeSessionId = "11111111-1111-4111-8111-111111111111";
  const recoveryPrompts: string[] = [];
  const contexts: vscode.ExtensionContext[] = [];
  const createContext = (): vscode.ExtensionContext => {
    const context = {
      extensionUri: vscode.Uri.file("C:/extensions/claude-workspaces"),
      subscriptions: [], workspaceState: state
    } as unknown as vscode.ExtensionContext;
    contexts.push(context);
    return context;
  };
  const dependencies = {
    commands,
    workspace: {
      workspaceFile: uri("file:///projects/group.code-workspace"), workspaceFolders: roots,
      onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined })
    },
    views: { registerWebviewViewProvider: () => ({ dispose: () => undefined }) },
    setup: {
      ensureConfigured: async () => ({
        schemaVersion: 1, configuredRoots: [roots[0]!.uri.toString(true)],
        importsByRoot: { [roots[0]!.uri.toString(true)]: [] }
      }),
      configure: async () => undefined
    },
    logger: logger(), ptyFactory: ptys, lifecycle: new LifecycleSignals(),
    availability: { timeoutMs: 100, maxConcurrency: 1, maxOutstandingProbes: 1, totalTimeoutMs: 1000,
      isAvailable: async () => true },
    createClaudeSessionId: () => claudeSessionId,
    notifications: {
      showWarningMessage: async () => undefined,
      showErrorMessage: async (message: string) => { recoveryPrompts.push(message); return undefined; }
    },
    claudeCapabilities: {
      get: async () => ({ sessionPersistence: true, settingsFile: false })
    },
    now: () => Date.parse("2026-09-06T10:00:00.000Z")
  };
  return { claudeSessionId, commands, contexts, createContext, dependencies, ptys, recoveryPrompts };
}

describe("managed lifecycle", () => {
  for (const completionReporter of ["disabled", "available"] as const) {
    it(`warns about runtime readiness only when reporter admission is ${completionReporter}`, async () => {
      const storagePath = await mkdtemp(path.join(tmpdir(), "claude reporter readiness "));
      const channelPath = path.join(storagePath, "channel");
      await mkdir(channelPath);
      const h = resumeLifecycleHarness();
      const context = h.createContext();
      Object.assign(context, { globalStorageUri: vscode.Uri.file(storagePath) });
      const warnings: string[] = [];
      try {
        const runtime = await activateWithDependencies(context, {
          ...h.dependencies,
          views: { registerWebviewViewProvider: () => ({ dispose: () => undefined }) },
          claudeCapabilities: { get: async () => ({ sessionPersistence: true, settingsFile: true, completionReporter }) },
          notifications: {
            showWarningMessage: async (message) => { warnings.push(message); return undefined; },
            showErrorMessage: async () => undefined
          },
          attentionHost: { platform: "win32", remoteName: undefined, processId: 404 },
          attentionNotifications: { notify: () => undefined },
          attentionChannelFactory: async () => ({ status: "ready", channel: {
            id: "readiness-channel", path: channelPath, close: async () => undefined, dispose: () => undefined
          } })
        });
        for (const [launch, kind] of ["new", "restart", "resume"].entries()) {
          if (kind === "restart") {
            await h.commands.run(commandIds.restartFresh);
            h.ptys.ptys[0]!.emitExit({ exitCode: 0 });
          } else if (kind === "resume") {
            await h.commands.run(commandIds.closeSession);
            h.ptys.ptys[1]!.emitExit({ exitCode: 0 });
            await runtime.launchController.resumeSession(h.claudeSessionId);
          } else {
            await h.commands.run(commandIds.newSession);
          }
          const spec = h.ptys.spawnedSpecs[launch]!;
          assert.equal(spec.args.includes("--plugin-dir"), completionReporter === "available");
          for (let prompt = 0; prompt < 2; prompt++) {
            const signalPath = path.join(channelPath, `prompt-${launch}-${prompt}.signal.json`);
            await writeFile(signalPath, JSON.stringify({
              schemaVersion: 1, managedSessionId: spec.env.CLAUDE_WORKSPACES_SESSION_ID,
              claudeSessionId: h.claudeSessionId, hookEventName: "UserPromptSubmit",
              completionReporterReady: false, notificationType: null,
              createdAt: new Date().toISOString()
            }));
            await waitForFileRemoval(signalPath);
          }
          assert.equal(warnings.length, completionReporter === "available" ? launch + 1 : 1);
        }
        assert.equal(warnings.filter((message) => message.includes("reporter did not load")).length,
          completionReporter === "available" ? 3 : 0);
      } finally {
        await deactivate();
        context.subscriptions.forEach((subscription) => subscription.dispose());
        await rm(storagePath, { recursive: true, force: true });
      }
    });
  }

  it("routes a selected native notification to the correct live session", async () => {
    const storagePath = await mkdtemp(path.join(tmpdir(), "claude workspaces click routing "));
    const channelPath = path.join(storagePath, "host-channel");
    await mkdir(channelPath);
    const commands = new CommandRegistry();
    const ptys = new FakeManagedPtyFactory();
    const notifications = new SelectableAttentionNotificationSink();
    const roots = [folder("alpha", "file:///projects/alpha", 0)];
    const context = {
      extensionUri: vscode.Uri.file(path.join(storagePath, "extension")),
      globalStorageUri: vscode.Uri.file(storagePath),
      subscriptions: [],
      workspaceState: new MemoryMemento()
    } as unknown as vscode.ExtensionContext;

    try {
      await activateWithDependencies(context, {
        commands,
        workspace: {
          workspaceFile: uri("file:///projects/group.code-workspace"),
          workspaceFolders: roots,
          onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined })
        },
        views: { registerWebviewViewProvider: () => ({ dispose: () => undefined }) },
        setup: {
          ensureConfigured: async () => ({
            schemaVersion: 1,
            configuredRoots: [roots[0]!.uri.toString(true)],
            importsByRoot: { [roots[0]!.uri.toString(true)]: [] }
          }),
          configure: async () => undefined
        },
        logger: logger(),
        ptyFactory: ptys,
        lifecycle: new LifecycleSignals(),
        availability: {
          timeoutMs: 100,
          maxConcurrency: 1,
          maxOutstandingProbes: 1,
          totalTimeoutMs: 1000,
          isAvailable: async () => true
        },
        attentionHost: { platform: "win32", remoteName: undefined, processId: 404 },
        attentionNotifications: notifications,
        attentionChannelFactory: async () => ({
          status: "ready",
          channel: {
            id: "host-channel-id",
            path: channelPath,
            close: async () => undefined,
            dispose: () => undefined
          }
        })
      });
      await commands.run(commandIds.newSession);
      await commands.run(commandIds.newSession);
      const firstSessionId = ptys.spawnedSpecs[0]?.env.CLAUDE_WORKSPACES_SESSION_ID;
      assert.ok(firstSessionId);

      notifications.select(firstSessionId);
      await new Promise<void>((resolve) => setImmediate(resolve));
      await commands.run(commandIds.closeSession);

      assert.ok(commands.executed.some(({ commandId }) =>
        commandId === "claudeWorkspaces.sessions.focus"
      ));
      assert.equal(ptys.ptys[0]?.terminated, true);
      assert.equal(ptys.ptys[1]?.terminated, false);
    } finally {
      await deactivate();
      context.subscriptions.forEach((subscription) => subscription.dispose());
      await rm(storagePath, { recursive: true, force: true });
    }
  });

  it("routes attention hooks and restores the latest conversation after repeated clears", async () => {
    // Inline JSON or an unquoted path contract breaks Windows command-wrapper launches.
    const storagePath = await mkdtemp(path.join(tmpdir(), "claude workspaces hook settings "));
    const extensionPath = path.join(storagePath, "extension with spaces");
    const commands = new CommandRegistry();
    const ptys = new FakeManagedPtyFactory();
    const attentionNotifications: AttentionNotificationRequest[] = [];
    let waitingSessionNotifications = false;
    const roots = [folder("alpha", "file:///projects/alpha", 0)];
    const channelPath = path.join(storagePath, "host-channel");
    await mkdir(channelPath);
    const originalId = "11111111-1111-4111-8111-111111111111";
    const firstClearId = "22222222-2222-4222-8222-222222222222";
    const latestId = "33333333-3333-4333-8333-333333333333";
    const closeClearId = "44444444-4444-4444-8444-444444444444";
    const context = {
      extensionUri: vscode.Uri.file(extensionPath),
      globalStorageUri: vscode.Uri.file(storagePath),
      subscriptions: [],
      workspaceState: new MemoryMemento()
    } as unknown as vscode.ExtensionContext;

    try {
      const api = await activateWithDependencies(context, {
        commands,
        workspace: {
          workspaceFile: uri("file:///projects/group.code-workspace"),
          workspaceFolders: roots,
          getConfiguration: () => ({
            get: <T>(key: string) => (
              key === "waitingSessionNotifications" ? waitingSessionNotifications : undefined
            ) as T
          }),
          onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined })
        },
        views: { registerWebviewViewProvider: () => ({ dispose: () => undefined }) },
        setup: {
          ensureConfigured: async () => ({
            schemaVersion: 1,
            configuredRoots: [roots[0]!.uri.toString(true)],
            importsByRoot: { [roots[0]!.uri.toString(true)]: [] }
          }),
          configure: async () => undefined
        },
        logger: logger(),
        ptyFactory: ptys,
        lifecycle: new LifecycleSignals(),
        availability: {
          timeoutMs: 100,
          maxConcurrency: 1,
          maxOutstandingProbes: 1,
          totalTimeoutMs: 1000,
          isAvailable: async () => true
        },
        claudeCapabilities: {
          get: async () => ({ sessionPersistence: true, settingsFile: true })
        },
        createClaudeSessionId: () => originalId,
        attentionHost: { platform: "win32", remoteName: undefined, processId: 404 },
        isWindowFocused: () => false,
        attentionNotifications: {
          notify: (notification) => attentionNotifications.push(notification)
        },
        attentionChannelFactory: async () => ({
          status: "ready",
          channel: {
            id: "host-channel-id",
            path: channelPath,
            close: async () => undefined,
            dispose: () => undefined
          }
        })
      });
      await commands.run(commandIds.newSession);

      const settingsPath = ptys.spawnedSpecs[0]?.args[1];
      assert.equal(ptys.spawnedSpecs[0]?.args[0], "--settings");
      assert.equal(typeof settingsPath, "string");
      assert.ok(settingsPath?.startsWith(storagePath));
      assert.doesNotMatch(settingsPath ?? "", /["\r\n]/u);
      const settings = JSON.parse(await readFile(settingsPath!, "utf8")) as {
        readonly hooks?: Record<string, ReadonlyArray<{
          readonly matcher?: string;
          readonly hooks?: ReadonlyArray<{
            readonly type?: string;
            readonly command?: string;
            readonly args?: readonly string[];
          }>;
        }>>;
      };
      assert.deepEqual(Object.keys(settings.hooks ?? {}).sort(), [
        "Notification",
        "SessionEnd",
        "SessionStart",
        "Stop",
        "UserPromptSubmit"
      ]);
      assert.equal(settings.hooks?.SessionStart?.[0]?.matcher, "clear");
      const commandsInSettings = Object.values(settings.hooks ?? {})
        .flatMap((groups) => groups)
        .flatMap((group) => group.hooks ?? []);
      assert.ok(commandsInSettings.length > 0);
      assert.ok(commandsInSettings.every((hook) => hook.type === "command"));
      assert.ok(commandsInSettings.every((hook) => hook.command === "powershell.exe"));
      const expectedScriptPath = path.normalize(path.join(
        extensionPath,
        "media",
        "attention",
        "report-activity.ps1"
      )).toLowerCase();
      assert.ok(commandsInSettings.every((hook) =>
        hook.args?.some((argument) => path.normalize(argument).toLowerCase() === expectedScriptPath)
      ));
      const signalPath = path.join(channelPath, "activation.signal.json");
      await writeFile(signalPath, JSON.stringify({
        schemaVersion: 1,
        managedSessionId: ptys.spawnedSpecs[0]?.env.CLAUDE_WORKSPACES_SESSION_ID,
        claudeSessionId: originalId,
        hookEventName: "Notification",
        notificationType: "permission_prompt",
        createdAt: "2026-09-19T12:00:00.000Z"
      }), "utf8");
      await waitForFileRemoval(signalPath);
      assert.deepEqual(attentionNotifications, []);

      await writeFile(signalPath, JSON.stringify({
        schemaVersion: 1,
        managedSessionId: ptys.spawnedSpecs[0]?.env.CLAUDE_WORKSPACES_SESSION_ID,
        claudeSessionId: originalId,
        hookEventName: "UserPromptSubmit",
        notificationType: null,
        createdAt: "2026-09-19T12:01:00.000Z"
      }), "utf8");
      await waitForFileRemoval(signalPath);
      waitingSessionNotifications = true;
      await writeFile(signalPath, JSON.stringify({
        schemaVersion: 1,
        managedSessionId: ptys.spawnedSpecs[0]?.env.CLAUDE_WORKSPACES_SESSION_ID,
        claudeSessionId: originalId,
        hookEventName: "Notification",
        notificationType: "permission_prompt",
        createdAt: "2026-09-19T12:02:00.000Z"
      }), "utf8");
      await waitForFileRemoval(signalPath);
      assert.deepEqual(attentionNotifications, [{
        sessionId: ptys.spawnedSpecs[0]?.env.CLAUDE_WORKSPACES_SESSION_ID,
        workspaceLabel: "alpha",
        sessionName: "alpha 1"
      }]);

      const original = api.resumableSessions.sessions[0]!;
      assert.equal(original.claudeSessionId, originalId);
      let managedSessionId = ptys.spawnedSpecs[0]?.env.CLAUDE_WORKSPACES_SESSION_ID;
      let eventNumber = 0;
      async function publishClearEvent(
        hookEventName: "SessionStart" | "SessionEnd",
        claudeSessionId: string,
        afterPublish?: () => void
      ): Promise<void> {
        const createdAt = new Date(Date.UTC(2026, 8, 19, 13, 0, ++eventNumber)).toISOString();
        const pendingPath = path.join(channelPath, "activation.tmp");
        await writeFile(pendingPath, JSON.stringify({
          schemaVersion: 1, managedSessionId, claudeSessionId, hookEventName, createdAt,
          notificationType: null, clearLifecycle: true
        }));
        renameSync(pendingPath, signalPath);
        afterPublish?.();
        await waitForFileRemoval(signalPath);
      }
      await publishClearEvent("SessionStart", latestId);
      assert.deepEqual(api.resumableSessions.sessions, [original], "unpaired starts cannot change ownership");
      await publishClearEvent("SessionEnd", firstClearId);
      await publishClearEvent("SessionStart", latestId);
      assert.deepEqual(api.resumableSessions.sessions, [original], "a foreign end cannot authorize a clear");
      await publishClearEvent("SessionEnd", originalId);
      await publishClearEvent("SessionStart", firstClearId);
      assert.deepEqual(api.resumableSessions.sessions, [{ ...original, claudeSessionId: firstClearId }]);
      await publishClearEvent("SessionEnd", firstClearId);
      // A terminal /exit can acknowledge the PTY exit before the watcher reads this file.
      await publishClearEvent("SessionStart", latestId, () => ptys.ptys[0]!.emitExit({ exitCode: 0 }));

      const persisted = new ResumableSessionStore(context.workspaceState, () => undefined);
      try {
        assert.deepEqual(persisted.sessions, [{ ...original, claudeSessionId: latestId }]);
      } finally {
        persisted.dispose();
      }
      await api.launchController.resumeSession(latestId);
      const resumed = ptys.spawnedSpecs[1];
      assert.ok(resumed);
      const resumeIndex = resumed.args.indexOf("--resume");
      assert.ok(resumeIndex >= 0);
      assert.equal(resumed.args[resumeIndex + 1], latestId);
      assert.equal(resumed.cwd, original.rootPath);

      managedSessionId = resumed.env.CLAUDE_WORKSPACES_SESSION_ID;
      await publishClearEvent("SessionEnd", latestId);
      await commands.run(commandIds.closeSession);
      // The termination request finished, but the PTY has not reported its exit.
      await publishClearEvent("SessionStart", closeClearId, () => ptys.ptys[1]!.emitExit({ exitCode: 0 }));
      assert.deepEqual(api.resumableSessions.sessions.map((session) => session.claudeSessionId), [closeClearId]);
    } finally {
      await deactivate();
      context.subscriptions.forEach((subscription) => subscription.dispose());
      await rm(storagePath, { recursive: true, force: true });
    }
  });

  it("publishes working, unread waiting, and viewed waiting through structured hooks", async () => {
    // Dropping either attention field from panel delivery hides a real lifecycle transition.
    const storagePath = await mkdtemp(path.join(tmpdir(), "claude attention lifecycle "));
    const channelPath = path.join(storagePath, "host-channel");
    await mkdir(channelPath);
    const commands = new CommandRegistry();
    const ptys = new FakeManagedPtyFactory();
    const roots = [folder("alpha", "file:///projects/alpha", 0)];
    const posted: HostMessage[] = [];
    const receivedMessage = new vscode.EventEmitter<unknown>();
    const disposed = new vscode.EventEmitter<void>();
    const visibilityChanged = new vscode.EventEmitter<void>();
    let visible = false;
    let provider: vscode.WebviewViewProvider | undefined;
    const context = {
      extensionUri: vscode.Uri.file(path.join(storagePath, "extension")),
      globalStorageUri: vscode.Uri.file(storagePath),
      subscriptions: [],
      workspaceState: new MemoryMemento()
    } as unknown as vscode.ExtensionContext;
    const view = {
      get visible() { return visible; },
      webview: {
        cspSource: "vscode-webview://test",
        html: "",
        asWebviewUri: (resource: vscode.Uri) => resource,
        onDidReceiveMessage: receivedMessage.event,
        postMessage: async (message: HostMessage) => {
          posted.push(message);
          return true;
        }
      } as unknown as vscode.Webview,
      onDidDispose: disposed.event,
      onDidChangeVisibility: visibilityChanged.event
    } as unknown as vscode.WebviewView;

    try {
      await activateWithDependencies(context, {
        commands,
        workspace: {
          workspaceFile: uri("file:///projects/group.code-workspace"),
          workspaceFolders: roots,
          onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined })
        },
        views: {
          registerWebviewViewProvider: (_viewId, registered) => {
            provider = registered;
            return { dispose: () => undefined };
          }
        },
        setup: {
          ensureConfigured: async () => ({
            schemaVersion: 1,
            configuredRoots: [roots[0]!.uri.toString(true)],
            importsByRoot: { [roots[0]!.uri.toString(true)]: [] }
          }),
          configure: async () => undefined
        },
        logger: logger(),
        ptyFactory: ptys,
        lifecycle: new LifecycleSignals(),
        availability: {
          timeoutMs: 100,
          maxConcurrency: 1,
          maxOutstandingProbes: 1,
          totalTimeoutMs: 1_000,
          isAvailable: async () => true
        },
        claudeCapabilities: {
          get: async () => ({ sessionPersistence: false, settingsFile: true })
        },
        attentionHost: { platform: "win32", remoteName: undefined, processId: 404 },
        attentionNotifications: { notify: () => undefined },
        attentionChannelFactory: async () => ({
          status: "ready",
          channel: {
            id: "host-channel-id",
            path: channelPath,
            close: async () => undefined,
            dispose: () => undefined
          }
        })
      });
      assert.ok(provider, "activation must register the production session provider");
      provider.resolveWebviewView(
        view,
        {} as vscode.WebviewViewResolveContext,
        {} as vscode.CancellationToken
      );
      receivedMessage.fire({ type: "ready" });
      await new Promise<void>((resolve) => setImmediate(resolve));

      await commands.run(commandIds.newSession);
      await commands.run(commandIds.newSession);
      const firstSessionId = ptys.spawnedSpecs[0]?.env.CLAUDE_WORKSPACES_SESSION_ID;
      const secondSessionId = ptys.spawnedSpecs[1]?.env.CLAUDE_WORKSPACES_SESSION_ID;
      assert.ok(firstSessionId);
      assert.ok(secondSessionId);

      receivedMessage.fire({ type: "selectSession", sessionId: firstSessionId });
      await new Promise<void>((resolve) => setImmediate(resolve));
      visible = true;
      visibilityChanged.fire();

      let signalSequence = 0;
      const writeSignal = async (
        sessionId: string,
        hookEventName: string,
        notificationType: string | null,
        agentId?: string
      ): Promise<void> => {
        const sequence = signalSequence++;
        const signalPath = path.join(channelPath, `lifecycle-${sequence}.signal.json`);
        await writeFile(signalPath, JSON.stringify({
          schemaVersion: 1,
          managedSessionId: sessionId,
          claudeSessionId: `claude-${sessionId}`,
          hookEventName,
          notificationType,
          ...(hookEventName === "SubagentStart" || hookEventName === "TurnComplete"
            ? { completionReporterReady: true } : {}),
          ...(hookEventName === "TurnComplete" ? { completionReason: "answer", isAborted: false } : {}),
          ...(agentId === undefined ? {} : { agentId }),
          createdAt: new Date(Date.parse("2026-09-20T12:00:00.000Z") + sequence * 1_000)
            .toISOString()
        }), "utf8");
        await waitForFileRemoval(signalPath);
      };
      const latestSession = (sessionId: string): ManagedSessionSnapshot => {
        for (let index = posted.length - 1; index >= 0; index -= 1) {
          const message = posted[index]!;
          if (
            (message.type === "sessionAdded" || message.type === "sessionUpdated") &&
            message.session.id === sessionId
          ) {
            return message.session;
          }
          if (message.type === "hydrate") {
            const session = message.sessions.find(({ id }) => id === sessionId);
            if (session !== undefined) {
              return session;
            }
          }
        }
        throw new Error(`Missing panel snapshot for ${sessionId}`);
      };

      await writeSignal(firstSessionId, "UserPromptSubmit", null);
      assert.deepEqual(
        { activity: latestSession(firstSessionId).activity,
          hasUnreadResponse: latestSession(firstSessionId).hasUnreadResponse },
        { activity: "working", hasUnreadResponse: false }
      );
      await writeSignal(firstSessionId, "Stop", null);
      assert.deepEqual(view.badge, {
        value: 1,
        tooltip: "1 session waiting for input"
      });
      await writeSignal(firstSessionId, "SubagentStart", null, "background-1");
      await writeSignal(firstSessionId, "SubagentStart", null, "background-2");
      await writeSignal(firstSessionId, "TurnComplete", null);
      assert.equal(latestSession(firstSessionId).activity, "working");
      assert.equal(view.badge, undefined);
      await writeSignal(firstSessionId, "SubagentStop", null, "background-1");
      assert.equal(latestSession(firstSessionId).activity, "working");
      await writeSignal(firstSessionId, "TurnComplete", null, "background-1");
      assert.equal(latestSession(firstSessionId).activity, "working");
      await writeSignal(firstSessionId, "TurnComplete", null, "background-2");
      assert.equal(latestSession(firstSessionId).activity, "waiting");
      assert.deepEqual(view.badge, { value: 1, tooltip: "1 session waiting for input" });
      await writeSignal(secondSessionId, "UserPromptSubmit", null);
      assert.deepEqual(
        { activity: latestSession(secondSessionId).activity,
          hasUnreadResponse: latestSession(secondSessionId).hasUnreadResponse },
        { activity: "working", hasUnreadResponse: false }
      );
      await writeSignal(secondSessionId, "Stop", null);
      assert.deepEqual(view.badge, {
        value: 2,
        tooltip: "2 sessions waiting for input"
      });

      const latestSessions = [firstSessionId, secondSessionId].map(latestSession);
      assert.deepEqual(latestSessions.map(({ id, activity, hasUnreadResponse }) => ({
        id,
        activity,
        hasUnreadResponse
      })), [
        { id: firstSessionId, activity: "waiting", hasUnreadResponse: false },
        { id: secondSessionId, activity: "waiting", hasUnreadResponse: true }
      ]);

      const messagesBeforeSelection = posted.length;
      receivedMessage.fire({ type: "selectSession", sessionId: secondSessionId });
      await new Promise<void>((resolve) => setImmediate(resolve));
      const postSelectionMessages = posted.slice(messagesBeforeSelection);
      const selectedUpdate = postSelectionMessages.find((message) =>
        message.type === "sessionUpdated" && message.session.id === secondSessionId
      );
      assert.ok(selectedUpdate?.type === "sessionUpdated");
      assert.deepEqual({
        activity: selectedUpdate.session.activity,
        hasUnreadResponse: selectedUpdate.session.hasUnreadResponse
      }, {
        activity: "waiting",
        hasUnreadResponse: false
      });
      assert.equal(postSelectionMessages.some((message) =>
        message.type === "sessionUpdated" && message.session.id === firstSessionId
      ), false);
      assert.deepEqual(
        [firstSessionId, secondSessionId].map(latestSession)
          .map(({ id, activity, hasUnreadResponse }) => ({
            id,
            activity,
            hasUnreadResponse
          })),
        [
          { id: firstSessionId, activity: "waiting", hasUnreadResponse: false },
          { id: secondSessionId, activity: "waiting", hasUnreadResponse: false }
        ]
      );

      // Viewing clears only unread state; submitting terminal input must clear waiting immediately.
      assert.deepEqual(view.badge, {
        value: 2,
        tooltip: "2 sessions waiting for input"
      });
      const secondPty = ptys.ptys[1];
      assert.ok(secondPty);
      const writeInput = secondPty.write.bind(secondPty);
      secondPty.write = () => {
        throw new Error("input write failed");
      };
      receivedMessage.fire({
        type: "input",
        sessionId: secondSessionId,
        data: "\r",
        isPromptSubmission: true
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.deepEqual(
        { activity: latestSession(secondSessionId).activity,
          hasUnreadResponse: latestSession(secondSessionId).hasUnreadResponse },
        { activity: "waiting", hasUnreadResponse: false }
      );
      assert.deepEqual(view.badge, {
        value: 2,
        tooltip: "2 sessions waiting for input"
      });
      secondPty.write = writeInput;

      receivedMessage.fire({
        type: "input",
        sessionId: secondSessionId,
        data: "\r",
        isPromptSubmission: true
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.deepEqual(
        { activity: latestSession(secondSessionId).activity,
          hasUnreadResponse: latestSession(secondSessionId).hasUnreadResponse },
        { activity: "working", hasUnreadResponse: false }
      );
      assert.deepEqual(view.badge, {
        value: 1,
        tooltip: "1 session waiting for input"
      });
      await writeSignal(firstSessionId, "UserPromptSubmit", null);
      assert.equal(view.badge, undefined);
    } finally {
      await deactivate();
      context.subscriptions.forEach((subscription) => subscription.dispose());
      receivedMessage.dispose();
      disposed.dispose();
      visibilityChanged.dispose();
      await rm(storagePath, { recursive: true, force: true });
    }
  });

  it("passes the activated host channel to managed PTYs and closes it after shutdown", async () => {
    const commands = new CommandRegistry();
    const ptys = new FakeManagedPtyFactory();
    const roots = [folder("alpha", "file:///projects/alpha", 0)];
    const events: string[] = [];
    let releaseTermination = (): void => undefined;
    const context = {
      extensionUri: vscode.Uri.file("C:/extensions/claude-workspaces"),
      globalStorageUri: vscode.Uri.file("C:/extension-storage"),
      subscriptions: [],
      workspaceState: new MemoryMemento()
    } as unknown as vscode.ExtensionContext;

    try {
      await activateWithDependencies(context, {
        commands,
        workspace: {
          workspaceFile: uri("file:///projects/group.code-workspace"),
          workspaceFolders: roots,
          onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined })
        },
        views: { registerWebviewViewProvider: () => ({ dispose: () => undefined }) },
        setup: {
          ensureConfigured: async () => ({
            schemaVersion: 1,
            configuredRoots: [roots[0]!.uri.toString(true)],
            importsByRoot: { [roots[0]!.uri.toString(true)]: [] }
          }),
          configure: async () => undefined
        },
        logger: logger(),
        ptyFactory: ptys,
        lifecycle: new LifecycleSignals(),
        availability: {
          timeoutMs: 100,
          maxConcurrency: 1,
          maxOutstandingProbes: 1,
          totalTimeoutMs: 1000,
          isAvailable: async () => true
        },
        attentionHost: { platform: "win32", remoteName: undefined, processId: 404 },
        attentionChannelFactory: async () => ({
          status: "ready",
          channel: {
            id: "host-channel-id",
            path: "C:\\attention\\host-channel",
            close: async () => { events.push("channel-closed"); },
            dispose: () => undefined
          }
        })
      });
      await commands.run(commandIds.newSession);

      assert.equal(
        ptys.spawnedSpecs[0]?.env.CLAUDE_WORKSPACES_ATTENTION_CHANNEL,
        "C:\\attention\\host-channel"
      );
      assert.match(
        ptys.spawnedSpecs[0]?.env.CLAUDE_WORKSPACES_SESSION_ID ?? "",
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
      );
      const terminationBlock = new Promise<void>((resolve) => {
        releaseTermination = resolve;
      });
      ptys.ptys[0]!.terminate = async () => {
        events.push("pty-termination-started");
        await terminationBlock;
        events.push("pty-terminated");
      };

      context.subscriptions.forEach((subscription) => subscription.dispose());
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.ok(events.includes("pty-termination-started"));
      assert.equal(events.includes("channel-closed"), false);

      const deactivation = deactivate();
      releaseTermination();
      await deactivation;
      assert.ok(events.includes("pty-terminated"));
      assert.equal(events.at(-1), "channel-closed");
    } finally {
      releaseTermination();
      await deactivate();
      context.subscriptions.forEach((subscription) => subscription.dispose());
    }
  });

  it("deletes the confirmed transcript in its launch-time config directory across reactivation", async () => {
    const h = resumeLifecycleHarness();
    const directory = await mkdtemp(path.join(tmpdir(), "claude-forget-lifecycle-"));
    const priorDirectory = process.env.CLAUDE_CONFIG_DIR;
    const originalConfig = path.join(directory, "original");
    const replacementConfig = path.join(directory, "replacement");
    const transcriptPath = (config: string) => path.join(config, "projects", "alpha", `${h.claudeSessionId}.jsonl`);
    const originalTranscript = transcriptPath(originalConfig);
    const replacementTranscript = transcriptPath(replacementConfig);
    const confirmation: string[] = [];
    const dependencies = { ...h.dependencies, notifications: {
      ...h.dependencies.notifications,
      showModalWarningMessage: async (message: string, detail: string, action: string) => {
        confirmation.push(message, detail, action);
        return action;
      }
    } };
    try {
      for (const file of [originalTranscript, replacementTranscript]) {
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, "disposable transcript fixture");
      }
      process.env.CLAUDE_CONFIG_DIR = originalConfig;
      const first = await activateWithDependencies(h.createContext(), dependencies);
      await h.commands.run(commandIds.newSession);
      assert.equal(first.resumableSessions.sessions[0]?.claudeSessionId, h.claudeSessionId);
      await deactivate();
      h.contexts[0]!.subscriptions.forEach((subscription) => subscription.dispose());

      process.env.CLAUDE_CONFIG_DIR = replacementConfig;
      const second = await activateWithDependencies(h.createContext(), dependencies);
      await second.launchController.forgetSession(h.claudeSessionId);
      assert.match(confirmation[0] ?? "", /permanently delete its local Claude transcript/);
      assert.ok(confirmation[1]?.includes(h.claudeSessionId));
      await assert.rejects(access(originalTranscript), { code: "ENOENT" });
      assert.equal(await readFile(replacementTranscript, "utf8"), "disposable transcript fixture");
      assert.deepEqual(second.resumableSessions.sessions, []);
      await deactivate();
      h.contexts[1]!.subscriptions.forEach((subscription) => subscription.dispose());

      const third = await activateWithDependencies(h.createContext(), dependencies);
      assert.deepEqual(third.resumableSessions.sessions, []);
    } finally {
      await deactivate();
      h.contexts.forEach((context) => context.subscriptions.forEach((subscription) => subscription.dispose()));
      if (priorDirectory === undefined) {
        delete process.env.CLAUDE_CONFIG_DIR;
      } else {
        process.env.CLAUDE_CONFIG_DIR = priorDirectory;
      }
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("recovers an unresolved transcript through the confirmed canonical Claude folder", async () => {
    const h = resumeLifecycleHarness();
    const directory = await mkdtemp(path.join(tmpdir(), "claude-forget-recovery-"));
    const priorDirectory = process.env.CLAUDE_CONFIG_DIR;
    const selectedConfig = path.join(directory, "selected");
    const currentConfig = path.join(directory, "current");
    const selectedAlias = path.join(directory, "selected-alias");
    const selectedProject = path.join(selectedConfig, "projects", "fixture");
    const currentProject = path.join(currentConfig, "projects", "fixture");
    const selectedTranscript = path.join(selectedProject, `${h.claudeSessionId}.jsonl`);
    const currentTranscript = path.join(currentProject, `${h.claudeSessionId}.jsonl`);
    const unrelatedTranscript = path.join(selectedProject, "22222222-2222-4222-8222-222222222222.jsonl");
    const confirmationDetails: string[] = [];
    try {
      await mkdir(selectedProject, { recursive: true });
      await mkdir(currentProject, { recursive: true });
      await writeFile(selectedTranscript, "selected transcript");
      await writeFile(currentTranscript, "transcript in the current profile");
      await writeFile(unrelatedTranscript, "unrelated transcript");
      await symlink(selectedConfig, selectedAlias, process.platform === "win32" ? "junction" : "dir");
      process.env.CLAUDE_CONFIG_DIR = currentConfig;
      const runtime = await activateWithDependencies(h.createContext(), {
        ...h.dependencies,
        pickTranscriptDirectory: async () => selectedAlias,
        notifications: {
          ...h.dependencies.notifications,
          showModalWarningMessage: async (_message, detail, action) => {
            confirmationDetails.push(detail);
            await access(selectedTranscript);
            return action;
          }
        }
      });
      await runtime.resumableSessions.upsert({
        claudeSessionId: h.claudeSessionId,
        displayName: "Saved work",
        rootId: "file:///saved-root",
        rootLabel: "Saved root",
        rootPath: directory,
        createdAt: "2026-09-06T10:00:00.000Z",
        lastLaunchedAt: "2026-09-06T10:00:00.000Z",
        transcriptConfigDirectory: null
      });

      await runtime.launchController.forgetSession(h.claudeSessionId);

      assert.equal(confirmationDetails.length, 1);
      assert.ok(confirmationDetails[0]?.endsWith(await realpath(selectedConfig)));
      await assert.rejects(access(selectedTranscript), { code: "ENOENT" });
      assert.equal(await readFile(currentTranscript, "utf8"), "transcript in the current profile");
      assert.equal(await readFile(unrelatedTranscript, "utf8"), "unrelated transcript");
      assert.deepEqual(runtime.resumableSessions.sessions, []);
    } finally {
      await deactivate();
      h.contexts.forEach((context) => context.subscriptions.forEach((subscription) => subscription.dispose()));
      if (priorDirectory === undefined) {
        delete process.env.CLAUDE_CONFIG_DIR;
      } else {
        process.env.CLAUDE_CONFIG_DIR = priorDirectory;
      }
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("persists owned identity across reactivate and reports a live resumed-session exit", async () => {
    const h = resumeLifecycleHarness();
    const externalTerminal = vscode.window.createTerminal("unmanaged resume terminal");
    try {
      const first = await activateWithDependencies(h.createContext(), h.dependencies);
      await h.commands.run(commandIds.newSession);
      assert.deepEqual(h.ptys.spawnedSpecs[0]?.args, ["--session-id", h.claudeSessionId]);
      const firstStore = first.resumableSessions;
      assert.equal(firstStore.sessions[0]?.claudeSessionId, h.claudeSessionId);
      await deactivate();
      h.contexts[0]!.subscriptions.forEach((subscription) => subscription.dispose());
      const second = await activateWithDependencies(h.createContext(), h.dependencies);
      const secondStore = second.resumableSessions;
      assert.notEqual(firstStore, secondStore);
      assert.equal(secondStore.sessions[0]?.claudeSessionId, h.claudeSessionId);
      const controller = second.launchController;
      await controller.resumeSession(h.claudeSessionId);
      assert.deepEqual(h.ptys.spawnedSpecs[1]?.args, ["--resume", h.claudeSessionId]);
      assert.equal(secondStore.sessions.length, 1);
      assert.ok(vscode.window.terminals.includes(externalTerminal));
      await new Promise<void>((resolve) => setImmediate(() => {
        h.ptys.ptys[1]!.emitExit({ exitCode: 1 });
        resolve();
      }));
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(h.recoveryPrompts.length, 1);
      assert.match(h.recoveryPrompts[0]!, /could not be resumed/i);
      assert.equal(secondStore.sessions[0]?.claudeSessionId, h.claudeSessionId);
      assert.ok(vscode.window.terminals.includes(externalTerminal));
    } finally {
      await deactivate();
      h.contexts.forEach((context) => context.subscriptions.forEach((subscription) => subscription.dispose()));
      externalTerminal.dispose();
    }
  });

  it("suppresses resumed-session recovery after deactivation", async () => {
    const h = resumeLifecycleHarness();
    try {
      await activateWithDependencies(h.createContext(), h.dependencies);
      await h.commands.run(commandIds.newSession);
      await deactivate();
      h.contexts[0]!.subscriptions.forEach((subscription) => subscription.dispose());
      const second = await activateWithDependencies(h.createContext(), h.dependencies);
      await second.launchController.resumeSession(h.claudeSessionId);

      await deactivate();
      assert.equal(h.ptys.ptys[1]?.terminated, true);
      await new Promise<void>((resolve) => setImmediate(() => {
        h.ptys.ptys[1]!.emitExit({ exitCode: 1 });
        resolve();
      }));

      assert.deepEqual(h.recoveryPrompts, []);
      assert.equal(second.resumableSessions.sessions[0]?.claudeSessionId, h.claudeSessionId);
    } finally {
      await deactivate();
      h.contexts.forEach((context) => context.subscriptions.forEach((subscription) => subscription.dispose()));
    }
  });

  it("warns and excludes the default folder removed while a launch waits for configuration", async () => {
    const h = resumeLifecycleHarness();
    const roots = h.dependencies.workspace.workspaceFolders;
    const docs = folder("docs", "file:///projects/docs", 1);
    roots.push(docs);
    const ids = roots.map((root) => root.uri.toString(true));
    const staleConfig = {
      schemaVersion: 2 as const, configuredRoots: ids, autoDefaultRootImport: false,
      defaultRootOverride: ids[1]!,
      sharedImportRootIds: [ids[1]!],
      importsByRoot: { [ids[0]!]: [ids[1]!], [ids[1]!]: [] }
    };
    const warnings: string[] = [];
    let requested!: () => void;
    const waiting = new Promise<void>((resolve) => { requested = resolve; });
    let release!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    let loads = 0;
    try {
      await activateWithDependencies(h.createContext(), {
        ...h.dependencies,
        notifications: {
          ...h.dependencies.notifications,
          showWarningMessage: async (message) => { warnings.push(message); return undefined; }
        },
        setup: {
          configure: async () => undefined,
          ensureConfigured: async () => {
            if (++loads > 1) {
              requested();
              await hold;
            }
            return staleConfig;
          }
        }
      });
      const launching = h.commands.run(commandIds.newSession);
      await waiting;
      roots.pop();
      release();
      await launching;
      const launched = h.ptys.spawnedSpecs[0];
      assert.ok(launched);
      assert.equal(launched.root.id, ids[0]);
      assert.equal(launched.args.includes("--add-dir"), false);
      assert.ok(warnings.includes("The configured default root is unavailable; using the first available root."));
    } finally {
      release();
      await deactivate();
      h.contexts.forEach((context) => context.subscriptions.forEach((subscription) => subscription.dispose()));
    }
  });

  it("launches only owned PTYs through commands and shuts down the remaining owned PTYs", async () => {
    // The current activation uses inert command handlers, so this proves the live SessionManager wiring.
    const commands = new CommandRegistry();
    const ptys = new FakeManagedPtyFactory();
    const lifecycle = new LifecycleSignals();
    const roots = [
      folder("alpha", "file:///projects/alpha", 0),
      folder("beta", "file:///projects/beta", 1)
    ];
    const availability: RootAvailability = {
      timeoutMs: 1,
      maxConcurrency: 2,
      maxOutstandingProbes: 2,
      totalTimeoutMs: 100,
      isAvailable: async () => true
    };
    const context = {
      extensionUri: vscode.Uri.file("C:/extensions/claude-workspaces"),
      subscriptions: [],
      workspaceState: { get: () => undefined, update: async () => undefined }
    } as unknown as vscode.ExtensionContext;
    const dependencies = {
      commands,
      workspace: {
        workspaceFile: uri("file:///projects/group.code-workspace"),
        workspaceFolders: roots,
        onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined })
      },
      views: { registerWebviewViewProvider: () => ({ dispose: () => undefined }) },
      setup: {
        ensureConfigured: async () => ({
          schemaVersion: 1 as const,
          configuredRoots: roots.map(({ uri: rootUri }) => rootUri.toString(true)),
          importsByRoot: Object.fromEntries(roots.map(({ uri: rootUri }) => [rootUri.toString(true), []]))
        }),
        configure: async () => undefined
      },
      logger: logger(),
      ptyFactory: ptys,
      availability,
      selectRoot: async () => roots[1]!.uri.toString(true),
      lifecycle
    } as unknown as ExtensionActivationDependencies;

    await activateWithDependencies(context, dependencies);
    await commands.run(commandIds.newSession);
    await commands.run(commandIds.newInFolder);

    const externalTerminal = vscode.window.createTerminal("unmanaged lifecycle terminal");
    try {
      assert.equal(ptys.ptys.length, 2);
      assert.equal(ptys.ptys[0]?.terminated, false);
      assert.equal(ptys.ptys[1]?.terminated, false);

      await commands.run(commandIds.closeSession);
      assert.equal(ptys.ptys[1]?.terminated, true);
      assert.equal(ptys.ptys[0]?.terminated, false);

      const reemitted=lifecycle.waitForReemit();
      lifecycle.fire();
      await reemitted;
      assert.equal(ptys.ptys[0]?.terminated, true);
      assert.ok(vscode.window.terminals.includes(externalTerminal));
    } finally {
      externalTerminal.dispose();
      await deactivate();
    }
  });

  it("restarts the active non-default session from the Command Palette with current configuration", async () => {
    const commands = new CommandRegistry();
    const ptys = new FakeManagedPtyFactory();
    const lifecycle = new LifecycleSignals();
    const roots = [
      folder("alpha", "file:///projects/alpha", 0),
      folder("beta", "file:///projects/beta", 1)
    ];
    const alphaId = roots[0]!.uri.toString(true);
    const betaId = roots[1]!.uri.toString(true);
    let betaImports: readonly string[] = [];
    let executable = "claude-first";
    const context = {
      extensionUri: vscode.Uri.file("C:/extensions/claude-workspaces"),
      subscriptions: [],
      workspaceState: { get: () => undefined, update: async () => undefined }
    } as unknown as vscode.ExtensionContext;

    await activateWithDependencies(context, {
      commands,
      workspace: {
        workspaceFile: uri("file:///projects/group.code-workspace"),
        workspaceFolders: roots,
        onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined })
      },
      views: { registerWebviewViewProvider: () => ({ dispose: () => undefined }) },
      setup: {
        ensureConfigured: async () => ({
          schemaVersion: 1 as const,
          configuredRoots: [alphaId, betaId],
          defaultRootOverride: alphaId,
          importsByRoot: { [alphaId]: [], [betaId]: betaImports }
        }),
        configure: async () => undefined
      },
      logger: logger(),
      ptyFactory: ptys,
      availability: {
        timeoutMs: 1,
        maxConcurrency: 2,
        maxOutstandingProbes: 2,
        totalTimeoutMs: 100,
        isAvailable: async () => true
      },
      executable: () => executable,
      selectRoot: async () => betaId,
      lifecycle
    });

    await commands.run(commandIds.newSession);
    await commands.run(commandIds.newInFolder);
    betaImports = [alphaId];
    executable = "claude-current";
    await commands.run(commandIds.restartFresh);

    assert.equal(ptys.ptys.length, 3);
    assert.equal(ptys.ptys[0]?.terminated, false);
    assert.equal(ptys.ptys[1]?.terminated, true);
    assert.equal(ptys.spawnedSpecs[2]?.root.id, betaId);
    assert.deepEqual(ptys.spawnedSpecs[2]?.importedRoots.map(({ id }) => id), [alphaId]);
    assert.equal(ptys.spawnedSpecs[2]?.executable, "claude-current");
    await deactivate();
  });

  it("re-resolves current configuration for restart and reports startup failures once", async () => {
    const commands = new CommandRegistry();
    const ptys = new FakeManagedPtyFactory();
    const roots = [folder("alpha", "file:///projects/alpha", 0)];
    const errors: Array<{ message: string; actions: string[] }> = [];
    let executable = "claude-first";
    const context = {
      extensionUri: vscode.Uri.file("C:/extensions/claude-workspaces"),
      subscriptions: [],
      workspaceState: { get: () => undefined, update: async () => undefined }
    } as unknown as vscode.ExtensionContext;

    await activateWithDependencies(context, {
      commands,
      workspace: {
        workspaceFile: uri("file:///projects/group.code-workspace"),
        workspaceFolders: roots,
        onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined })
      },
      views: { registerWebviewViewProvider: () => ({ dispose: () => undefined }) },
      setup: {
        ensureConfigured: async () => ({
          schemaVersion: 1 as const,
          configuredRoots: [roots[0]!.uri.toString(true)],
          importsByRoot: { [roots[0]!.uri.toString(true)]: [] }
        }),
        configure: async () => undefined
      },
      logger: logger(),
      ptyFactory: ptys,
      availability: {
        timeoutMs: 1,
        maxConcurrency: 1,
        maxOutstandingProbes: 1,
        totalTimeoutMs: 100,
        isAvailable: async () => true
      },
      executable: () => executable,
      notifications: {
        showWarningMessage: async () => undefined,
        showErrorMessage: async (message: string, ...actions: string[]) => {
          errors.push({ message, actions });
          return undefined;
        }
      }
    });

    const missingExecutableErrors = [
      Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" }),
      new Error("File not found: claude")
    ];
    for (const missingExecutableError of missingExecutableErrors) {
      ptys.spawnError = missingExecutableError;
      await commands.run(commandIds.newSession);
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    assert.deepEqual(errors, missingExecutableErrors.map(() => ({
      message: "Claude executable was not found.",
      actions: ["Configure Executable", "Open Logs"]
    })));

    ptys.spawnError = undefined;
    await commands.run(commandIds.newSession);
    ptys.ptys[0]?.emitExit({ exitCode: 0 });
    await commands.run(commandIds.newSession);
    executable = "claude-second";
    await commands.run(commandIds.restartFresh);

    assert.equal(ptys.ptys.length, 3);
    assert.equal(ptys.ptys[1]?.terminated, true);
    assert.equal(ptys.spawnedSpecs[2]?.executable, "claude-second");
    await deactivate();
  });

  it("keeps the current session alive when fresh restart planning reports an unavailable root", async () => {
    // Re-throwing after the planner reports the failure surfaces an expected command rejection.
    const commands = new CommandRegistry();
    const ptys = new FakeManagedPtyFactory();
    const roots = [folder("alpha", "file:///projects/alpha", 0)];
    const errors: string[] = [];
    let available = true;
    const context = {
      extensionUri: vscode.Uri.file("C:/extensions/claude-workspaces"),
      subscriptions: [],
      workspaceState: { get: () => undefined, update: async () => undefined }
    } as unknown as vscode.ExtensionContext;

    await activateWithDependencies(context, {
      commands,
      workspace: {
        workspaceFile: uri("file:///projects/group.code-workspace"),
        workspaceFolders: roots,
        onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined })
      },
      views: { registerWebviewViewProvider: () => ({ dispose: () => undefined }) },
      setup: {
        ensureConfigured: async () => ({
          schemaVersion: 1 as const,
          configuredRoots: [roots[0]!.uri.toString(true)],
          importsByRoot: { [roots[0]!.uri.toString(true)]: [] }
        }),
        configure: async () => undefined
      },
      logger: logger(),
      ptyFactory: ptys,
      availability: {
        timeoutMs: 1,
        maxConcurrency: 1,
        maxOutstandingProbes: 1,
        totalTimeoutMs: 100,
        isAvailable: async () => available
      },
      notifications: {
        showWarningMessage: async () => undefined,
        showErrorMessage: async (message: string) => {
          errors.push(message);
          return undefined;
        }
      }
    });

    await commands.run(commandIds.newSession);
    available = false;
    await assert.doesNotReject(commands.run(commandIds.restartFresh));

    assert.deepEqual(errors, ["The selected workspace root is unavailable."]);
    assert.equal(ptys.ptys[0]?.terminated, false);
    await deactivate();
  });

  it("rejects unexpected fresh restart planning failures without closing the current session", async () => {
    // Swallowing every planning exception hides defects that were not reported as typed plan failures.
    const commands = new CommandRegistry();
    const ptys = new FakeManagedPtyFactory();
    const roots = [folder("alpha", "file:///projects/alpha", 0)];
    const planningError = new Error("configuration read failed");
    let rejectPlanning = false;
    const context = {
      extensionUri: vscode.Uri.file("C:/extensions/claude-workspaces"),
      subscriptions: [],
      workspaceState: { get: () => undefined, update: async () => undefined }
    } as unknown as vscode.ExtensionContext;

    await activateWithDependencies(context, {
      commands,
      workspace: {
        workspaceFile: uri("file:///projects/group.code-workspace"),
        workspaceFolders: roots,
        onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined })
      },
      views: { registerWebviewViewProvider: () => ({ dispose: () => undefined }) },
      setup: {
        ensureConfigured: async () => {
          if (rejectPlanning) {
            throw planningError;
          }
          return {
            schemaVersion: 1 as const,
            configuredRoots: [roots[0]!.uri.toString(true)],
            importsByRoot: { [roots[0]!.uri.toString(true)]: [] }
          };
        },
        configure: async () => undefined
      },
      logger: logger(),
      ptyFactory: ptys,
      availability: {
        timeoutMs: 1,
        maxConcurrency: 1,
        maxOutstandingProbes: 1,
        totalTimeoutMs: 100,
        isAvailable: async () => true
      },
      notifications: {
        showWarningMessage: async () => undefined,
        showErrorMessage: async () => undefined
      }
    });

    await commands.run(commandIds.newSession);
    rejectPlanning = true;

    await assert.rejects(commands.run(commandIds.restartFresh), planningError);
    assert.equal(ptys.ptys[0]?.terminated, false);
    assert.equal(ptys.ptys.length, 1);
    await deactivate();
  });

  it("retries an immediate replacement failure from the selected root using current configuration", async () => {
    const commands = new CommandRegistry();
    const ptys = new FakeManagedPtyFactory();
    const roots = [folder("alpha", "file:///projects/alpha", 0)];
    let executable = "claude-first";
    let failReplacement = false;
    let resolveRetry: ((value: string | undefined) => void) | undefined;
    const spawn = ptys.spawn.bind(ptys);
    ptys.spawn = async (spec) => {
      const pty = await spawn(spec) as FakeManagedPty;
      if (failReplacement) {
        pty.emitExit({ exitCode: 1 });
      }
      return pty;
    };
    const context = {
      extensionUri: vscode.Uri.file("C:/extensions/claude-workspaces"),
      subscriptions: [],
      workspaceState: { get: () => undefined, update: async () => undefined }
    } as unknown as vscode.ExtensionContext;

    await activateWithDependencies(context, {
      commands,
      workspace: {
        workspaceFile: uri("file:///projects/group.code-workspace"),
        workspaceFolders: roots,
        onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined })
      },
      views: { registerWebviewViewProvider: () => ({ dispose: () => undefined }) },
      setup: {
        ensureConfigured: async () => ({
          schemaVersion: 1 as const,
          configuredRoots: [roots[0]!.uri.toString(true)],
          importsByRoot: { [roots[0]!.uri.toString(true)]: [] }
        }),
        configure: async () => undefined
      },
      logger: logger(),
      ptyFactory: ptys,
      availability: {
        timeoutMs: 1,
        maxConcurrency: 1,
        maxOutstandingProbes: 1,
        totalTimeoutMs: 100,
        isAvailable: async () => true
      },
      executable: () => executable,
      notifications: {
        showWarningMessage: async () => undefined,
        showErrorMessage: async () => new Promise<string | undefined>((resolve) => {
          resolveRetry = resolve;
        })
      }
    });

    await commands.run(commandIds.newSession);
    failReplacement = true;
    executable = "claude-replacement";
    await commands.run(commandIds.restartFresh);
    executable = "claude-retry";
    resolveRetry?.("Retry");
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.equal(ptys.ptys.length, 3);
    assert.equal(ptys.spawnedSpecs[2]?.executable, "claude-retry");
    await deactivate();
  });

  it("returns deactivation cleanup so the host can await a live owned PTY termination", async () => {
    const commands = new CommandRegistry();
    const ptys = new FakeManagedPtyFactory();
    const roots = [folder("alpha", "file:///projects/alpha", 0)];
    const context = {
      extensionUri: vscode.Uri.file("C:/extensions/claude-workspaces"),
      subscriptions: [],
      workspaceState: { get: () => undefined, update: async () => undefined }
    } as unknown as vscode.ExtensionContext;

    await activateWithDependencies(context, {
      commands,
      workspace: {
        workspaceFile: uri("file:///projects/group.code-workspace"),
        workspaceFolders: roots,
        onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined })
      },
      views: { registerWebviewViewProvider: () => ({ dispose: () => undefined }) },
      setup: {
        ensureConfigured: async () => ({
          schemaVersion: 1 as const,
          configuredRoots: [roots[0]!.uri.toString(true)],
          importsByRoot: { [roots[0]!.uri.toString(true)]: [] }
        }),
        configure: async () => undefined
      },
      logger: logger(),
      ptyFactory: ptys,
      availability: {
        timeoutMs: 1,
        maxConcurrency: 1,
        maxOutstandingProbes: 1,
        totalTimeoutMs: 100,
        isAvailable: async () => true
      }
    });
    await commands.run(commandIds.newSession);

    let started!:()=>void;
    const terminationStarted=new Promise<void>(resolve=>{started=resolve;});
    let releaseTermination: (() => void) | undefined;
    ptys.ptys[0]!.terminate = () => new Promise<void>((resolve) => {
      started();
      releaseTermination = () => {
        ptys.ptys[0]!.terminated = true;
        resolve();
      };
    });
    const cleanup = deactivate();
    assert.ok(cleanup instanceof Promise);
    await terminationStarted;
    assert.equal(ptys.ptys[0]?.terminated, false);
    releaseTermination?.();
    await cleanup;

    assert.equal(ptys.ptys[0]?.terminated, true);
  });

  it("removes a naturally exited session from the live panel projection", async () => {
    const commands = new CommandRegistry();
    const ptys = new FakeManagedPtyFactory();
    const roots = [folder("alpha", "file:///projects/alpha", 0)];
    const providers: vscode.WebviewViewProvider[] = [];
    const received = new vscode.EventEmitter<unknown>();
    const disposed = new vscode.EventEmitter<void>();
    const posted: Array<{ type: string }> = [];
    const context = {
      extensionUri: vscode.Uri.file("C:/extensions/claude-workspaces"),
      subscriptions: [],
      workspaceState: { get: () => undefined, update: async () => undefined }
    } as unknown as vscode.ExtensionContext;

    await activateWithDependencies(context, {
      commands,
      workspace: {
        workspaceFile: uri("file:///projects/group.code-workspace"),
        workspaceFolders: roots,
        onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined })
      },
      views: {
        registerWebviewViewProvider: (_viewId, provider) => {
          providers.push(provider);
          return { dispose: () => undefined };
        }
      },
      setup: {
        ensureConfigured: async () => ({
          schemaVersion: 1 as const,
          configuredRoots: [roots[0]!.uri.toString(true)],
          importsByRoot: { [roots[0]!.uri.toString(true)]: [] }
        }),
        configure: async () => undefined
      },
      logger: logger(),
      ptyFactory: ptys,
      availability: {
        timeoutMs: 1,
        maxConcurrency: 1,
        maxOutstandingProbes: 1,
        totalTimeoutMs: 100,
        isAvailable: async () => true
      }
    });
    const provider = providers[0];
    assert.ok(provider);
    provider.resolveWebviewView({
      webview: {
        cspSource: "vscode-webview://test",
        html: "",
        asWebviewUri: (resource: vscode.Uri) => resource,
        onDidReceiveMessage: received.event,
        postMessage: async (message: { type: string }) => {
          posted.push(message);
          return true;
        }
      },
      onDidDispose: disposed.event
    } as unknown as vscode.WebviewView,
    {} as vscode.WebviewViewResolveContext,
    {} as vscode.CancellationToken);
    received.fire({ type: "ready" });
    await commands.run(commandIds.newSession);
    ptys.ptys[0]?.emitExit({ exitCode: 0 });

    assert.ok(posted.some((message) => message.type === "sessionRemoved"));
    await deactivate();
  });

  it("resumes the received host signal after bounded owned-session cleanup", async () => {
    const commands = new CommandRegistry();
    const ptys = new FakeManagedPtyFactory();
    const lifecycle = new LifecycleSignals();
    const roots = [folder("alpha", "file:///projects/alpha", 0)];
    const context = {
      extensionUri: vscode.Uri.file("C:/extensions/claude-workspaces"),
      subscriptions: [],
      workspaceState: { get: () => undefined, update: async () => undefined }
    } as unknown as vscode.ExtensionContext;
    await activateWithDependencies(context, {
      commands,
      workspace: {
        workspaceFile: uri("file:///projects/group.code-workspace"),
        workspaceFolders: roots,
        onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined })
      },
      views: { registerWebviewViewProvider: () => ({ dispose: () => undefined }) },
      setup: {
        ensureConfigured: async () => ({
          schemaVersion: 1 as const,
          configuredRoots: [roots[0]!.uri.toString(true)],
          importsByRoot: { [roots[0]!.uri.toString(true)]: [] }
        }),
        configure: async () => undefined
      },
      logger: logger(),
      ptyFactory: ptys,
      availability: {
        timeoutMs: 1,
        maxConcurrency: 1,
        maxOutstandingProbes: 1,
        totalTimeoutMs: 100,
        isAvailable: async () => true
      },
      lifecycle
    } as unknown as ExtensionActivationDependencies);
    await commands.run(commandIds.newSession);

    let started!:()=>void;
    const terminationStarted=new Promise<void>(resolve=>{started=resolve;});
    let terminationAttempts = 0;
    let releaseTermination: (() => void) | undefined;
    ptys.ptys[0]!.terminate = () => new Promise<void>((resolve) => {
      terminationAttempts += 1;
      started();
      releaseTermination = () => {
        ptys.ptys[0]!.terminated = true;
        resolve();
      };
    });
    const reemitted = lifecycle.waitForReemit();
    lifecycle.fire("SIGTERM");
    await terminationStarted;
    assert.equal(terminationAttempts, 1);
    assert.equal(ptys.ptys[0]?.terminated, false);
    assert.deepEqual(lifecycle.reemitted, []);
    releaseTermination?.();
    await reemitted;

    assert.equal(ptys.ptys[0]?.terminated, true);
    assert.deepEqual(lifecycle.reemitted, ["SIGTERM"]);
    await deactivate();
  });

  it("re-emits the host signal when bounded cleanup does not settle", async () => {
    const commands = new CommandRegistry();
    const ptys = new FakeManagedPtyFactory();
    const lifecycle = new LifecycleSignals();
    const roots = [folder("alpha", "file:///projects/alpha", 0)];
    const context = {
      extensionUri: vscode.Uri.file("C:/extensions/claude-workspaces"),
      subscriptions: [],
      workspaceState: { get: () => undefined, update: async () => undefined }
    } as unknown as vscode.ExtensionContext;
    await activateWithDependencies(context, {
      commands,
      workspace: {
        workspaceFile: uri("file:///projects/group.code-workspace"),
        workspaceFolders: roots,
        onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined })
      },
      views: { registerWebviewViewProvider: () => ({ dispose: () => undefined }) },
      setup: {
        ensureConfigured: async () => ({
          schemaVersion: 1 as const,
          configuredRoots: [roots[0]!.uri.toString(true)],
          importsByRoot: { [roots[0]!.uri.toString(true)]: [] }
        }),
        configure: async () => undefined
      },
      logger: logger(),
      ptyFactory: ptys,
      availability: {
        timeoutMs: 1,
        maxConcurrency: 1,
        maxOutstandingProbes: 1,
        totalTimeoutMs: 100,
        isAvailable: async () => true
      },
      lifecycle
    } as unknown as ExtensionActivationDependencies);
    await commands.run(commandIds.newSession);

    ptys.ptys[0]!.terminate = () => new Promise<void>(() => undefined);
    lifecycle.fire("SIGINT");
    lifecycle.expireTimeout();

    assert.deepEqual(lifecycle.reemitted, ["SIGINT"]);
    void deactivate();
  });
});
