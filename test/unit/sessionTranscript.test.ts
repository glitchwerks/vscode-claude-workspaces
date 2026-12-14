import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, open, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  canonicalTranscriptDirectory, deleteSessionTranscript, resolveClaudeTranscriptDirectory, resolveTranscriptPath, verifySessionTranscript
} from "../../src/sessions/sessionTranscript";

describe("session transcript deletion", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  let directory: string;

  beforeEach(async function () {
    this.timeout(10_000); // Windows runner fs stalls (#277)
    directory = "";
    // Match the canonical path supplied by the host even when the OS temp root is an alias.
    directory = await mkdtemp(path.join(await realpath(tmpdir()), "claude-forget-"));
  });

  afterEach(async function () {
    this.timeout(10_000);
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  async function fixture(project: string, name = `${id}.jsonl`): Promise<string> {
    const parent = path.join(directory, "projects", project);
    await mkdir(parent, { recursive: true });
    const file = path.join(parent, name);
    await writeFile(file, "transcript fixture");
    return file;
  }

  it("removes the single matching transcript even when it has moved projects", async () => {
    const file = await fixture("relocated-project");
    const unrelated = await fixture("original-project", "22222222-2222-4222-8222-222222222222.jsonl");
    const nested = await fixture("relocated-project/subagents");

    await deleteSessionTranscript(id, directory);

    await assert.rejects(readFile(file), { code: "ENOENT" });
    assert.equal(await readFile(unrelated, "utf8"), "transcript fixture");
    assert.equal(await readFile(nested, "utf8"), "transcript fixture");
    await deleteSessionTranscript(id, directory);
  });

  it("accepts an absent configuration entry beneath a reachable directory", async () => {
    await deleteSessionTranscript(id, path.join(directory, "missing-config"));
  });

  it("rejects an absent configuration entry when its parent is unavailable", async () => {
    const config = path.join(directory, "unavailable-volume", "missing-config");

    await assert.rejects(deleteSessionTranscript(id, config), { message: "The Claude configuration directory could not be verified." });
  });

  it("rejects a dangling configuration redirect", async () => {
    const config = path.join(directory, "redirected-config");
    await symlink(path.join(directory, "missing-target"), config, "junction");

    await assert.rejects(deleteSessionTranscript(id, config), { message: "The Claude configuration directory could not be verified." });
  });

  it("rejects an absent configuration entry beneath a linked parent", async () => {
    const target = path.join(directory, "target");
    const alias = path.join(directory, "aliased-parent");
    await mkdir(target);
    await symlink(target, alias, "junction");

    await assert.rejects(deleteSessionTranscript(id, path.join(alias, "missing-config")), {
      message: "The Claude configuration directory could not be verified."
    });
  });

  it("pins a not-yet-created configuration entry to the canonical launch-time parent", async () => {
    const parent = path.join(directory, "parent");
    const alias = path.join(directory, "aliased-parent");
    const config = path.join(alias, "missing-config");
    await mkdir(parent);
    await symlink(parent, alias, "junction");

    const pinned = await resolveClaudeTranscriptDirectory(directory, { CLAUDE_CONFIG_DIR: config });
    assert.ok(pinned);
    await deleteSessionTranscript(id, pinned);

    assert.equal(pinned, path.join(parent, "missing-config"));
    await assert.rejects(verifySessionTranscript(id, pinned), { message: "No matching Claude transcript was found." });
  });

  it("retains the launch path of a dangling configuration redirect for verification", async () => {
    const parent = path.join(directory, "parent");
    const alias = path.join(directory, "aliased-parent");
    const config = path.join(alias, "dangling-config");
    await mkdir(parent);
    await symlink(parent, alias, "junction");
    await symlink(path.join(parent, "missing-target"), path.join(parent, "dangling-config"), "junction");

    const pinned = await resolveClaudeTranscriptDirectory(directory, { CLAUDE_CONFIG_DIR: config });

    assert.equal(pinned, config);
    await assert.rejects(deleteSessionTranscript(id, pinned), { message: "The Claude configuration directory could not be verified." });
  });

  it("retains the launch path when the configuration parent is unavailable", async () => {
    const config = path.join(directory, "unavailable-parent", "missing-config");

    const pinned = await resolveClaudeTranscriptDirectory(directory, { CLAUDE_CONFIG_DIR: config });

    assert.equal(pinned, config);
    await assert.rejects(deleteSessionTranscript(id, pinned), { message: "The Claude configuration directory could not be verified." });
  });

  it("verifies an existing transcript without deleting it", async () => {
    const file = await fixture("project");

    await verifySessionTranscript(id, directory);

    assert.equal(await readFile(file, "utf8"), "transcript fixture");
  });

  it("requires an existing transcript when verifying a selected location", async () => {
    await assert.rejects(verifySessionTranscript(id, directory), { message: "No matching Claude transcript was found." });
  });

  it("leaves both matching files intact when two projects contain the same UUID", async () => {
    const first = await fixture("first");
    const second = await fixture("second");

    await assert.rejects(deleteSessionTranscript(id, directory), { message: "The Claude transcript target is ambiguous or unsafe." });
    await assert.rejects(verifySessionTranscript(id, directory), { message: "The Claude transcript target is ambiguous or unsafe." });

    assert.equal(await readFile(first, "utf8"), "transcript fixture");
    assert.equal(await readFile(second, "utf8"), "transcript fixture");
  });

  it("refuses a matching file inside a linked project", async () => {
    const target = path.join(directory, "elsewhere");
    const transcript = path.join(target, `${id}.jsonl`);
    await mkdir(target);
    await writeFile(transcript, "external fixture");
    await mkdir(path.join(directory, "projects"));
    await symlink(target, path.join(directory, "projects", "linked"), "junction");

    await assert.rejects(deleteSessionTranscript(id, directory), { message: "The Claude transcript target is ambiguous or unsafe." });
    await assert.rejects(verifySessionTranscript(id, directory), { message: "The Claude transcript target is ambiguous or unsafe." });

    assert.equal(await readFile(transcript, "utf8"), "external fixture");
  });

  it("refuses linked transcript files and invalid session or config paths", async () => {
    const unrelated = await fixture("project", "unrelated.jsonl");
    const alias = path.join(path.dirname(unrelated), `${id}.jsonl`);
    await link(unrelated, alias);

    await assert.rejects(deleteSessionTranscript(id, directory), { message: "The Claude transcript target is ambiguous or unsafe." });
    await assert.rejects(deleteSessionTranscript(id, "relative-config"), { message: "The Claude transcript location is invalid." });
    await assert.rejects(deleteSessionTranscript("../unrelated", directory), { message: "The Claude transcript location is invalid." });

    assert.equal(await readFile(unrelated, "utf8"), "transcript fixture");
    assert.equal(await readFile(alias, "utf8"), "transcript fixture");
  });

  if (process.platform === "win32") {
    it("retains the transcript when it cannot reserve the Windows project directory", async () => {
      const file = await fixture("project");
      // UV_FS_O_EXLOCK requests a handle without Windows delete sharing.
      const lock = await open(path.dirname(file), 0x10000000);
      try {
        await assert.rejects(deleteSessionTranscript(id, directory));
        assert.equal(await readFile(file, "utf8"), "transcript fixture");
      } finally {
        await lock.close();
      }

      await deleteSessionTranscript(id, directory);
      await assert.rejects(readFile(file), { code: "ENOENT" });
    });
  }

  it("binds a config alias to the directory it originally identified", async () => {
    const replacement = path.join(directory, "replacement");
    const original = path.join(directory, "original");
    const alias = path.join(directory, "alias");
    await mkdir(original);
    await mkdir(replacement);
    await symlink(original, alias, "junction");
    const pinned = await canonicalTranscriptDirectory(alias);
    assert.equal(pinned, await canonicalTranscriptDirectory(original));
    await rm(alias);
    await symlink(replacement, alias, "junction");
    const replacementProject = path.join(replacement, "projects", "project");
    await mkdir(replacementProject, { recursive: true });
    const other = path.join(replacementProject, `${id}.jsonl`);
    await writeFile(other, "replacement fixture");

    await deleteSessionTranscript(id, pinned);
    await assert.rejects(deleteSessionTranscript(id, alias), { message: "The Claude configuration directory was redirected." });
    assert.equal(await readFile(other, "utf8"), "replacement fixture");
  });

  it("uses the launch drive for drive-rooted Windows overrides", () => {
    assert.equal(resolveTranscriptPath("D:/projects/alpha", "/claude", path.win32), "D:\\claude");
    assert.equal(resolveTranscriptPath("D:/projects/alpha", "claude", path.win32), "D:\\projects\\alpha\\claude");
    assert.equal(resolveTranscriptPath("D:/projects/alpha", "C:claude", path.win32), undefined);
    assert.equal(resolveTranscriptPath("relative", "/claude", path.win32), undefined);
  });
});
