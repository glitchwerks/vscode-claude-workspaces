import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import type { Approval, BuildApprovalInput, GitHubEvidence, GuardResult, PolicyState, PublicationSource, PullRequestIdentity } from "../../scripts/release-enforcement/contracts";
import { createGitFixture, fixtureEvidence } from "./helpers/releasePolicyFixture";

type DriftInput = BuildApprovalInput & { baseCommit?: string };
const loader = createRequire(__filename);
const engine = loader(path.resolve("scripts/release-enforcement/evaluate.js")) as {
  evaluatePublication(options: { repositoryPath: string; tag: string; commit: string; policy: PolicyState; github: GitHubEvidence }): Promise<GuardResult>;
};
const { buildApproval } = loader(path.resolve("scripts/release-enforcement/records.js")) as { buildApproval(repo: string, input: DriftInput): Approval & { baselineDrift?: unknown } };
const config = { schemaVersion: 1 as const, repository: { id: 1344170098, fullName: "glitchwerks/vscode-claude-workspaces", defaultBranch: "main" as const }, activePrerelease: "prerelease/0.9.x" };

const pkg = (version: string) => JSON.stringify({ version, engines: { vscode: "^1.120.0" } });
const lock = (version: string) => JSON.stringify({ version, packages: { "": { version } } });
const candidateFiles = { "package.json": pkg("0.10.0"), "package-lock.json": lock("0.10.0"),
  "src/example.ts": "export const value = 2;\n", "test/unit/feature.test.ts": "supporting regression\n" };

/** Baseline v0.8.1 at the initial commit; optionally drifted main; candidate PR head on top of main. */
function prepare(options: { drift: boolean }) {
  const f = createGitFixture();
  f.tag("v0.8.1", f.initialCommit);
  const main = options.drift
    ? f.commit({ "CONTRIBUTING.md": "drifted contributing\n", "test/unit/packageAssets.test.ts": "drifted supporting test\n" })
    : f.initialCommit;
  const candidate = f.commit(candidateFiles);
  f.tag("v0.9.2", candidate);
  const source: PublicationSource = { tag: "v0.9.2", commit: candidate, branch: config.activePrerelease, releaseId: 10, publishRunId: 20 };
  const input: DriftInput = { kind: "promotion", mode: "full", targetVersion: "0.10.0", issue: 157,
    candidatePullRequest: 200, source, baselineTag: "v0.8.1", candidateCommit: candidate,
    sourceCommits: [], sourcePullRequests: [], rationale: "Fixture promotion", ...(options.drift ? { baseCommit: main } : {}) };
  const approval = buildApproval(f.repo, input);
  return { f, main, candidate, approval };
}

/** Squash-merge the candidate onto `parent`: a commit whose first parent is `parent` and which carries the candidate's changes. */
function squashOnto(f: ReturnType<typeof createGitFixture>, parent: string): string {
  f.git(["checkout", "-b", `merge-${Math.random().toString(36).slice(2)}`, parent]);
  return f.commit(candidateFiles);
}

function publicationOptions(f: ReturnType<typeof createGitFixture>, main: string, candidate: string, approval: Approval, merge: string) {
  f.git(["tag", "v0.10.0", merge]);
  const pr: PullRequestIdentity = { number: 200, state: "open", head: { sha: candidate, ref: "release/0.10.0", repositoryId: 1344170098 },
    base: { sha: main, ref: "main", repositoryId: 1344170098 } };
  const github = { ...fixtureEvidence(pr), pullRequest: async () => ({ ...pr, state: "closed", merged: true, mergeCommit: merge }) } as GitHubEvidence;
  const policy: PolicyState = { config, authorityCommit: main, approvals: [approval], dispositions: [] };
  return { repositoryPath: f.repo, tag: "v0.10.0", commit: merge, policy, github };
}

describe("publication preflight for recorded baseline drift", function () {
  this.timeout(60000);

  it("publishes a drifted promotion whose merge commit sits on the drifted main", async () => {
    const { f, main, candidate, approval } = prepare({ drift: true });
    try {
      assert.ok(approval.baselineDrift, "fixture approval must carry baselineDrift");
      const merge = squashOnto(f, main);
      const result = await engine.evaluatePublication(publicationOptions(f, main, candidate, approval, merge));
      assert.equal(result.route, "promotion");
      assert.equal(result.approvalId, approval.id);
    } finally { f.remove(); }
  });

  it("rejects at the exact-approval lookup a merge commit whose product differs from the approval", async () => {
    const { f, main, candidate, approval } = prepare({ drift: true });
    try {
      f.git(["checkout", "-b", "moved-main", main]);
      const moved = f.commit({ "src/another.ts": "main moved after approval\n" });
      const merge = squashOnto(f, moved);
      await assert.rejects(engine.evaluatePublication(publicationOptions(f, main, candidate, approval, merge)), /E_SCOPE_CHANGED/);
    } finally { f.remove(); }
  });

  it("still publishes a non-drift promotion whose parent is the baseline", async () => {
    const { f, main, candidate, approval } = prepare({ drift: false });
    try {
      assert.ok(!("baselineDrift" in approval));
      const merge = squashOnto(f, main);
      const result = await engine.evaluatePublication(publicationOptions(f, main, candidate, approval, merge));
      assert.equal(result.route, "promotion");
    } finally { f.remove(); }
  });
});
