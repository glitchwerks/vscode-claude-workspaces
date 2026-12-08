import type { RootId } from "../workspace/workspaceModel";
import type { ConfigurationStore, LoadedWorkspaceConfig } from "./configurationStore";
import { parseWorkspaceConfig, WORKSPACE_CONFIG_SCHEMA_VERSION, type WorkspaceConfig } from "./workspaceConfig";

/** The root information needed to label workspace setup choices. */
export interface WorkspaceSetupRoot {
  readonly id: RootId;
  readonly label: string;
}

/** Edits one configuration snapshot and keeps the dialog open if saving fails. */
export interface WorkspaceSetupEditor {
  edit(
    roots: readonly WorkspaceSetupRoot[],
    current: WorkspaceConfig,
    save: (value: WorkspaceConfig) => Promise<WorkspaceConfig>
  ): Promise<WorkspaceConfig | undefined>;
}

/** VS Code popup operations needed to collect workspace setup choices. */
export interface WorkspaceSetupPicker {
  /** Selects whether other roots automatically include the effective default root. */
  chooseDefaultRootImport(initialSelection: boolean): Promise<boolean | undefined>;
  /**
   * Lets the user select a default override, the first-root option, or dismiss.
   *
   * @param roots - Current roots available to configure.
   * @param initialSelection - The saved root id, or null for the first-root option.
   * @returns A root id, null for the first-root option, or undefined on dismissal.
   */
  chooseDefaultRoot(
    roots: readonly WorkspaceSetupRoot[],
    initialSelection: RootId | null
  ): Promise<RootId | null | undefined>;

  /**
   * Lets the user select directed import targets for one source root.
   *
   * @param source - The root that may import selected targets.
   * @param targets - All eligible cross-root targets.
   * @param initialSelection - Saved target identifiers that remain eligible.
   * @returns Selected root identifiers, or undefined on dismissal.
   */
  chooseImports(
    source: WorkspaceSetupRoot,
    targets: readonly WorkspaceSetupRoot[],
    initialSelection: readonly RootId[]
  ): Promise<readonly RootId[] | undefined>;
}

/** Opens and persists the workspace-local configuration popup when needed. */
export class SetupController {
  private operationTail: Promise<void> = Promise.resolve();
  private editorOperation: {
    rootIds: readonly RootId[];
    result: Promise<WorkspaceConfig>;
    explicit: boolean;
  } | undefined;
  private editingRoots: readonly RootId[] | undefined;
  private dismissedLegacyDefaultReview = false;

  /**
   * Creates the setup controller.
   *
   * @param store - Workspace-local configuration persistence.
   * @param picker - Adapter for editing the workspace configuration.
   */
  constructor(
    private readonly store: ConfigurationStore,
    private readonly picker: WorkspaceSetupPicker | WorkspaceSetupEditor
  ) {}

  /**
   * Loads configuration and opens setup only when no matching state exists.
   *
   * @param roots - Current workspace roots in workspace order.
   * @returns The loaded or newly saved configuration.
   */
  async ensureConfigured(
    roots: readonly WorkspaceSetupRoot[]
  ): Promise<WorkspaceConfig> {
    return this.runSetup(roots, false, async () => {
      const rootIds = roots.map(({ id }) => id);
      const loaded = await this.store.load(rootIds, !("edit" in this.picker));
      if (loaded.reviewLegacyDefaultImport && this.dismissedLegacyDefaultReview) {
        return { ...loaded.config, autoDefaultRootImport: false };
      }
      return loaded.needsSetup
        ? this.configureNow(roots, loaded.config, () => this.dismissSetup(rootIds, loaded))
        : loaded.config;
    });
  }

  /**
   * Opens the configuration popup and saves a new independent configuration.
   *
   * @param roots - Current workspace roots in workspace order.
   * @returns The saved configuration.
   * @throws Error when a picker response includes an unavailable or self root.
   */
  async configure(roots: readonly WorkspaceSetupRoot[]): Promise<WorkspaceConfig> {
    return this.runSetup(roots, true, async () => {
      const rootIds = roots.map(({ id }) => id);
      const useEditor = "edit" in this.picker;
      const loaded = await this.store.load(rootIds, !useEditor);
      return this.configureNow(roots, loaded.config, () => (useEditor && loaded.needsSetup)
        ? this.dismissSetup(rootIds, loaded)
        : Promise.resolve(loaded.config));
    });
  }

  private async dismissSetup(rootIds: readonly RootId[], loaded: LoadedWorkspaceConfig): Promise<WorkspaceConfig> {
    if (loaded.reviewLegacyDefaultImport) {
      this.dismissedLegacyDefaultReview = true;
      return { ...loaded.config, autoDefaultRootImport: false };
    }
    return this.store.reset(rootIds);
  }

  private async configureNow(
    roots: readonly WorkspaceSetupRoot[],
    current: WorkspaceConfig,
    onDismiss: () => Promise<WorkspaceConfig>
  ): Promise<WorkspaceConfig> {
    const rootIds = roots.map(({ id }) => id);
    if ("edit" in this.picker) {
      this.editingRoots = rootIds;
      try {
        const result = await this.picker.edit(roots, current, async (value) => {
          const config = parseWorkspaceConfig(value);
          if (config === undefined || !sameRoots(rootIds, config.configuredRoots)) {
            throw new Error("The configuration must match the current workspace folders.");
          }
          await this.store.save(config);
          return config;
        });
        return result ?? onDismiss();
      } finally {
        this.editingRoots = undefined;
      }
    }
    const knownRoots = new Set(rootIds);
    const defaultRootOverride = await this.picker.chooseDefaultRoot(
      roots,
      current.defaultRootOverride ?? null
    );
    if (defaultRootOverride === undefined) {
      return onDismiss();
    }
    if (defaultRootOverride !== null && !knownRoots.has(defaultRootOverride)) {
      throw new Error("The selected default root is not in this workspace.");
    }
    const autoDefaultRootImport = await this.picker.chooseDefaultRootImport(current.autoDefaultRootImport);
    if (autoDefaultRootImport === undefined) {
      return onDismiss();
    }

    const importsByRoot: Record<RootId, readonly RootId[]> = {};
    for (const source of roots) {
      const targets = roots.filter(({ id }) => id !== source.id);
      const selectedImports = await this.picker.chooseImports(
        source,
        targets,
        current.importsByRoot[source.id] ?? []
      );
      if (selectedImports === undefined) {
        return onDismiss();
      }
      validateImports(source.id, selectedImports, knownRoots);
      importsByRoot[source.id] = [...selectedImports];
    }

    const config: WorkspaceConfig = {
      schemaVersion: WORKSPACE_CONFIG_SCHEMA_VERSION,
      autoDefaultRootImport,
      configuredRoots: [...rootIds],
      ...(defaultRootOverride === null ? {} : { defaultRootOverride }),
      ...(current.sharedImportRootIds === undefined ? {} : { sharedImportRootIds: current.sharedImportRootIds }),
      importsByRoot
    };
    await this.store.save(config);
    return config;
  }

  private runSetup(
    roots: readonly WorkspaceSetupRoot[],
    explicit: boolean,
    operation: () => Promise<WorkspaceConfig>
  ): Promise<WorkspaceConfig> {
    if (!("edit" in this.picker)) {
      return this.runExclusive(operation);
    }
    const rootIds = roots.map(({ id }) => id);
    const active = this.editorOperation;
    if (active !== undefined && sameRoots(rootIds, active.rootIds) &&
        (!explicit || active.explicit || (this.editingRoots !== undefined && sameRoots(rootIds, this.editingRoots)))) {
      return active.result;
    }
    const result = this.runExclusive(operation).finally(() => {
      if (this.editorOperation?.result === result) {
        this.editorOperation = undefined;
      }
    });
    this.editorOperation = { rootIds, result, explicit };
    return result;
  }

  private runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationTail.then(operation);
    this.operationTail = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }
}

function sameRoots(left: readonly RootId[], right: readonly RootId[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

/** Validates a selected directed-import list before it becomes persisted state. */
function validateImports(
  sourceId: RootId,
  imports: readonly RootId[],
  knownRoots: ReadonlySet<RootId>
): void {
  const uniqueImports = new Set(imports);
  if (uniqueImports.size !== imports.length) {
    throw new Error("A directed import may be selected only once.");
  }
  if (imports.some((targetId) => targetId === sourceId || !knownRoots.has(targetId))) {
    throw new Error("Directed imports must target another workspace root.");
  }
}
