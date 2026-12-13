import assert from "node:assert/strict";
import { createRequire } from "node:module";
import type { Approval, BuildApprovalInput, PolicyState, PublicationSource } from "../../scripts/release-enforcement/contracts";
import { createGitFixture, missingModule } from "./helpers/releasePolicyFixture";

type DriftEntry = { path: string; oldEntry: unknown; newEntry: unknown };
type BaselineDrift = { mainProductDigest: string; changes: DriftEntry[]; changeDigest: string };
type DriftApproval = Approval & { baselineDrift?: BaselineDrift };
type DriftInput = BuildApprovalInput & { baseCommit?: string };
type Records = {
  buildApproval(repo: string, input: DriftInput): DriftApproval;
  validateApproval(repo: string, approval: Approval, base: string, head: string): void;
  validateLedger(previous: PolicyState, next: PolicyState): void;
};
const loader = createRequire(__filename);
const records = missingModule<Records>("scripts/release-enforcement/records.js", loader);
const config = { schemaVersion: 1 as const, repository: { id: 1344170098, fullName: "glitchwerks/vscode-claude-workspaces", defaultBranch: "main" as const }, activePrerelease: "prerelease/0.9.x" };

const pkg = (version: string) => JSON.stringify({ version, engines: { vscode: "^1.120.0" } });
const lock = (version: string) => JSON.stringify({ version, packages: { "": { version } } });

/** Baseline tag v0.8.1 at the initial commit; optional drifted main; candidate with a published source at v0.9.2. */
function prepare(options: { drift: boolean }) {
  const f = createGitFixture();
  f.tag("v0.8.1", f.initialCommit);
  const main = options.drift
    ? f.commit({ "CONTRIBUTING.md": "drifted contributing\n", "test/unit/packageAssets.test.ts": "drifted supporting test\n" })
    : f.initialCommit;
  const candidate = f.commit({ "package.json": pkg("0.10.0"), "package-lock.json": lock("0.10.0"),
    "src/example.ts": "export const value = 2;\n", "test/unit/feature.test.ts": "supporting regression\n" });
  f.tag("v0.9.2", candidate);
  const source: PublicationSource = { tag: "v0.9.2", commit: candidate, branch: config.activePrerelease, releaseId: 10, publishRunId: 20 };
  const input: DriftInput = { kind: "promotion", mode: "full", targetVersion: "0.10.0", issue: 157,
    candidatePullRequest: 200, source, baselineTag: "v0.8.1", candidateCommit: candidate,
    sourceCommits: [], sourcePullRequests: [], rationale: "Fixture promotion" };
  return { f, main, candidate, input };
}
function emptyState(approvals: Approval[]): PolicyState {
  return { config, authorityCommit: "a".repeat(40), approvals, dispositions: [] };
}
function buildDrifted(repo: string, input: DriftInput, baseCommit: string): DriftApproval & { baselineDrift: BaselineDrift } {
  const approval = records.buildApproval(repo, { ...input, baseCommit });
  assert.ok(approval.baselineDrift, "record must carry baselineDrift when main drifted from the baseline");
  return approval as DriftApproval & { baselineDrift: BaselineDrift };
}
function drifted(approval: DriftApproval, change: (drift: BaselineDrift) => BaselineDrift): Approval {
  assert.ok(approval.baselineDrift, "record must carry baselineDrift");
  return { ...approval, baselineDrift: change(approval.baselineDrift) } as unknown as Approval;
}
function zeroFirstOid(entry: unknown): unknown {
  return JSON.parse(JSON.stringify(entry).replace(/[0-9a-f]{40}/, "0".repeat(40)));
}
/** Branch a new commit off `from` without moving the candidate line. */
function sibling(f: ReturnType<typeof createGitFixture>, from: string, files: Record<string, string | null>): string {
  f.git(["checkout", "-b", `side-${Math.random().toString(36).slice(2)}`, from]);
  return f.commit(files);
}

describe("recorded baseline drift for stable promotion approvals", function () {
  this.timeout(30000);

  describe("building", () => {
    it("records exactly the drifted paths and validates against the drifted main", () => {
      const { f, main, candidate, input } = prepare({ drift: true });
      try {
        const approval = buildDrifted(f.repo, input, main);
        assert.ok(approval.baselineDrift, "drift must be recorded");
        assert.deepEqual(approval.baselineDrift.changes.map(change => change.path), ["CONTRIBUTING.md", "test/unit/packageAssets.test.ts"]);
        assert.match(approval.baselineDrift.mainProductDigest, /^[0-9a-f]{64}$/);
        assert.match(approval.baselineDrift.changeDigest, /^[0-9a-f]{64}$/);
        assert.deepEqual(Object.keys(approval.baselineDrift).sort(), ["changeDigest", "changes", "mainProductDigest"]);
        const paths = approval.changes.map(change => change.path);
        assert.ok(!paths.includes("CONTRIBUTING.md") && !paths.includes("test/unit/packageAssets.test.ts"),
          "record scope is computed main-to-candidate, not from the tag");
        records.validateApproval(f.repo, approval, main, candidate);
      } finally { f.remove(); }
    });
    it("builds an identical record without baselineDrift when main equals the baseline", () => {
      const { f, main, input } = prepare({ drift: false });
      try {
        const withBase = records.buildApproval(f.repo, { ...input, baseCommit: main });
        const without = records.buildApproval(f.repo, input);
        assert.ok(!("baselineDrift" in withBase));
        assert.deepEqual(withBase, without);
      } finally { f.remove(); }
    });
  });

  describe("validating", () => {
    it("tolerates a later policy-only commit on main", () => {
      const { f, main, candidate, input } = prepare({ drift: true });
      try {
        const approval = buildDrifted(f.repo, input, main);
        const newer = sibling(f, main, { ".github/release-policy/approvals/0.10.0.json": "{}\n", "docs/note.md": "policy-only docs\n" });
        records.validateApproval(f.repo, approval, newer, candidate);
      } finally { f.remove(); }
    });
    it("rejects src/ drift on main that is not in the record", () => {
      const { f, main, candidate, input } = prepare({ drift: true });
      try {
        const approval = buildDrifted(f.repo, input, main);
        const moved = sibling(f, main, { "src/another.ts": "main moved after approval\n" });
        assert.throws(() => records.validateApproval(f.repo, approval, moved, candidate), /E_BASELINE_CHANGED/);
      } finally { f.remove(); }
    });
    it("rejects further changes to a recorded drift file", () => {
      const { f, main, candidate, input } = prepare({ drift: true });
      try {
        const approval = buildDrifted(f.repo, input, main);
        const again = sibling(f, main, { "CONTRIBUTING.md": "changed again after approval\n" });
        assert.throws(() => records.validateApproval(f.repo, approval, again, candidate), /E_BASELINE_CHANGED/);
        const supportingAgain = sibling(f, main, { "test/unit/packageAssets.test.ts": "changed again after approval\n" });
        assert.throws(() => records.validateApproval(f.repo, approval, supportingAgain, candidate), /E_BASELINE_CHANGED/);
      } finally { f.remove(); }
    });
    it("rejects a mode change of a drifted file", () => {
      const { f, main, candidate, input } = prepare({ drift: true });
      try {
        const approval = buildDrifted(f.repo, input, main);
        f.git(["checkout", "-b", "mode-change", main]);
        f.git(["update-index", "--chmod=+x", "test/unit/packageAssets.test.ts"]);
        f.git(["commit", "-m", "mode change"]);
        const moded = f.git(["rev-parse", "HEAD"]);
        assert.throws(() => records.validateApproval(f.repo, approval, moded, candidate), /E_BASELINE_CHANGED/);
      } finally { f.remove(); }
    });
    it("rejects tampered drift records", () => {
      const { f, main, candidate, input } = prepare({ drift: true });
      try {
        const approval = buildDrifted(f.repo, input, main);
        const dropped = drifted(approval, d => ({ ...d, changes: d.changes.slice(1) }));
        assert.throws(() => records.validateApproval(f.repo, dropped, main, candidate), /E_BASELINE_CHANGED/);
        const added = drifted(approval, d => ({ ...d, changes: [...d.changes, { path: "zzz-extra.md", oldEntry: null, newEntry: d.changes[0]?.newEntry ?? null }] }));
        assert.throws(() => records.validateApproval(f.repo, added, main, candidate), /E_BASELINE_CHANGED/);
        const altered = drifted(approval, d => ({ ...d, changes: d.changes.map((c, i) => (i === 0 ? { ...c, newEntry: zeroFirstOid(c.newEntry) } : c)) }));
        assert.throws(() => records.validateApproval(f.repo, altered, main, candidate), /E_BASELINE_CHANGED/);
        const wrongMain = drifted(approval, d => ({ ...d, mainProductDigest: "0".repeat(64) }));
        assert.throws(() => records.validateApproval(f.repo, wrongMain, main, candidate), /E_BASELINE_CHANGED/);
      } finally { f.remove(); }
    });
    it("rejects a candidate changed after approval", () => {
      const { f, main, candidate, input } = prepare({ drift: true });
      try {
        const approval = buildDrifted(f.repo, input, main);
        const product = f.commit({ "src/example.ts": "export const value = 3;\n" });
        assert.throws(() => records.validateApproval(f.repo, approval, main, product), /E_SCOPE_CHANGED/);
        f.git(["checkout", "-b", "supporting", candidate]);
        const supporting = f.commit({ "test/unit/feature.test.ts": "different supporting test\n" });
        assert.throws(() => records.validateApproval(f.repo, approval, main, supporting), /E_SCOPE_CHANGED/);
      } finally { f.remove(); }
    });
    it("keeps strict behavior for a record without baselineDrift", () => {
      const { f, main, candidate, input } = prepare({ drift: true });
      try {
        const approval = records.buildApproval(f.repo, input);
        assert.ok(!("baselineDrift" in approval));
        assert.throws(() => records.validateApproval(f.repo, approval, main, candidate), /E_BASELINE_CHANGED/);
      } finally { f.remove(); }
    });
  });

  describe("schema", () => {
    it("accepts a promotion record carrying baselineDrift", () => {
      const { f, main, input } = prepare({ drift: true });
      try {
        const approval = buildDrifted(f.repo, input, main);
        assert.ok(approval.baselineDrift, "drift must be recorded");
        records.validateLedger(emptyState([]), emptyState([approval]));
      } finally { f.remove(); }
    });
    it("rejects baselineDrift on hotfix and historical records", () => {
      const { f, main, input } = prepare({ drift: true });
      try {
        const approval = buildDrifted(f.repo, input, main);
        assert.ok(approval.baselineDrift, "drift must be recorded");
        for (const kind of ["hotfix", "historical"]) {
          const bad = { ...approval, kind } as unknown as Approval;
          assert.throws(() => records.validateLedger(emptyState([]), emptyState([bad])), /E_SCHEMA/, kind);
        }
      } finally { f.remove(); }
    });
    it("rejects unknown keys inside baselineDrift", () => {
      const { f, main, input } = prepare({ drift: true });
      try {
        const approval = buildDrifted(f.repo, input, main);
        assert.ok(approval.baselineDrift, "drift must be recorded");
        const bad = drifted(approval, d => ({ ...d, bypass: true } as BaselineDrift));
        assert.throws(() => records.validateLedger(emptyState([]), emptyState([bad])), /E_SCHEMA/);
      } finally { f.remove(); }
    });
  });
});
