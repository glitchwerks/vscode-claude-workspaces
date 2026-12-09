import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createSafeConfig, parseWorkspaceConfig, reconcileConfig } from "../../src/config/workspaceConfig";
import { createWorkspaceConfigurationView } from "../../src/panel/webview/workspaceConfiguration";
import type { WebviewMessage } from "../../src/panel/protocol";

const roots = ["frontend", "backend", "docs", "shared", ...Array.from({ length: 20 }, (_, i) => "folder-" + i)]
  .map((id) => ({ id, label: id }));
const ids = roots.map(({ id }) => id);
const config = {
  ...createSafeConfig(ids),
  autoDefaultRootImport: true,
  defaultRootOverride: "frontend",
  sharedImportRootIds: ["docs"],
  importsByRoot: { ...createSafeConfig(ids).importsByRoot, frontend: ["backend"], backend: ["docs"] }
};

describe("Workspace configuration", () => {
  it("keeps valid shared targets when roots change and rejects invalid saved targets", () => {
    assert.deepEqual(parseWorkspaceConfig(config), config);
    assert.equal(parseWorkspaceConfig({ ...config, sharedImportRootIds: ["missing"] }), undefined);
    const reconciled = reconcileConfig(config, ["frontend", "docs", "new"]);
    assert.deepEqual(reconciled.sharedImportRootIds, ["docs"]);
    assert.deepEqual(reconciled.importsByRoot, { frontend: [], docs: [], new: [] });
  });

  function open() {
    const dom = new JSDOM('<button id="launcher">Configure Workspace</button>');
    const doc = dom.window.document;
    const messages: WebviewMessage[] = [];
    const view = createWorkspaceConfigurationView(doc, (message) => messages.push(message));
    view.handleMessage({ type: "workspaceConfigurationOpen", requestId: "request", roots, config });
    return { dom, doc, messages, view };
  }

  it("filters 24 folders and saves a single edit without losing other selections", () => {
    const { dom, doc, messages } = open();
    const search = doc.querySelector<HTMLInputElement>('input[type="search"]')!;
    search.value = "shared";
    search.dispatchEvent(new dom.window.Event("input"));
    const shared = doc.querySelector<HTMLInputElement>('[data-shared-root="shared"]')!;
    assert.equal(shared.closest("label")?.hidden, false);
    shared.click();
    const frontend = doc.querySelector<HTMLDetailsElement>('[data-session-root="frontend"]')!;
    frontend.querySelector("summary")!.click();
    assert.match(frontend.textContent!, /2 automatic/);
    assert.doesNotMatch(frontend.textContent!, /3 automatic/);
    assert.equal(frontend.querySelector<HTMLInputElement>('[data-import-root="docs"]')!.disabled, true);
    frontend.querySelector<HTMLInputElement>('[data-import-root="backend"]')!.click();
    doc.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    const save = messages[0];
    assert.equal(save?.type, "workspaceConfigurationSave");
    assert.deepEqual(save.config.sharedImportRootIds, ["docs", "shared"]);
    assert.deepEqual(save.config.importsByRoot.frontend, []);
    assert.deepEqual(save.config.importsByRoot.backend, ["docs"]);
    assert.equal(doc.querySelectorAll("details[data-session-root][open]").length, 1);
    dom.window.close();
  });

  it("stages both clear actions and sends cancel without saving", () => {
    const { dom, doc, messages } = open();
    const frontend = doc.querySelector<HTMLDetailsElement>('[data-session-root="frontend"]')!;
    frontend.querySelector("summary")!.click();
    frontend.querySelector<HTMLButtonElement>('[data-action="clear-imports"]')!.click();
    assert.match(frontend.textContent!, /1 automatic/);
    assert.doesNotMatch(frontend.textContent!, /1 manual/);
    doc.querySelector<HTMLButtonElement>('[data-action="clear-all-imports"]')!.click();
    assert.match(frontend.textContent!, /No imports/);
    assert.equal(doc.querySelector<HTMLInputElement>('[data-shared-root="docs"]')!.checked, false);
    const search = doc.querySelector<HTMLInputElement>('input[type="search"]')!;
    const enter = new dom.window.KeyboardEvent("keydown", { key: "Enter", cancelable: true });
    search.dispatchEvent(enter);
    assert.equal(enter.defaultPrevented, true);
    doc.querySelector<HTMLButtonElement>('[data-action="cancel"]')!.click();
    assert.deepEqual(messages, [{ type: "workspaceConfigurationCancel", requestId: "request" }]);
    dom.window.close();
  });

  it("saves clear-all as no imports while preserving the default folder override", () => {
    const { dom, doc, messages } = open();
    doc.querySelector<HTMLButtonElement>('[data-action="clear-all-imports"]')!.click();
    doc.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    const save = messages[0];
    assert.equal(save?.type, "workspaceConfigurationSave");
    assert.equal(save.config.defaultRootOverride, "frontend");
    assert.equal(save.config.autoDefaultRootImport, false);
    assert.deepEqual(save.config.sharedImportRootIds, []);
    assert.deepEqual(Object.values(save.config.importsByRoot).flat(), []);
    dom.window.close();
  });
});
