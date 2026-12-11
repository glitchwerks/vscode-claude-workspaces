import { closeSync, fstatSync, lstatSync, openSync, unlinkSync, type BigIntStats } from "node:fs";
import { lstat, readdir, realpath } from "node:fs/promises";
import path from "node:path";

import { claudeConfigDirectory } from "./conversationEligibility";
import { isCanonicalUuid } from "./resumableSessionValidation";

// libuv's Windows UV_FS_O_EXLOCK opens a handle with no sharing,
// including no delete sharing. Node accepts the libuv flag as a numeric open flag.
const WINDOWS_EXCLUSIVE_OPEN = 0x10000000;

interface CheckedDirectory {
  readonly path: string;
  readonly identity: BigIntStats;
}

interface TranscriptTarget {
  readonly config: CheckedDirectory;
  readonly projects: CheckedDirectory;
  readonly project: CheckedDirectory;
  readonly file: string;
  readonly fileIdentity: BigIntStats;
}

/** Deletes one unambiguous, regular transcript in the selected Claude data directory. */
export async function deleteSessionTranscript(sessionId: string, configDirectory: string): Promise<void> {
  const target = await findSessionTranscript(sessionId, configDirectory);
  if (target === undefined) {
    return;
  }
  // Windows cannot rename or replace a directory with an exclusive open handle.
  // Hold the project path in place from the last identity checks through unlink.
  const projectLock = process.platform === "win32" ? openSync(target.project.path, WINDOWS_EXCLUSIVE_OPEN) : undefined;
  try {
    assertTargetUnchanged(target, projectLock);
    unlinkSync(target.file);
  } finally {
    if (projectLock !== undefined) {
      closeSync(projectLock);
    }
  }
}

/** Verifies one existing, unambiguous regular transcript without reading or modifying it. */
export async function verifySessionTranscript(sessionId: string, configDirectory: string): Promise<void> {
  const target = await findSessionTranscript(sessionId, configDirectory);
  if (target === undefined) {
    throw new Error("No matching Claude transcript was found.");
  }
  assertTargetUnchanged(target);
}

async function findSessionTranscript(sessionId: string, configDirectory: string): Promise<TranscriptTarget | undefined> {
  if (!isCanonicalUuid(sessionId) || !isQualifiedPath(configDirectory, path)) {
    throw new Error("The Claude transcript location is invalid.");
  }

  // Launch and legacy recovery resolve the initial alias. A later redirect must not
  // replace the directory selected for deletion.
  const configRoot = await ifPresent(() => realpath(configDirectory));
  if (configRoot === undefined) {
    // A disconnected drive can report the same ENOENT as a missing directory.
    await assertConfigEntryAbsent(configDirectory);
    return undefined;
  }
  if (path.relative(configRoot, configDirectory) !== "") {
    throw new Error("The Claude configuration directory was redirected.");
  }
  const configIdentity = await identity(configRoot);
  if (!configIdentity.isDirectory()) {
    throw new Error("The Claude configuration directory could not be verified.");
  }
  const config = { path: configRoot, identity: configIdentity };
  const projectsPath = path.join(configRoot, "projects");
  const projectsIdentity = await ifPresent(() => identity(projectsPath));
  if (projectsIdentity === undefined) {
    assertDirectoryUnchanged(config);
    return undefined;
  }
  if (!projectsIdentity.isDirectory()) {
    throw new Error("The Claude projects directory is unsafe.");
  }
  const projects = { path: projectsPath, identity: projectsIdentity };

  let target: TranscriptTarget | undefined;
  for (const entry of await readdir(projectsPath, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) {
      continue;
    }
    const project = path.join(projectsPath, entry.name);
    const file = path.join(project, `${sessionId}.jsonl`);
    const fileIdentity = await ifPresent(() => identity(file));
    if (fileIdentity === undefined) {
      continue;
    }
    // A matching filename through a junction or link makes the target unsafe, even when a
    // second regular match exists. Use lstat so a linked transcript itself is never followed.
    const projectIdentity = await identity(project);
    if (target !== undefined || !entry.isDirectory() || !projectIdentity.isDirectory() ||
        !fileIdentity.isFile() || fileIdentity.nlink !== 1n) {
      throw new Error("The Claude transcript target is ambiguous or unsafe.");
    }
    target = { config, projects, project: { path: project, identity: projectIdentity }, file, fileIdentity };
  }

  if (target === undefined) {
    assertDirectoryUnchanged(config);
    assertDirectoryUnchanged(projects);
  }
  return target;
}

async function assertConfigEntryAbsent(configDirectory: string): Promise<void> {
  const parent = path.dirname(configDirectory);
  const parentIdentity = await ifPresent(() => identity(parent));
  const resolvedParent = await ifPresent(() => realpath(parent));
  if (parent === configDirectory || !parentIdentity?.isDirectory() ||
      resolvedParent === undefined || path.relative(resolvedParent, parent) !== "" ||
      await ifPresent(() => identity(configDirectory)) !== undefined) {
    throw new Error("The Claude configuration directory could not be verified.");
  }
  assertDirectoryUnchanged({ path: parent, identity: parentIdentity });
}

function assertTargetUnchanged(target: TranscriptTarget, projectLock?: number): void {
  assertDirectoryUnchanged(target.config);
  assertDirectoryUnchanged(target.projects);
  assertDirectoryUnchanged(target.project);
  const currentFile = lstatSync(target.file, { bigint: true });
  if ((projectLock !== undefined && !sameIdentity(target.project.identity, fstatSync(projectLock, { bigint: true }))) ||
      !currentFile.isFile() || currentFile.nlink !== 1n || !sameIdentity(target.fileIdentity, currentFile) ||
      currentFile.ctimeNs !== target.fileIdentity.ctimeNs) {
    throw new Error("The Claude transcript path changed during verification.");
  }
}

function assertDirectoryUnchanged(directory: CheckedDirectory): void {
  const current = lstatSync(directory.path, { bigint: true });
  if (!current.isDirectory() || !sameIdentity(directory.identity, current)) {
    throw new Error("The Claude transcript path changed during verification.");
  }
}

/** Resolves the config from the CLI's launch cwd, including Windows drive-rooted paths. */
export function resolveTranscriptPath(launchDirectory: string, configDirectory: string, paths = path): string | undefined {
  if (isQualifiedPath(configDirectory, paths)) {
    return paths.resolve(configDirectory);
  }
  if (!isQualifiedPath(launchDirectory, paths)) {
    return undefined;
  }
  const configRoot = paths.parse(configDirectory).root;
  if (paths === path.win32 && /^[a-z]:$/iu.test(configRoot) &&
      !paths.parse(launchDirectory).root.toLowerCase().startsWith(configRoot.toLowerCase())) {
    // A drive-relative override on another drive uses its own process-specific cwd.
    return undefined;
  }
  return paths.resolve(launchDirectory, configDirectory);
}

/** Pins a config directory, or the verified parent of an absent config entry. */
export async function canonicalTranscriptDirectory(directory: string): Promise<string> {
  const resolved = await ifPresent(() => realpath(directory));
  if (resolved !== undefined) {
    return resolved;
  }

  // lstat distinguishes a missing entry from a dangling link, which must stay unverified.
  const parent = path.dirname(directory);
  if (parent === directory || await ifPresent(() => identity(directory)) !== undefined) {
    return directory;
  }
  const resolvedParent = await ifPresent(() => realpath(parent));
  if (resolvedParent === undefined) {
    return directory;
  }
  const candidate = path.join(resolvedParent, path.basename(directory));
  await assertConfigEntryAbsent(candidate);
  return candidate;
}

/** Records the closest verified location without using a different profile on failure. */
export async function resolveClaudeTranscriptDirectory(root: string, environment: NodeJS.ProcessEnv): Promise<string | undefined> {
  const location = resolveTranscriptPath(root, claudeConfigDirectory(environment));
  if (location === undefined) {
    return undefined;
  }
  try {
    return await canonicalTranscriptDirectory(location);
  } catch {
    // Retain the original absolute candidate through a temporary I/O failure.
    // Deletion will only accept it if it resolves without a redirect.
    return location;
  }
}

function isQualifiedPath(location: string, paths: typeof path): boolean {
  return paths.isAbsolute(location) && (paths !== path.win32 || paths.parse(location).root.length > 1);
}

function identity(location: string): Promise<BigIntStats> {
  return lstat(location, { bigint: true });
}

function sameIdentity(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

async function ifPresent<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error: unknown) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}
