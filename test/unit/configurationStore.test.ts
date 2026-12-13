import assert from "node:assert/strict";

import { ConfigurationStore } from "../../src/config/configurationStore";
import {
  createSafeConfig,
  parseWorkspaceConfig
} from "../../src/config/workspaceConfig";
import { InMemoryMemento } from "../support/inMemoryMemento";

const alpha = "file:///alpha";
const beta = "file:///beta";
const gamma = "file:///gamma";

function configuredState(): object {
  return {
    schemaVersion: 1,
    configuredRoots: [alpha, beta],
    defaultRootOverride: beta,
    importsByRoot: {
      [alpha]: [beta],
      [beta]: []
    }
  };
}

describe("ConfigurationStore", () => {
  it("restores the previous configuration when a write rejects after changing the memento cache", async () => {
    const previous = createSafeConfig([alpha, beta]);
    class RejectingMemento extends InMemoryMemento {
      rejectNextWrite = true;
      override async update(key: string, value: unknown): Promise<void> {
        await super.update(key, value);
        if (this.rejectNextWrite) {
          this.rejectNextWrite = false;
          throw new Error("Storage unavailable");
        }
      }
    }
    const state = new RejectingMemento(previous);
    const store = new ConfigurationStore(state, () => undefined);
    await assert.rejects(store.save({ ...previous, sharedImportRootIds: [beta] }), /Storage unavailable/);
    assert.deepEqual(state.storedValue(), previous);
    assert.deepEqual((await store.load([alpha, beta])).config, previous);
  });

  it("stores a configuration and completes setup in one workspace-state write", async () => {
    const keys: string[] = [];
    class RecordingMemento extends InMemoryMemento {
      override async update(key: string, value: unknown): Promise<void> {
        keys.push(key);
        return super.update(key, value);
      }
    }
    const state = new RecordingMemento();
    const store = new ConfigurationStore(state, () => undefined);
    await store.load([alpha, beta]);
    keys.length = 0;
    const draft = { ...createSafeConfig([alpha, beta]), sharedImportRootIds: [beta] };
    await store.save(draft);
    assert.deepEqual(keys, ["claudeWorkspaces.config"]);
    assert.deepEqual(await store.load([alpha, beta]), { config: draft, needsSetup: false });
  });

  it("creates initial defaults and requests setup when state is missing", async () => {
    const store = new ConfigurationStore(new InMemoryMemento(), () => undefined);

    const loaded = await store.load([alpha, beta]);

    assert.equal(loaded.needsSetup, true);
    assert.deepEqual(loaded.config, {
      schemaVersion: 2,
      autoDefaultRootImport: true,
      configuredRoots: [alpha, beta],
      importsByRoot: {
        [alpha]: [],
        [beta]: []
      }
    });
  });

  it("migrates valid schema-v1 state without requesting setup", async () => {
    const store = new ConfigurationStore(
      new InMemoryMemento(configuredState()),
      () => undefined
    );

    const loaded = await store.load([alpha, beta]);

    assert.equal(loaded.needsSetup, false);
    assert.deepEqual(loaded.config, { ...configuredState(), schemaVersion: 2, autoDefaultRootImport: false });
  });

  it("resets corrupt state, logs an error, and requests setup", async () => {
    const errors: string[] = [];
    const store = new ConfigurationStore(
      new InMemoryMemento({ schemaVersion: 99 }),
      (message) => errors.push(message)
    );

    const loaded = await store.load([alpha]);

    assert.equal(loaded.needsSetup, true);
    assert.deepEqual(loaded.config, createSafeConfig([alpha]));
    assert.deepEqual(errors, ["Discarded invalid Claude Workspaces configuration."]);
  });

  it("resets an out-of-set default override as corrupt state", async () => {
    const errors: string[] = [];
    const store = new ConfigurationStore(
      new InMemoryMemento({
        schemaVersion: 1,
        configuredRoots: [alpha],
        defaultRootOverride: beta,
        importsByRoot: { [alpha]: [] }
      }),
      (message) => errors.push(message)
    );

    const loaded = await store.load([alpha]);

    assert.equal(loaded.needsSetup, true);
    assert.deepEqual(loaded.config, createSafeConfig([alpha]));
    assert.deepEqual(errors, ["Discarded invalid Claude Workspaces configuration."]);
  });

  it("reconciles reordered, added, and removed roots while retaining directed edges", async () => {
    const store = new ConfigurationStore(
      new InMemoryMemento(configuredState()),
      () => undefined
    );

    const loaded = await store.load([beta, alpha, gamma]);

    assert.equal(loaded.needsSetup, true);
    assert.deepEqual(loaded.config, {
      schemaVersion: 2,
      autoDefaultRootImport: false,
      configuredRoots: [beta, alpha, gamma],
      defaultRootOverride: beta,
      importsByRoot: {
        [beta]: [],
        [alpha]: [beta],
        [gamma]: []
      }
    });

    const removed = await store.load([alpha]);
    assert.deepEqual(removed.config, {
      schemaVersion: 2,
      autoDefaultRootImport: false,
      configuredRoots: [alpha],
      importsByRoot: { [alpha]: [] }
    });
  });

  it("preserves asymmetric imports without creating reverse edges", async () => {
    const store = new ConfigurationStore(
      new InMemoryMemento(configuredState()),
      () => undefined
    );

    const loaded = await store.load([alpha, beta]);

    assert.deepEqual(loaded.config.importsByRoot[alpha], [beta]);
    assert.deepEqual(loaded.config.importsByRoot[beta], []);
  });

  it("rejects self-imports from persisted configuration", () => {
    assert.equal(
      parseWorkspaceConfig({
        schemaVersion: 1,
        configuredRoots: [alpha],
        importsByRoot: { [alpha]: [alpha] }
      }),
      undefined
    );
  });

  it("creates dismissal defaults with no override or directed imports", () => {
    assert.deepEqual(createSafeConfig([alpha, beta]), {
      schemaVersion: 2,
      autoDefaultRootImport: false,
      configuredRoots: [alpha, beta],
      importsByRoot: { [alpha]: [], [beta]: [] }
    });
  });
});
