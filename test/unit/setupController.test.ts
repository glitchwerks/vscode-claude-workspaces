import assert from "node:assert/strict";

import { ConfigurationStore } from "../../src/config/configurationStore";
import { SetupController } from "../../src/config/setupController";
import { InMemoryMemento } from "../support/inMemoryMemento";

class RecordingPicker {
  async chooseDefaultRootImport(initialSelection: boolean): Promise<boolean> {
    return initialSelection;
  }
  defaultSelections = 0;
  importSelections = 0;
  readonly defaultInitialSelections: Array<string | null | undefined> = [];
  readonly importInitialSelections: Array<readonly string[] | undefined> = [];
  readonly defaultChoices: Array<string | null | undefined>;
  readonly importChoices: Array<readonly string[] | undefined>;

  constructor(
    defaultChoices: Array<string | null | undefined> = [null],
    importChoices: Array<readonly string[] | undefined> = []
  ) {
    this.defaultChoices = defaultChoices;
    this.importChoices = importChoices;
  }

  async chooseDefaultRoot(
    _roots?: readonly unknown[],
    initialSelection?: string | null
  ): Promise<string | null | undefined> {
    this.defaultSelections += 1;
    this.defaultInitialSelections.push(initialSelection);
    return this.defaultChoices.shift();
  }

  async chooseImports(
    _source?: unknown,
    _targets?: readonly unknown[],
    initialSelection?: readonly string[]
  ): Promise<readonly string[] | undefined> {
    this.importSelections += 1;
    this.importInitialSelections.push(initialSelection);
    return this.importChoices.length === 0 ? [] : this.importChoices.shift();
  }
}

class DeferredPicker {
  async chooseDefaultRootImport(initialSelection: boolean): Promise<boolean> {
    return initialSelection;
  }
  defaultSelections = 0;
  private releaseFirstSelection: (() => void) | undefined;
  private resolveFirstSelection: (value: null) => void = () => undefined;
  readonly firstSelectionStarted = new Promise<void>((resolve) => {
    this.releaseFirstSelection = resolve;
  });
  private readonly firstSelection = new Promise<null>((resolve) => {
    this.resolveFirstSelection = resolve;
  });

  async chooseDefaultRoot(): Promise<null> {
    this.defaultSelections += 1;
    if (this.defaultSelections === 1) {
      this.releaseFirstSelection?.();
      return this.firstSelection;
    }
    return null;
  }

  async chooseImports(): Promise<readonly string[]> {
    return [];
  }

  release(): void {
    this.resolveFirstSelection(null);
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
    const picker = new RecordingPicker();
    const controller = new SetupController(
      new ConfigurationStore(new InMemoryMemento(), () => undefined),
      picker
    );

    await controller.ensureConfigured(roots);

    assert.equal(picker.defaultSelections, 1);
    assert.equal(picker.importSelections, 2);
    assert.deepEqual(picker.defaultInitialSelections, [null]);
    assert.deepEqual(picker.importInitialSelections, [[], []]);
  });

  it("does not reopen setup when roots are unchanged", async () => {
    const picker = new RecordingPicker([null]);
    const controller = new SetupController(
      new ConfigurationStore(new InMemoryMemento(), () => undefined),
      picker
    );

    await controller.ensureConfigured(roots);
    await controller.ensureConfigured(roots);

    assert.equal(picker.defaultSelections, 1);
    assert.equal(picker.importSelections, 2);
  });

  it("reopens setup when root order changes", async () => {
    const picker = new RecordingPicker([null, null]);
    const controller = new SetupController(
      new ConfigurationStore(new InMemoryMemento(), () => undefined),
      picker
    );

    await controller.ensureConfigured(roots);
    await controller.ensureConfigured([...roots].reverse());

    assert.equal(picker.defaultSelections, 2);
    assert.equal(picker.importSelections, 4);
  });

  it("serializes setup so the newest root snapshot remains persisted", async () => {
    const memento = new InMemoryMemento();
    const picker = new DeferredPicker();
    const controller = new SetupController(
      new ConfigurationStore(memento, () => undefined),
      picker
    );

    const firstSetup = controller.ensureConfigured(roots);
    await picker.firstSelectionStarted;

    const reversedRoots = [...roots].reverse();
    const secondSetup = controller.ensureConfigured(reversedRoots);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const selectionsBeforeRelease = picker.defaultSelections;

    picker.release();
    await Promise.all([firstSetup, secondSetup]);

    assert.equal(selectionsBeforeRelease, 1);
    assert.deepEqual(memento.storedValue(), {
      schemaVersion: 2,
      autoDefaultRootImport: true,
      configuredRoots: ["file:///beta", "file:///alpha"],
      importsByRoot: { "file:///beta": [], "file:///alpha": [] }
    });
  });

  it("saves safe defaults when automatic setup is dismissed", async () => {
    const memento = new InMemoryMemento();
    const controller = new SetupController(
      new ConfigurationStore(memento, () => undefined),
      new RecordingPicker([undefined])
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

  it("saves safe defaults when automatic setup is dismissed during imports", async () => {
    const memento = new InMemoryMemento();
    const controller = new SetupController(
      new ConfigurationStore(memento, () => undefined),
      new RecordingPicker([null], [undefined])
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

  it("preserves saved configuration when explicit setup is dismissed during imports", async () => {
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
      new RecordingPicker([null], [undefined])
    );

    const config = await controller.configure(roots);

    assert.deepEqual(config, savedConfig);
    assert.deepEqual(memento.storedValue(), savedConfig);
  });

  it("preserves saved configuration when explicit setup is dismissed before imports", async () => {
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
      new RecordingPicker([undefined])
    );

    const config = await controller.configure(roots);

    assert.deepEqual(config, savedConfig);
    assert.deepEqual(memento.storedValue(), savedConfig);
  });

  it("preselects the saved default root and directed imports during explicit setup", async () => {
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
    const picker = new RecordingPicker(["file:///beta"], [["file:///beta"], []]);
    const controller = new SetupController(
      new ConfigurationStore(new InMemoryMemento(savedConfig), () => undefined),
      picker
    );

    await controller.configure(roots);

    assert.deepEqual(picker.defaultInitialSelections, ["file:///beta"]);
    assert.deepEqual(picker.importInitialSelections, [["file:///beta"], []]);
  });

  it("preselects only saved selections that remain eligible after roots change", async () => {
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
    const picker = new RecordingPicker([null], [[], []]);
    const controller = new SetupController(
      new ConfigurationStore(new InMemoryMemento(savedConfig), () => undefined),
      picker
    );

    await controller.configure([...roots].reverse());

    assert.deepEqual(picker.defaultInitialSelections, [null]);
    assert.deepEqual(picker.importInitialSelections, [[], ["file:///beta"]]);
  });

  it("reopens setup after a picker failure interrupts first activation", async () => {
    const memento = new InMemoryMemento();
    const failingController = new SetupController(
      new ConfigurationStore(memento, () => undefined),
      {
        chooseDefaultRootImport: async (value) => value,
        chooseDefaultRoot: async () => {
          throw new Error("picker failed");
        },
        chooseImports: async () => []
      }
    );

    await assert.rejects(
      failingController.ensureConfigured(roots),
      /picker failed/
    );

    const retryPicker = new RecordingPicker();
    const retryController = new SetupController(
      new ConfigurationStore(memento, () => undefined),
      retryPicker
    );
    await retryController.ensureConfigured(roots);

    assert.equal(retryPicker.defaultSelections, 1);
    assert.equal(retryPicker.importSelections, 2);
  });

  it("rejects unavailable roots and self-imports without saving them", async () => {
    const unknownRootController = new SetupController(
      new ConfigurationStore(new InMemoryMemento(), () => undefined),
      new RecordingPicker(["file:///missing"])
    );
    const selfImportController = new SetupController(
      new ConfigurationStore(new InMemoryMemento(), () => undefined),
      new RecordingPicker([null], [["file:///alpha"]])
    );

    await assert.rejects(
      unknownRootController.configure(roots),
      /selected default root is not in this workspace/
    );
    await assert.rejects(
      selfImportController.configure(roots),
      /Directed imports must target another workspace root/
    );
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
      new RecordingPicker(["file:///beta"], [[], []])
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
