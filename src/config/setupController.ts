import type { RootId } from "../workspace/workspaceModel";
import type { ConfigurationStore, LoadedWorkspaceConfig } from "./configurationStore";
import { parseWorkspaceConfig, type WorkspaceConfig } from "./workspaceConfig";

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

/** Opens and persists the workspace-local configuration popup when needed. */
export class SetupController {
  private operationTail: Promise<void> = Promise.resolve();
  private editorOperation: {
    rootIds: readonly RootId[];
    result: Promise<WorkspaceConfig>;
    explicit: boolean;
  } | undefined;
  private editingRoots: readonly RootId[] | undefined;
  // Session-only: deliberately not persisted, so a dismissed legacy default-import
  // review is offered again after a window reload (it stays pending in the store).
  private dismissedLegacyDefaultReview = false;

  /**
   * Creates the setup controller.
   *
   * @param store - Workspace-local configuration persistence.
   * @param picker - Adapter for editing the workspace configuration.
   */
  constructor(
    private readonly store: ConfigurationStore,
    private readonly picker: WorkspaceSetupEditor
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
      // reviewRootChanges=false: adding, removing, or reordering folders intentionally
      // does not reopen setup (documented in docs/user-guide.md).
      const loaded = await this.store.load(rootIds, false);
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
      const loaded = await this.store.load(rootIds, false);
      return this.configureNow(roots, loaded.config, () => loaded.needsSetup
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

  private runSetup(
    roots: readonly WorkspaceSetupRoot[],
    explicit: boolean,
    operation: () => Promise<WorkspaceConfig>
  ): Promise<WorkspaceConfig> {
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
