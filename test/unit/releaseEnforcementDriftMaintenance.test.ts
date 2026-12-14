import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import type { Approval, BuildApprovalInput, GitHubEvidence, MaintenanceMerge, PolicyState, PublicationSource } from "../../scripts/release-enforcement/contracts";
import { createGitFixture, fixtureEvidence } from "./helpers/releasePolicyFixture";

type DriftInput = BuildApprovalInput & { baseCommit?: string };
const loader = createRequire(__filename);
const records = loader(path.resolve("scripts/release-enforcement/records.js")) as {
  buildApproval(repo: string, input: DriftInput): Approval & { baselineDrift?: unknown };
  validateMaintenance(repo: string, state: PolicyState, approval: Approval, github: GitHubEvidence): Promise<void>;
};
const config = { schemaVersion: 1 as const, repository: { id: 1344170098, fullName: "glitchwerks/vscode-claude-workspaces", defaultBranch: "main" as const }, activePrerelease: "prerelease/0.9.x" };
const pkg = (version: string, vscode = "^1.120.0") => JSON.stringify({ version, engines: { vscode } });
const lock = (version: string, vscode = "^1.120.0") => JSON.stringify({ version, packages: { "": { version, engines: { vscode } } } });

type Fixture = ReturnType<typeof createGitFixture>;
const candidateFiles = { "package.json": pkg("0.10.0"), "package-lock.json": lock("0.10.0"), "src/other.ts": "export const other = 1;\n" };

function promotion(f: Fixture, input: Omit<DriftInput, "kind" | "mode" | "targetVersion" | "issue" | "candidatePullRequest" | "source" | "candidateCommit" | "sourceCommits" | "sourcePullRequests" | "rationale">, candidate: string) {
  f.tag("v0.9.2", candidate);
  const source: PublicationSource = { tag: "v0.9.2", commit: candidate, branch: config.activePrerelease, releaseId: 10, publishRunId: 20 };
  return records.buildApproval(f.repo, { kind: "promotion", mode: "full", targetVersion: "0.10.0", issue: 157, candidatePullRequest: 202, source,
    candidateCommit: candidate, sourceCommits: [], sourcePullRequests: [], rationale: "Fixture promotion", ...input });
}
function evidence(merges: MaintenanceMerge[]): GitHubEvidence {
  const pr = { number: 202, state: "open" as const, head: { sha: "0".repeat(40), ref: "release/0.10.0", repositoryId: config.repository.id },
    base: { sha: "0".repeat(40), ref: "main", repositoryId: config.repository.id } };
  return { ...fixtureEvidence(pr), maintenanceBetween: async () => merges };
}

describe("drift exemption in stable maintenance validation", function () {
  this.timeout(60000);

  /** Baseline v0.8.1 at the initial commit; main gains one drift-only commit (supporting paths) after the baseline. */
  function pureDrift() {
    const f = createGitFixture();
    f.tag("v0.8.1", f.initialCommit);
    const drift = f.commit({ "CONTRIBUTING.md": "drifted contributing\n", "test/unit/packageAssets.test.ts": "drifted supporting test\n" });
    const candidate = f.commit(candidateFiles);
    const approval = promotion(f, { baselineTag: "v0.8.1", baseCommit: drift }, candidate);
    assert.ok(approval.baselineDrift, "fixture approval must carry baselineDrift");
    const state: PolicyState = { config, authorityCommit: drift, approvals: [approval], dispositions: [] };
    return { f, drift, approval, state };
  }

  it("exempts a post-baseline commit touching only drift paths when no stable-line merge is identified", async () => {
    const { f, approval, state } = pureDrift();
    try { await records.validateMaintenance(f.repo, state, approval, evidence([])); }
    finally { f.remove(); }
  });

  it("does not exempt a drift-only commit that GitHub identifies as a merged stable-line fix", async () => {
    const { f, drift, approval, state } = pureDrift();
    try {
      const merges: MaintenanceMerge[] = [{ pullRequest: 300, mergeCommit: drift, headRef: "hotfix/0.8.2", version: "0.8.2" }];
      await assert.rejects(records.validateMaintenance(f.repo, state, approval, evidence(merges)), /E_MAINTENANCE/);
    } finally { f.remove(); }
  });

  it("never exempts an already-tagged hotfix that predates the baseline even when its paths are drift paths", async () => {
    const f = createGitFixture();
    try {
      f.tag("v0.8.1", f.initialCommit);
      const hotfix = f.commit({ "src/example.ts": "export const value = 2;\n", "package.json": pkg("0.8.2"), "package-lock.json": lock("0.8.2") });
      f.tag("v0.8.2", hotfix);
      const fix = records.buildApproval(f.repo, { kind: "hotfix", mode: "compatibility", targetVersion: "0.8.2", issue: 157, candidatePullRequest: 200,
        source: { tag: "v0.8.1", commit: f.initialCommit, branch: "main", releaseId: 10, publishRunId: 20 },
        baselineTag: "v0.8.1", candidateCommit: hotfix, sourceCommits: [], sourcePullRequests: [], rationale: "Tagged stable fix" });
      // Later drift rewrites exactly the hotfix's files, so every hotfix path is also a recorded drift path.
      const drift = f.commit({ "src/example.ts": "export const value = 1;\n", "package.json": pkg("0.8.2", "^1.121.0"), "package-lock.json": lock("0.8.2", "^1.121.0") });
      const candidate = f.commit(candidateFiles);
      const approval = promotion(f, { baselineTag: "v0.8.2", baseCommit: drift }, candidate);
      assert.ok(approval.baselineDrift, "fixture approval must carry baselineDrift");
      const state: PolicyState = { config, authorityCommit: drift, approvals: [fix, approval], dispositions: [] };
      const merges: MaintenanceMerge[] = [{ pullRequest: 200, mergeCommit: hotfix, headRef: "hotfix/0.8.2", version: "0.8.2" }];
      await assert.rejects(records.validateMaintenance(f.repo, state, approval, evidence(merges)), /E_FORWARD_PORT/);
    } finally { f.remove(); }
  });
});
