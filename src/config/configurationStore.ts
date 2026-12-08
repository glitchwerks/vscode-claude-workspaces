import type { RootId } from "../workspace/workspaceModel";
import {
  createSafeConfig,
  parseWorkspaceConfig,
  reconcileConfig,
  type WorkspaceConfig
} from "./workspaceConfig";

const CONFIGURATION_KEY = "claudeWorkspaces.config";
const LEGACY_SETUP_PENDING_KEY = "claudeWorkspaces.setupPending";
type SetupStatus = "initial" | "review" | "recovery" | "complete";

/** Minimal workspace-state interface needed by the configuration store. */
export interface MementoLike {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void>;
}

/** Result of loading and reconciling workspace-local configuration. */
export interface LoadedWorkspaceConfig {
  readonly config: WorkspaceConfig;
  readonly needsSetup: boolean;
  readonly reviewLegacyDefaultImport?: true;
}

/** Persists validated workspace-local configuration behind VS Code's Memento API. */
export class ConfigurationStore {
  /**
   * Creates a configuration store.
   *
   * @param memento - Workspace-local persistence supplied by VS Code.
   * @param logError - Receives a diagnostic when corrupt data is reset.
   */
  constructor(
    private readonly memento: MementoLike,
    private readonly logError: (message: string) => void
  ) {}

  /**
   * Loads configuration for current roots and marks setup needed when state differs.
   *
   * @param rootIds - Ordered identifiers for current workspace roots.
   * @param reviewRootChanges - Whether changed folder order or membership requires setup.
   * @returns The reconciled configuration and whether setup should open.
   */
  async load(rootIds: readonly RootId[], reviewRootChanges = true): Promise<LoadedWorkspaceConfig> {
    const rawConfig = this.memento.get<unknown>(CONFIGURATION_KEY);
    const parsed = parseWorkspaceConfig(rawConfig);
    if (parsed === undefined) {
      const config = createSafeConfig(rootIds);
      const initial = rawConfig === undefined;
      if (rawConfig !== undefined) {
        this.logError("Discarded invalid Claude Workspaces configuration.");
      }
      await this.saveConfig(config, initial ? "initial" : "recovery");
      return { config: { ...config, autoDefaultRootImport: initial }, needsSetup: true };
    }

    const rootsChanged = !hasSameOrder(parsed.configuredRoots, rootIds);
    const savedStatus = setupStatusOf(rawConfig);
    const legacyPending = savedStatus === undefined && this.memento.get<boolean>(LEGACY_SETUP_PENDING_KEY) === true;
    const status = savedStatus ?? (legacyPending ? "review" : "complete");
    // The old marker also covered interrupted first setup, which stored a suggested default import.
    const reviewLegacyDefaultImport = !reviewRootChanges && legacyPending &&
      parsed.autoDefaultRootImport && parsed.defaultRootOverride === undefined &&
      !parsed.sharedImportRootIds?.length && Object.values(parsed.importsByRoot).every((imports) => imports.length === 0);
    const needsSetup = status === "initial" || status === "recovery" ||
      reviewLegacyDefaultImport || (reviewRootChanges && (rootsChanged || status === "review"));
    const config = reconcileConfig(parsed, rootIds);
    if (reviewRootChanges && rootsChanged) {
      await this.saveConfig(config, status === "complete" ? "review" : status);
    } else if (typeof rawConfig === "object" && rawConfig !== null &&
      "schemaVersion" in rawConfig && rawConfig.schemaVersion === 1) {
      await this.saveConfig(parsed, status);
    }
    return {
      config: status === "initial" ? { ...config, autoDefaultRootImport: true } : config,
      needsSetup,
      ...(reviewLegacyDefaultImport ? { reviewLegacyDefaultImport: true } : {})
    };
  }

  /** Saves a configuration as workspace-local extension state. */
  async save(config: WorkspaceConfig): Promise<void> {
    await this.saveConfig(config, "complete");
  }

  /** Resets workspace-local configuration to safe defaults for current roots. */
  async reset(rootIds: readonly RootId[]): Promise<WorkspaceConfig> {
    const config = createSafeConfig(rootIds);
    await this.save(config);
    return config;
  }

  private async saveConfig(config: WorkspaceConfig, status: SetupStatus): Promise<void> {
    const previous = this.memento.get<unknown>(CONFIGURATION_KEY);
    const record = status === "complete" && this.memento.get<boolean>(LEGACY_SETUP_PENDING_KEY) !== true
      ? config
      : { ...config, setupStatus: status };
    try {
      await this.memento.update(CONFIGURATION_KEY, record);
    } catch (error) {
      // VS Code changes its memento cache before the underlying storage write settles.
      try {
        await this.memento.update(CONFIGURATION_KEY, previous);
      } catch {
        this.logError("Could not restore the previous Claude Workspaces configuration.");
      }
      throw error;
    }
  }
}

function setupStatusOf(value: unknown): SetupStatus | undefined {
  const status = typeof value === "object" && value !== null && "setupStatus" in value
    ? value.setupStatus : undefined;
  return status === "initial" || status === "review" || status === "recovery" || status === "complete"
    ? status : undefined;
}

/** Returns whether both root lists have the same identifiers in the same order. */
function hasSameOrder(left: readonly RootId[], right: readonly RootId[]): boolean {
  return left.length === right.length && left.every((rootId, index) => rootId === right[index]);
}
