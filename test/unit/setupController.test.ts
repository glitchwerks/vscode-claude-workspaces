import assert from "node:assert/strict";

import { ConfigurationStore } from "../../src/config/configurationStore";
import { SetupController, type WorkspaceSetupEditor } from "../../src/config/setupController";
import type { WorkspaceConfig } from "../../src/config/workspaceConfig";
import { InMemoryMemento } from "../support/inMemoryMemento";

type SaveConfig = (value: WorkspaceConfig) => Promise<WorkspaceConfig>;

/** Editor double that records each draft it is offered and answers from a script. */
class RecordingEditor implements WorkspaceSetupEditor {
  edits = 0;
  readonly drafts: WorkspaceConfig[] = [];

  /** @param respond - Returns the config to save, or undefined to dismiss the editor. */
  constructor(
    private readonly respond: (draft: WorkspaceConfig, save: SaveConfig) => Promise<WorkspaceConfig | undefined> =
      (draft, save) => save(draft)
  ) {}

  async edit(_roots: readonly unknown[], current: WorkspaceConfig, save: SaveConfig): Promise<WorkspaceConfig | undefined> {
    this.edits += 1;
    this.drafts.push(current);
    return this.respond(current, save);
  }
}

const roots = [
  { id: "file:///alpha", label: "alpha" },
  { id: "file:///beta", label: "beta" }
];

describe("SetupController", () => {
  it("asks before using a suggested default import from interrupted legacy setup", async () => {
    const ids = roots.map(({ id }) => id);
    const legacy = {
      schemaVersion: 2 as const, configuredRoots: ids, autoDefaultRootImport: true,
      importsByRoot: Object.fromEntries(ids.map((id) => [id, []]))
    };
    const state = new InMemoryMemento(legacy);
    await state.update("claudeWorkspaces.setupPending", true);
    let edits = 0;
    const controller = new SetupController(new ConfigurationStore(state, () => undefined), {
      async edit(_roots, draft, save) {
        assert.equal(draft.autoDefaultRootImport, true);
        return ++edits <= 2 ? undefined : save(draft);
      }
    });
    assert.equal((await controller.ensureConfigured(roots)).autoDefaultRootImport, false);
    assert.deepEqual(state.storedValue(), legacy);
    assert.equal((await controller.ensureConfigured(roots)).autoDefaultRootImport, false);
    assert.equal(edits, 1);
    const cancelled = await Promise.all([controller.configure(roots), controller.ensureConfigured(roots)]);
    assert.ok(cancelled.every((config) => !config.autoDefaultRootImport));
    assert.equal((await controller.configure(roots)).autoDefaultRootImport, true);
    assert.equal((await controller.ensureConfigured(roots)).autoDefaultRootImport, true);
    assert.equal(edits, 3);
  });

  it("keeps saved imports through legacy pending setup and transient folder changes", async () => {
    const [alpha, beta] = roots.map(({ id }) => id);
    const saved = {
      schemaVersion: 2 as const, configuredRoots: [alpha!, beta!], defaultRootOverride: beta!,
      autoDefaultRootImport: true, sharedImportRootIds: [beta!],
      importsByRoot: { [alpha!]: [beta!], [beta!]: [] }
    };
    const state = new InMemoryMemento(saved);
    await state.update("claudeWorkspaces.setupPending", true);
    const controller = new SetupController(new ConfigurationStore(state, () => undefined), {
      edit: async () => undefined
    });
    await controller.ensureConfigured(roots.slice(0, 1));
    assert.deepEqual(await controller.ensureConfigured(roots), saved);
    await controller.configure(roots);
    assert.deepEqual(await controller.ensureConfigured(roots), saved);
  });

  it("opens a requested editor after a background load and preserves saved choices on cancel", async () => {
    const store = new ConfigurationStore(new InMemoryMemento(), () => undefined);
    const ids = roots.map(({ id }) => id);
    const saved = {
      schemaVersion: 2 as const,
      configuredRoots: ids,
      defaultRootOverride: ids[0]!,
      autoDefaultRootImport: true,
      sharedImportRootIds: [ids[1]!],
      importsByRoot: { [ids[0]!]: [ids[1]!], [ids[1]!]: [] }
    };
    await store.save(saved);
    let edits = 0;
    const controller = new SetupController(store, {
      async edit(_roots, current, save) {
        edits++;
        assert.deepEqual(current, saved);
        await assert.rejects(save({ ...current, configuredRoots: [...ids].reverse() }), /current workspace folders/);
        return undefined;
      }
    });
    const [background, one, two] = await Promise.all([
      controller.ensureConfigured(roots),
      controller.configure(roots),
      controller.configure(roots)
    ]);
    assert.deepEqual([background, one, two], [saved, saved, saved]);
    assert.equal(edits, 1);
    const added = await controller.ensureConfigured([...roots, { id: "file:///docs", label: "docs" }]);
    assert.deepEqual(added.sharedImportRootIds, saved.sharedImportRootIds);
    assert.equal(edits, 1);
  });

  it("opens setup on first activation", async () => {
    const editor = new RecordingEditor();
    const controller = new SetupController(
      new ConfigurationStore(new InMemoryMemento(), () => undefined),
      editor
    );

    await controller.ensureConfigured(roots);

    assert.equal(editor.edits, 1);
    assert.deepEqual(editor.drafts[0]?.configuredRoots, ["file:///alpha", "file:///beta"]);
  });

  it("does not reopen setup when roots are unchanged", async () => {
    const editor = new RecordingEditor();
    const controller = new SetupController(
      new ConfigurationStore(new InMemoryMemento(), () => undefined),
      editor
    );

    await controller.ensureConfigured(roots);
    await controller.ensureConfigured(roots);

    assert.equal(editor.edits, 1);
  });

  it("serializes setup so a second request waits for the open editor", async () => {
    const memento = new InMemoryMemento();
    let releaseFirst: () => void = () => undefined;
    let firstStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => { firstStarted = resolve; });
    const editor = new RecordingEditor(async (draft, save) => {
      if (editor.edits === 1) {
        firstStarted();
        await new Promise<void>((resolve) => { releaseFirst = resolve; });
      }
      return save(draft);
    });
    const controller = new SetupController(new ConfigurationStore(memento, () => undefined), editor);

    const firstSetup = controller.ensureConfigured(roots);
    await started;

    const secondSetup = controller.ensureConfigured([...roots].reverse());
    await new Promise<void>((resolve) => setImmediate(resolve));
    const editsBeforeRelease = editor.edits;

    releaseFirst();
    await Promise.all([firstSetup, secondSetup]);

    assert.equal(editsBeforeRelease, 1);
    // Folder-order changes alone never reopen setup, so the first save stays authoritative.
    assert.equal(editor.edits, 1);
    assert.deepEqual(memento.storedValue(), {
      schemaVersion: 2,
      autoDefaultRootImport: true,
      configuredRoots: ["file:///alpha", "file:///beta"],
      importsByRoot: { "file:///alpha": [], "file:///beta": [] }
    });
  });

  it("saves safe defaults when automatic setup is dismissed", async () => {
    const memento = new InMemoryMemento();
    const controller = new SetupController(
      new ConfigurationStore(memento, () => undefined),
      new RecordingEditor(async () => undefined)
    );

    const config = await controller.ensureConfigured(roots);

    assert.deepEqual(config, {
      schemaVersion: 2,
      autoDefaultRootImport: false,
      configuredRoots: ["file:///alpha", "file:///beta"],
      importsByRoot: { "file:///alpha": [], "file:///beta": [] }
    });
    assert.deepEqual(memento.storedValue(), config);
  });

  it("preserves saved configuration when explicit setup is dismissed", async () => {
    const savedConfig = {
      schemaVersion: 2 as const,
      autoDefaultRootImport: false,
      configuredRoots: ["file:///alpha", "file:///beta"],
      defaultRootOverride: "file:///beta",
      importsByRoot: {
        "file:///alpha": ["file:///beta"],
        "file:///beta": []
      }
    };
    const memento = new InMemoryMemento(savedConfig);
    const controller = new SetupController(
      new ConfigurationStore(memento, () => undefined),
      new RecordingEditor(async () => undefined)
    );

    const config = await controller.configure(roots);

    assert.deepEqual(config, savedConfig);
    assert.deepEqual(memento.storedValue(), savedConfig);
  });

  it("offers saved choices that remain eligible after roots change", async () => {
    const savedConfig = {
      schemaVersion: 2 as const,
      autoDefaultRootImport: false,
      configuredRoots: ["file:///alpha", "file:///beta", "file:///gamma"],
      defaultRootOverride: "file:///gamma",
      importsByRoot: {
        "file:///alpha": ["file:///beta", "file:///gamma"],
        "file:///beta": ["file:///gamma"],
        "file:///gamma": []
      }
    };
    const editor = new RecordingEditor(async () => undefined);
    const controller = new SetupController(
      new ConfigurationStore(new InMemoryMemento(savedConfig), () => undefined),
      editor
    );

    await controller.configure([...roots].reverse());

    assert.equal(editor.drafts[0]?.defaultRootOverride, undefined);
    assert.deepEqual(editor.drafts[0]?.importsByRoot["file:///alpha"], ["file:///beta"]);
  });

  it("reopens setup after an editor failure interrupts first activation", async () => {
    const memento = new InMemoryMemento();
    const failingController = new SetupController(
      new ConfigurationStore(memento, () => undefined),
      new RecordingEditor(async () => { throw new Error("editor failed"); })
    );

    await assert.rejects(failingController.ensureConfigured(roots), /editor failed/);

    const retryEditor = new RecordingEditor();
    await new SetupController(new ConfigurationStore(memento, () => undefined), retryEditor)
      .ensureConfigured(roots);

    assert.equal(retryEditor.edits, 1);
  });

  it("rejects drafts that do not match the current folders without saving them", async () => {
    const memento = new InMemoryMemento();
    const controller = new SetupController(
      new ConfigurationStore(memento, () => undefined),
      new RecordingEditor((draft, save) => save({ ...draft, configuredRoots: ["file:///missing"] }))
    );

    await assert.rejects(controller.configure(roots), /current workspace folders/);
    assert.deepEqual((memento.storedValue() as WorkspaceConfig).configuredRoots, roots.map(({ id }) => id));
  });

  it("does not mutate current configuration while saving a replacement", async () => {
    const currentConfig = Object.freeze({
      schemaVersion: 2 as const,
      autoDefaultRootImport: false,
      configuredRoots: Object.freeze(["file:///alpha", "file:///beta"]),
      importsByRoot: Object.freeze({
        "file:///alpha": Object.freeze(["file:///beta"]),
        "file:///beta": Object.freeze([])
      })
    });
    const memento = new InMemoryMemento(currentConfig);
    const controller = new SetupController(
      new ConfigurationStore(memento, () => undefined),
      new RecordingEditor((draft, save) => save({
        ...draft,
        defaultRootOverride: "file:///beta",
        importsByRoot: { "file:///alpha": [], "file:///beta": [] }
      }))
    );

    const loaded = await controller.ensureConfigured(roots);
    const replacement = await controller.configure(roots);

    assert.notStrictEqual(loaded, currentConfig);
    assert.deepEqual(currentConfig, {
      schemaVersion: 2,
      autoDefaultRootImport: false,
      configuredRoots: ["file:///alpha", "file:///beta"],
      importsByRoot: {
        "file:///alpha": ["file:///beta"],
        "file:///beta": []
      }
    });
    assert.deepEqual(replacement, {
      schemaVersion: 2,
      autoDefaultRootImport: false,
      configuredRoots: ["file:///alpha", "file:///beta"],
      defaultRootOverride: "file:///beta",
      importsByRoot: {
        "file:///alpha": [],
        "file:///beta": []
      }
    });
    assert.deepEqual(memento.storedValue(), replacement);
  });
});
