import { automaticImportIds, type WorkspaceConfig } from "../../config/workspaceConfig";
import type { WebviewMessage, WorkspaceConfigurationMessage } from "../protocol";

type OpenMessage = Extract<WorkspaceConfigurationMessage, { type: "workspaceConfigurationOpen" }>;

/** Renders a workspace draft. The host owns persistence and acknowledges saves. */
export function createWorkspaceConfigurationView(
  document: Document,
  postMessage: (message: WebviewMessage) => void
): { handleMessage(message: WorkspaceConfigurationMessage): void } {
  let active: ReturnType<typeof openConfiguration> | undefined;
  return {
    handleMessage(message) {
      if (message.type === "workspaceConfigurationOpen") {
        if (active?.requestId !== message.requestId) {
          active?.close();
          active = openConfiguration(document, message, postMessage);
        }
      } else if (active?.requestId === message.requestId) {
        if (message.type === "workspaceConfigurationError") {
          active.showError();
        } else {
          active.close();
          active = undefined;
        }
      }
    }
  };
}

function openConfiguration(document: Document, { requestId, roots, config }: OpenMessage,
  postMessage: (message: WebviewMessage) => void) {
  function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (text !== undefined) {
      node.textContent = text;
    }
    return node;
  }

  function button(text: string, action: string, callback: () => void): HTMLButtonElement {
    const node = element("button", text);
    node.type = "button";
    node.dataset.action = action;
    node.addEventListener("click", callback);
    return node;
  }

  function checkbox(text: string, checked: boolean): { label: HTMLLabelElement; input: HTMLInputElement } {
    const label = element("label");
    const input = element("input");
    input.type = "checkbox";
    input.checked = checked;
    label.append(input, element("span", text));
    return { label, input };
  }

  const previousFocus = document.activeElement;
  const shared = new Set(config.sharedImportRootIds);
  const manual = new Map(roots.map(({ id }) => [id, new Set(config.importsByRoot[id])]));
  const dialog = element("dialog");
  dialog.className = "workspace-configuration";
  dialog.setAttribute("aria-labelledby", "workspace-configuration-title");

  const form = element("form");
  const header = element("header");
  const title = element("h2", "Configure Workspace");
  title.id = "workspace-configuration-title";
  const cancel = () => postMessage({ type: "workspaceConfigurationCancel", requestId });
  const dismiss = button("×", "dismiss", cancel);
  dismiss.setAttribute("aria-label", "Close workspace configuration");
  header.append(title, dismiss);

  const defaults = element("div");
  defaults.className = "workspace-configuration-defaults";
  const defaultLabel = element("label", "Default folder");
  const defaultFolder = element("select");
  const firstRoot = element("option", "First workspace folder");
  firstRoot.value = "";
  defaultFolder.append(firstRoot);
  for (const root of roots) {
    const option = element("option", root.label);
    option.value = root.id;
    option.title = root.id;
    defaultFolder.append(option);
  }
  defaultFolder.value = config.defaultRootOverride ?? "";
  defaultLabel.append(defaultFolder);
  const autoDefault = checkbox("Automatically include the default folder", config.autoDefaultRootImport);
  autoDefault.label.title = "If the configured default is unavailable at launch, the first available workspace folder is used.";
  defaults.append(defaultLabel, autoDefault.label);

  const columns = element("div");
  columns.className = "workspace-configuration-columns";
  const include = element("details");
  include.open = true;
  const includeTitle = element("summary", "Include in every other folder");
  const count = element("p");
  count.setAttribute("aria-live", "polite");
  const search = element("input");
  search.type = "search";
  search.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
    }
  });
  search.placeholder = "Find a folder…";
  search.setAttribute("aria-label", "Find a folder to include");
  const sharedList = element("div");
  sharedList.className = "workspace-configuration-checklist";
  const noMatches = element("p", "No matching folders");
  include.append(includeTitle, count, search, sharedList);

  const sessions = element("section");
  sessions.setAttribute("aria-labelledby", "workspace-configuration-sessions");
  const sessionTitle = element("h3", "Session imports");
  sessionTitle.id = "workspace-configuration-sessions";
  const clearAll = button("Clear all folders’ imports", "clear-all-imports", () => {
    shared.clear();
    autoDefault.input.checked = false;
    for (const selected of manual.values()) {
      selected.clear();
    }
    updateSharedList();
    updateSessions();
  });
  const sessionList = element("div");
  sessionList.className = "workspace-configuration-session-list";
  sessions.append(sessionTitle, clearAll, sessionList);
  columns.append(include, sessions);

  const sharedOptions = [...roots].sort((a, b) =>
    Number(shared.has(b.id)) - Number(shared.has(a.id)) || a.label.localeCompare(b.label)
  ).map((root) => {
    const option = checkbox(root.label, shared.has(root.id));
    option.label.title = root.id;
    option.input.dataset.sharedRoot = root.id;
    option.input.addEventListener("change", () => {
      setSelected(shared, root.id, option.input.checked);
      updateSharedList();
      updateSessions();
    });
    sharedList.append(option.label);
    return { root, ...option };
  });
  sharedList.append(noMatches);

  function updateSharedList(): void {
    const query = search.value.trim().toLocaleLowerCase();
    count.textContent = `${shared.size} of ${roots.length} folders included`;
    let hasMatches = false;
    for (const { root, label, input } of sharedOptions) {
      label.hidden = !root.label.toLocaleLowerCase().includes(query) && !root.id.toLocaleLowerCase().includes(query);
      hasMatches ||= !label.hidden;
      input.checked = shared.has(root.id);
    }
    noMatches.hidden = hasMatches;
  }

  const sessionRows = roots.map((root) => {
    const selected = manual.get(root.id)!;
    const row = element("details");
    row.dataset.sessionRoot = root.id;
    const summary = element("summary");
    const name = element("strong", root.label);
    name.title = root.id;
    const counts = element("span");
    summary.append(name, counts);
    const imports = element("div");
    imports.className = "workspace-configuration-checklist";
    const clear = button("Clear imports", "clear-imports", () => {
      selected.clear();
      renderImports();
    });
    clear.setAttribute("aria-label", `Clear imports for ${root.label}`);
    row.append(summary, clear, imports);
    sessionList.append(row);

    function automatic(): Set<string> {
      return new Set(automaticImportIds([...shared], root.id, autoDefault.input.checked
        ? defaultFolder.value || roots[0]?.id
        : undefined));
    }

    function updateCount(): void {
      const automaticCount = automatic().size;
      const manualCount = selected.size;
      counts.textContent = [
        ...(automaticCount ? [`${automaticCount} automatic`] : []),
        ...(manualCount ? [`${manualCount} manual`] : [])
      ].join(", ") || "No imports";
      clear.disabled = manualCount === 0;
    }

    function renderImports(): void {
      updateCount();
      const inherited = automatic();
      const targets = roots.filter(({ id }) => id !== root.id).sort((a, b) =>
        Number(inherited.has(b.id)) - Number(inherited.has(a.id)) ||
        Number(selected.has(b.id)) - Number(selected.has(a.id)) ||
        a.label.localeCompare(b.label));
      const options = targets.map((target) => {
        const isAutomatic = inherited.has(target.id);
        const isManual = selected.has(target.id);
        const option = checkbox(target.label, isAutomatic || isManual);
        option.label.title = target.id;
        option.input.dataset.importRoot = target.id;
        option.input.disabled = isAutomatic;
        const origin = element("small", isAutomatic
          ? (isManual ? "Automatic + manual" : "Automatic")
          : (isManual ? "Manual" : ""));
        option.label.append(origin);
        option.input.addEventListener("change", () => {
          setSelected(selected, target.id, option.input.checked);
          origin.textContent = option.input.checked ? "Manual" : "";
          updateCount();
        });
        return option.label;
      });
      imports.replaceChildren(...(options.length ? options : [element("p", "No other folders")]));
    }

    row.addEventListener("toggle", () => {
      if (!row.open) {
        imports.replaceChildren();
      }
    });
    // Opening renders once from the summary click (which runs before the details element
    // actually opens); the toggle listener only clears the list when the row closes.
    summary.addEventListener("click", () => {
      if (!row.open) {
        renderImports();
      }
    });
    return { update: () => { if (row.open) { renderImports(); } else { updateCount(); } } };
  });

  function updateSessions(): void {
    for (const row of sessionRows) {
      row.update();
    }
  }

  defaultFolder.addEventListener("change", updateSessions);
  autoDefault.input.addEventListener("change", updateSessions);
  search.addEventListener("input", updateSharedList);
  updateSharedList();
  updateSessions();

  const body = element("div");
  body.className = "workspace-configuration-body";
  body.append(defaults, columns);
  const footer = element("footer");
  const error = element("p");
  error.setAttribute("role", "alert");
  error.hidden = true;
  const cancelButton = button("Cancel", "cancel", cancel);
  const saveButton = element("button", "Save changes");
  saveButton.type = "submit";
  footer.append(error, cancelButton, saveButton);
  form.append(header, body, footer);
  dialog.append(form);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (saveButton.disabled) {
      return;
    }
    error.hidden = true;
    saveButton.disabled = cancelButton.disabled = dismiss.disabled = true;
    body.inert = true;
    const draft: WorkspaceConfig = {
      schemaVersion: config.schemaVersion,
      configuredRoots: config.configuredRoots,
      autoDefaultRootImport: autoDefault.input.checked,
      ...(defaultFolder.value ? { defaultRootOverride: defaultFolder.value } : {}),
      sharedImportRootIds: [...shared],
      importsByRoot: Object.fromEntries([...manual].map(([id, selected]) => [id, [...selected]]))
    };
    postMessage({ type: "workspaceConfigurationSave", requestId, config: draft });
  });
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    if (!cancelButton.disabled) {
      cancel();
    }
  });
  document.body.append(dialog);
  if (typeof dialog.showModal === "function") {
    dialog.showModal();
  } else {
    dialog.open = true;
  }
  defaultFolder.focus();

  return {
    requestId,
    close() {
      dialog.remove();
      if (previousFocus instanceof document.defaultView!.HTMLElement && previousFocus.isConnected) {
        previousFocus.focus();
      }
    },
    showError() {
      error.textContent = "Could not save workspace configuration. Try again.";
      error.hidden = false;
      saveButton.disabled = cancelButton.disabled = dismiss.disabled = false;
      body.inert = false;
      saveButton.focus();
    }
  };
}

function setSelected(selection: Set<string>, id: string, checked: boolean): void {
  if (checked) {
    selection.add(id);
  } else {
    selection.delete(id);
  }
}
