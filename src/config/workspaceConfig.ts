import type { RootId } from "../workspace/workspaceModel";

/** The schema version supported by this extension release. */
export const WORKSPACE_CONFIG_SCHEMA_VERSION = 2;

/** Workspace-local launch configuration with a separate automatic-import policy. */
export interface WorkspaceConfig {
  readonly schemaVersion: 2;
  readonly autoDefaultRootImport: boolean;
  readonly configuredRoots: readonly RootId[];
  readonly defaultRootOverride?: RootId;
  readonly sharedImportRootIds?: readonly RootId[];
  readonly importsByRoot: Readonly<Record<RootId, readonly RootId[]>>;
}

/**
 * Parses a persisted workspace configuration when it has the supported shape.
 *
 * @param value - Untrusted workspace-state data.
 * @returns The current configuration, migrating valid legacy state without new access.
 */
export function parseWorkspaceConfig(value: unknown): WorkspaceConfig | undefined {
  if (!isRecord(value) || (value.schemaVersion !== 1 && value.schemaVersion !== WORKSPACE_CONFIG_SCHEMA_VERSION)) {
    return undefined;
  }
  if (value.schemaVersion === WORKSPACE_CONFIG_SCHEMA_VERSION && typeof value.autoDefaultRootImport !== "boolean") {
    return undefined;
  }

  if (!isRootIdList(value.configuredRoots) || !isRecord(value.importsByRoot)) {
    return undefined;
  }

  if (
    value.defaultRootOverride !== undefined &&
    typeof value.defaultRootOverride !== "string"
  ) {
    return undefined;
  }

  const configuredRoots = [...value.configuredRoots];
  const configuredRootSet = new Set(configuredRoots);
  if (configuredRootSet.size !== configuredRoots.length) {
    return undefined;
  }
  const sharedImportRootIds = value.sharedImportRootIds;
  if (sharedImportRootIds !== undefined && (!isRootIdList(sharedImportRootIds) ||
      new Set(sharedImportRootIds).size !== sharedImportRootIds.length ||
      sharedImportRootIds.some((id) => !configuredRootSet.has(id)))) {
    return undefined;
  }
  if (
    value.defaultRootOverride !== undefined &&
    !configuredRootSet.has(value.defaultRootOverride)
  ) {
    return undefined;
  }

  const importsByRoot: Record<RootId, readonly RootId[]> = {};
  for (const rootId of configuredRoots) {
    const imports = value.importsByRoot[rootId];
    if (!isRootIdList(imports) || new Set(imports).size !== imports.length) {
      return undefined;
    }
    if (imports.some((targetId) => targetId === rootId || !configuredRootSet.has(targetId))) {
      return undefined;
    }
    importsByRoot[rootId] = [...imports];
  }

  if (Object.keys(value.importsByRoot).some((rootId) => !configuredRootSet.has(rootId))) {
    return undefined;
  }

  return {
    schemaVersion: WORKSPACE_CONFIG_SCHEMA_VERSION,
    autoDefaultRootImport: value.schemaVersion === WORKSPACE_CONFIG_SCHEMA_VERSION && value.autoDefaultRootImport === true,
    configuredRoots,
    ...(value.defaultRootOverride === undefined
      ? {}
      : { defaultRootOverride: value.defaultRootOverride }),
    ...(sharedImportRootIds?.length ? { sharedImportRootIds: [...sharedImportRootIds] } : {}),
    importsByRoot
  };
}

/**
 * Creates a configuration with no override and no cross-root imports.
 *
 * @param rootIds - Ordered identifiers for the roots currently in the workspace.
 * @returns A configuration with automatic and directed imports disabled.
 */
export function createSafeConfig(rootIds: readonly RootId[]): WorkspaceConfig {
  return {
    schemaVersion: WORKSPACE_CONFIG_SCHEMA_VERSION,
    autoDefaultRootImport: false,
    configuredRoots: [...rootIds],
    importsByRoot: Object.fromEntries(rootIds.map((rootId) => [rootId, []]))
  };
}

/**
 * Reconciles a saved configuration with the current roots without creating access.
 *
 * @param config - A validated saved configuration.
 * @param rootIds - Ordered identifiers for the roots currently in the workspace.
 * @returns Configuration for the current roots that preserves valid directed edges.
 */
export function reconcileConfig(
  config: WorkspaceConfig,
  rootIds: readonly RootId[]
): WorkspaceConfig {
  const currentRootSet = new Set(rootIds);
  const sharedImportRootIds = config.sharedImportRootIds?.filter((id) => currentRootSet.has(id));
  const importsByRoot: Record<RootId, readonly RootId[]> = {};

  for (const sourceId of rootIds) {
    const savedImports = config.importsByRoot[sourceId] ?? [];
    importsByRoot[sourceId] = savedImports.filter(
      (targetId) => targetId !== sourceId && currentRootSet.has(targetId)
    );
  }

  return {
    schemaVersion: WORKSPACE_CONFIG_SCHEMA_VERSION,
    autoDefaultRootImport: config.autoDefaultRootImport,
    configuredRoots: [...rootIds],
    ...(config.defaultRootOverride !== undefined &&
    currentRootSet.has(config.defaultRootOverride)
      ? { defaultRootOverride: config.defaultRootOverride }
      : {}),
    ...(sharedImportRootIds?.length ? { sharedImportRootIds } : {}),
    importsByRoot
  };
}

/** Returns deduplicated automatic targets for sessions started in one folder. */
export function automaticImportIds(
  sharedImportRootIds: readonly RootId[],
  sourceId: RootId,
  automaticDefaultId?: RootId
): readonly RootId[] {
  const ids = new Set(sharedImportRootIds);
  if (automaticDefaultId !== undefined) {
    ids.add(automaticDefaultId);
  }
  ids.delete(sourceId);
  return [...ids];
}

/** Returns whether a value is a non-null record. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Returns whether a value is an array of URI root identifiers. */
function isRootIdList(value: unknown): value is readonly RootId[] {
  // Array.from normalizes sparse arrays (holes become undefined) so they fail the string check.
  return Array.isArray(value) && Array.from(value).every((entry) => typeof entry === "string");
}
