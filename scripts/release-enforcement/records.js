"use strict";

const { git, fail, readEntries, readBlob, resolveCommit, isAncestor } = require("./git.js");
const { snapshot, scopeEntries, diffScope, canonical, digest } = require("./snapshot.js");
const { parseVersion } = require("../release-policy.js");

const sha = /^[a-f0-9]{40}$/;
const hash = /^[a-f0-9]{64}$/;
const version = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,119}$/;
function requireValue(condition, detail) { if (!condition) { fail("E_SCHEMA", detail); } }
function fields(object, required, optional = []) {
  requireValue(object && typeof object === "object" && !Array.isArray(object), "Expected record object");
  requireValue(required.every(key => Object.hasOwn(object, key)), "Missing required record field");
  requireValue(Object.keys(object).every(key => required.includes(key) || optional.includes(key)), "Unexpected record field");
}
function integer(value) { return Number.isSafeInteger(value) && value > 0; }
function entry(value) {
  if (value === null) { return; }
  fields(value, ["path", "mode", "contentDigest"]);
  requireValue(typeof value.path === "string" && value.path.length > 0 && !value.path.includes("\0"), "Invalid entry path");
  requireValue(typeof value.mode === "string" && typeof value.contentDigest === "string" && /^(100644|100755|120000)$/.test(value.mode) && hash.test(value.contentDigest), "Invalid entry identity");
}
function validateConfig(config) {
  fields(config, ["schemaVersion", "repository", "activePrerelease"]);
  fields(config.repository, ["id", "fullName", "defaultBranch"]);
  requireValue(typeof config.repository.fullName === "string" && typeof config.activePrerelease === "string", "Repository and active line must be strings");
  requireValue(config.schemaVersion === 1 && integer(config.repository.id) &&
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(config.repository.fullName) && config.repository.defaultBranch === "main", "Invalid repository identity");
  const line = /^prerelease\/(\d+)\.(\d+)\.x$/.exec(config.activePrerelease);
  requireValue(line && Number(line[2]) % 2 === 1, "Active line must be odd-minor prerelease/MAJOR.MINOR.x");
}
/** Bind hotfix source/version semantics for authoring, admission, PRs and publication. */
function validateHotfixSource(record) {
  if (record.kind !== "hotfix") { return; }
  let target; let source;
  try { target = parseVersion(record.targetVersion); source = parseVersion(record.source.tag.slice(1)); }
  catch { fail("E_VERSION", "Hotfix source and target must be valid stable versions"); }
  if (record.source.branch !== "main" || source.minor % 2 !== 0 || target.major !== source.major ||
    target.minor !== source.minor || target.patch !== source.patch + 1) {
    fail("E_VERSION", "Hotfix must increment its published stable source patch on the same major/minor line");
  }
  // Keeping the baseline before the shipped fix preserves its forward-port obligation.
  if (record.baseline.tag !== record.source.tag || record.baseline.commit !== record.source.commit) {
    fail("E_BASELINE_CHANGED", "Hotfix baseline must match its exact published preceding-patch source tag and commit");
  }
}
function validateRecord(record) {
  fields(record, ["schemaVersion", "id", "kind", "mode", "targetVersion", "issue", "source", "baseline", "productDigest", "changeDigest", "changes", "sourceCommits", "sourcePullRequests", "rationale"], ["candidatePullRequest", "releaseCommit", "publishedTarget", "supersedes", "baselineDrift"]);
  fields(record.source, ["tag", "commit", "branch", "releaseId", "publishRunId"]);
  fields(record.baseline, ["tag", "commit", "productDigest"]);
  for (const key of ["id", "kind", "mode", "targetVersion", "productDigest", "changeDigest"]) {
    requireValue(typeof record[key] === "string", `Approval ${key} must be a string`);
  }
  requireValue([record.source.tag, record.source.commit, record.source.branch, record.baseline.tag,
    record.baseline.commit, record.baseline.productDigest].every(value => typeof value === "string"), "Source and baseline identities must be strings");
  requireValue(record.schemaVersion === 1 && idPattern.test(record.id) && integer(record.issue), "Invalid approval identity");
  requireValue(["promotion", "hotfix", "historical"].includes(record.kind) && ["full", "selective", "compatibility"].includes(record.mode) && version.test(record.targetVersion), "Invalid approval kind/version");
  requireValue(/^v\d+\.\d+\.\d+$/.test(record.source.tag) && sha.test(record.source.commit) &&
    /^(main|prerelease\/\d+\.\d+\.x)$/.test(record.source.branch) && integer(record.source.releaseId) && integer(record.source.publishRunId), "Invalid publication source");
  requireValue(/^v\d+\.\d+\.\d+$/.test(record.baseline.tag) && sha.test(record.baseline.commit) && hash.test(record.baseline.productDigest), "Invalid stable baseline");
  requireValue(hash.test(record.productDigest) && hash.test(record.changeDigest), "Malformed fingerprint");
  requireValue(typeof record.rationale === "string" && record.rationale.trim().length > 0 && record.rationale.length <= 10000, "Missing rationale");
  requireValue(Array.isArray(record.changes) && Array.isArray(record.sourceCommits) && Array.isArray(record.sourcePullRequests), "Expected scope arrays");
  requireValue(record.sourceCommits.every(value => typeof value === "string" && sha.test(value)) && record.sourcePullRequests.every(integer), "Invalid source references");
  requireValue(new Set(record.sourceCommits).size === record.sourceCommits.length && new Set(record.sourcePullRequests).size === record.sourcePullRequests.length, "Duplicate source references");
  if (record.mode === "selective" && (record.sourceCommits.length === 0 || record.sourceCommits.length !== record.sourcePullRequests.length)) {
    fail("E_SELECTION", "Selective approval requires one source PR for each ordered selected commit");
  }
  requireValue(record.candidatePullRequest === undefined || integer(record.candidatePullRequest), "Invalid candidate PR");
  requireValue(record.releaseCommit === undefined || sha.test(record.releaseCommit), "Invalid historical commit");
  requireValue(record.kind !== "historical" || record.releaseCommit !== undefined, "Historical approval needs exact release commit");
  if (record.kind === "historical") {
    fields(record.publishedTarget, ["tag", "commit", "branch", "releaseId", "publishRunId"]);
    const target = record.publishedTarget;
    const [major, minor] = record.targetVersion.split(".").map(Number);
    const branch = minor % 2 === 0 ? "main" : `prerelease/${major}.${minor}.x`;
    requireValue(target.tag === `v${record.targetVersion}` && target.commit === record.releaseCommit &&
      target.branch === branch && integer(target.releaseId) && integer(target.publishRunId), "Historical target publication must match the exact released tag/commit/branch");
  } else {
    requireValue(record.publishedTarget === undefined, "Target retry evidence belongs only to historical records");
  }
  requireValue(record.supersedes === undefined || (typeof record.supersedes === "string" && idPattern.test(record.supersedes)), "Invalid supersession");
  const paths = new Set();
  for (const change of record.changes) {
    fields(change, ["path", "oldEntry", "newEntry"]);
    entry(change.oldEntry); entry(change.newEntry);
    requireValue(!paths.has(change.path) && (change.oldEntry || change.newEntry) &&
      [change.oldEntry, change.newEntry].every(value => value === null || value.path === change.path), "Invalid changed entry");
    paths.add(change.path);
  }
  requireValue(record.changeDigest === digest(JSON.stringify(record.changes)), "Scope fingerprint does not match exact entries");
  validateBaselineDrift(record);
  validateHotfixSource(record);
}
/** Recorded main-vs-baseline drift (#303): exact changes only, stable promotions only. */
function validateBaselineDrift(record) {
  if (record.baselineDrift === undefined) { return; }
  requireValue(record.kind === "promotion", "Baseline drift belongs only to stable promotion records");
  const drift = record.baselineDrift;
  fields(drift, ["mainProductDigest", "changes", "changeDigest"]);
  requireValue(typeof drift.mainProductDigest === "string" && hash.test(drift.mainProductDigest) &&
    typeof drift.changeDigest === "string" && hash.test(drift.changeDigest) && Array.isArray(drift.changes), "Malformed baseline drift");
  for (const change of drift.changes) {
    fields(change, ["path", "oldEntry", "newEntry"]);
    requireValue(typeof change.path === "string" && change.path.length > 0, "Invalid baseline drift path");
    entry(change.oldEntry); entry(change.newEntry);
  }
  // Path/digest agreement is enforced by validateApproval (E_BASELINE_CHANGED) against git, not here.
}
function validateDisposition(record) {
  fields(record, ["schemaVersion", "id", "approvalId", "kind", "pullRequest", "mergeCommit", "issue", "rationale"], ["supersedes"]);
  requireValue([record.id, record.approvalId, record.kind, record.mergeCommit].every(value => typeof value === "string"), "Disposition identities must be strings");
  requireValue(record.schemaVersion === 1 && idPattern.test(record.id) && idPattern.test(record.approvalId) &&
    ["forward-port", "superseded-fix"].includes(record.kind) && integer(record.pullRequest) && integer(record.issue) &&
    sha.test(record.mergeCommit) && typeof record.rationale === "string" && record.rationale.trim().length > 0, "Invalid forward-port disposition");
  requireValue(record.supersedes === undefined || (typeof record.supersedes === "string" && idPattern.test(record.supersedes)), "Invalid disposition supersession");
}
function validateState(state) {
  validateConfig(state.config);
  requireValue(sha.test(state.authorityCommit) && Array.isArray(state.approvals) && Array.isArray(state.dispositions), "Invalid policy state");
  const approvals = new Map();
  for (const record of state.approvals) {
    validateRecord(record);
    requireValue(!approvals.has(record.id), "Duplicate approval ID");
    approvals.set(record.id, record);
  }
  const superseded = new Set();
  for (const record of state.approvals) {
    if (!record.supersedes) { continue; }
    const previous = approvals.get(record.supersedes);
    requireValue(previous && previous.targetVersion === record.targetVersion && !superseded.has(previous.id), "Invalid or ambiguous supersession");
    requireValue(previous.kind !== "hotfix" || record.kind === "hotfix", "Hotfix corrections must retain hotfix kind and maintenance obligations");
    superseded.add(previous.id);
    const chain = new Set([record.id]);
    let current = record;
    while (current.supersedes) {
      requireValue(!chain.has(current.supersedes), "Supersession cycle");
      chain.add(current.supersedes); current = approvals.get(current.supersedes);
    }
  }
  const targets = new Set();
  for (const record of state.approvals.filter(value => !superseded.has(value.id))) {
    requireValue(!targets.has(record.targetVersion), "Multiple active approvals for target version"); targets.add(record.targetVersion);
  }
  const dispositions = new Map();
  for (const record of state.dispositions) {
    validateDisposition(record);
    requireValue(approvals.has(record.approvalId) && !dispositions.has(record.id), "Unknown approval or duplicate disposition");
    dispositions.set(record.id, record);
  }
  const replaced = new Set();
  for (const record of state.dispositions) {
    if (!record.supersedes) { continue; }
    const previous = dispositions.get(record.supersedes);
    requireValue(previous && previous.approvalId === record.approvalId && !replaced.has(previous.id), "Invalid or ambiguous disposition supersession");
    replaced.add(previous.id);
    const chain = new Set([record.id]);
    let current = record;
    while (current.supersedes) {
      requireValue(!chain.has(current.supersedes), "Disposition supersession cycle");
      chain.add(current.supersedes);
      current = dispositions.get(current.supersedes);
      requireValue(current, "Unknown superseded disposition");
    }
  }
  const fixes = new Set();
  for (const record of activeDispositions(state)) {
    requireValue(!fixes.has(record.approvalId), "Multiple active dispositions for stable fix");
    fixes.add(record.approvalId);
  }
}
function loadPolicy(repo, authorityCommit) {
  const commit = resolveCommit(repo, authorityCommit);
  const entries = readEntries(repo, commit).filter(e => e.path.startsWith(".github/release-policy/"));
  function read(entry) {
    requireValue(entry?.mode === "100644", "Policy records must be regular files");
    try { return JSON.parse(readBlob(repo, entry.oid).toString("utf8")); }
    catch { fail("E_SCHEMA", `Invalid policy JSON ${entry.path}`); }
  }
  const config = read(entries.find(e => e.path === ".github/release-policy/config.json"));
  const approvals = []; const dispositions = [];
  for (const entry of entries) {
    if (entry.path === ".github/release-policy/config.json") { continue; }
    requireValue(/^\.github\/release-policy\/(approvals|forward-ports)\/[A-Za-z0-9.-]+\.json$/.test(entry.path), `Unregistered policy record ${entry.path}`);
    (entry.path.includes("/approvals/") ? approvals : dispositions).push(read(entry));
  }
  const result = { config, authorityCommit: commit, approvals, dispositions };
  validateState(result); return result;
}
function validateLedger(previous, next) {
  validateState(previous); validateState(next);
  requireValue(previous.config.repository.id === next.config.repository.id && previous.config.repository.fullName === next.config.repository.fullName, "Repository authority cannot change");
  for (const key of ["approvals", "dispositions"]) {
    for (const old of previous[key]) {
      const newer = next[key].find(record => record.id === old.id);
      if (!newer || JSON.stringify(canonical(old)) !== JSON.stringify(canonical(newer))) {
        fail("E_LEDGER", `Record ${old.id} is immutable; append an explicit replacement`);
      }
    }
  }
}
/** Select only terminal records in append-only supersession chains. */
function activeApprovals(state) {
  const superseded = new Set(state.approvals.map(record => record.supersedes).filter(Boolean));
  return state.approvals.filter(record => !superseded.has(record.id));
}
/** Select terminal reviewed dispositions without relying on ledger filename order. */
function activeDispositions(state) {
  const superseded = new Set(state.dispositions.map(record => record.supersedes).filter(Boolean));
  return state.dispositions.filter(record => !superseded.has(record.id));
}
function findApproval(state, targetVersion, productDigest) {
  validateState(state);
  const record = activeApprovals(state).find(value => value.targetVersion === targetVersion && value.productDigest === productDigest);
  if (!record) { fail("E_APPROVAL", `No active exact scope approval for ${targetVersion}; merge a separate policy approval PR`); }
  return record;
}
function buildApproval(repo, input) {
  const base = snapshot(repo, resolveCommit(repo, `refs/tags/${input.baselineTag}`));
  const candidate = snapshot(repo, input.candidateCommit);
  const source = snapshot(repo, input.source.commit);
  if (resolveCommit(repo, `refs/tags/${input.source.tag}`) !== source.commit) { fail("E_SOURCE", "Source tag has moved"); }
  validateSelection(repo, input);
  if (input.kind !== "hotfix" && input.mode === "full" && candidate.productDigest !== source.productDigest) {
    fail("E_SCOPE_CHANGED", "Full promotion must reproduce the published cutoff");
  }
  // Optional #303 drift: when main (the PR base) differs from the baseline tag, record that exact
  // drift and measure the candidate scope from main instead of from the tag.
  let baselineDrift; let scopeBase = base.commit;
  if (input.kind === "promotion" && input.baseCommit !== undefined) {
    const main = snapshot(repo, input.baseCommit);
    const drift = diffScope(repo, base.commit, main.commit);
    if (drift.changes.length > 0 || main.productDigest !== base.productDigest) {
      baselineDrift = { mainProductDigest: main.productDigest, changes: drift.changes, changeDigest: drift.changeDigest };
      scopeBase = main.commit;
    }
  }
  const scope = diffScope(repo, scopeBase, candidate.commit);
  const record = { schemaVersion: 1, kind: input.kind, mode: input.mode, targetVersion: input.targetVersion,
    issue: input.issue, source: input.source, baseline: { tag: input.baselineTag, commit: base.commit, productDigest: base.productDigest },
    productDigest: candidate.productDigest, ...scope, sourceCommits: input.sourceCommits, sourcePullRequests: input.sourcePullRequests, rationale: input.rationale };
  if (baselineDrift) { record.baselineDrift = baselineDrift; }
  if (input.candidatePullRequest !== undefined) { record.candidatePullRequest = input.candidatePullRequest; }
  if (input.supersedes !== undefined) { record.supersedes = input.supersedes; }
  if (input.kind === "historical") { record.releaseCommit = candidate.commit; record.publishedTarget = input.publishedTarget; }
  record.id = `approval-${record.targetVersion}-${digest(JSON.stringify(canonical(record))).slice(0, 20)}`;
  validateRecord(record); return record;
}
function validateApproval(repo, approval, base, head) {
  validateRecord(approval);
  const baseline = snapshot(repo, base);
  const drift = approval.baselineDrift;
  if (drift) {
    // Recorded drift (#303): main must still be exactly the recorded drifted product, and the
    // tag-to-main difference must equal the recorded entries (checked before the candidate scope).
    const actual = diffScope(repo, approval.baseline.commit, base);
    if (baseline.productDigest !== drift.mainProductDigest || actual.changeDigest !== drift.changeDigest ||
      JSON.stringify(actual.changes) !== JSON.stringify(drift.changes)) {
      fail("E_BASELINE_CHANGED", "Main drifted from the stable baseline differently than the recorded exact drift");
    }
  } else if (baseline.productDigest !== approval.baseline.productDigest) { fail("E_BASELINE_CHANGED", "Main product changed; refresh approval against current stable baseline"); }
  if (resolveCommit(repo, `refs/tags/${approval.baseline.tag}`) !== approval.baseline.commit ||
    snapshot(repo, approval.baseline.commit).productDigest !== approval.baseline.productDigest) { fail("E_BASELINE_CHANGED", "Recorded baseline tag/identity has changed"); }
  const candidate = snapshot(repo, head);
  const scope = diffScope(repo, base, head);
  if (candidate.productDigest !== approval.productDigest || scope.changeDigest !== approval.changeDigest) {
    fail("E_SCOPE_CHANGED", "Candidate product or supporting tests differ from approved exact changes");
  }
  if (resolveCommit(repo, `refs/tags/${approval.source.tag}`) !== approval.source.commit) { fail("E_SOURCE", "Published cutoff tag has moved"); }
  if (approval.kind !== "hotfix" && approval.mode === "full" && snapshot(repo, approval.source.commit).productDigest !== candidate.productDigest) {
    fail("E_SCOPE_CHANGED", "Candidate differs from full published cutoff");
  }
  validateSelection(repo, approval);
}
function validateSelection(repo, record) {
  if (record.mode === "selective" && (record.sourceCommits.length === 0 || record.sourceCommits.length !== record.sourcePullRequests.length)) {
    fail("E_SELECTION", "Selective approval requires one source PR for each ordered selected commit");
  }
  for (let i = 0; i < record.sourceCommits.length; i++) {
    if (!isAncestor(repo, record.sourceCommits[i], record.source.commit) ||
      (i > 0 && !isAncestor(repo, record.sourceCommits[i - 1], record.sourceCommits[i]))) {
      fail("E_SELECTION", "Selected commits must be ordered ancestors of the published cutoff");
    }
  }
}
async function verifySelection(repo, record, github, repository) {
  validateRecord(record);
  validateSelection(repo, record);
  if (record.mode !== "selective") { return; }
  for (let i = 0; i < record.sourcePullRequests.length; i++) {
    const pr = await github.pullRequest(record.sourcePullRequests[i]);
    if (pr.state !== "closed" || pr.merged !== true || pr.base.repositoryId !== repository.id ||
      pr.base.ref !== record.source.branch || pr.mergeCommit !== record.sourceCommits[i]) {
      fail("E_SELECTION", "Each source PR must identify its merged selected commit on the recorded prerelease line");
    }
  }
}
/** Prove the merged change carries the approved fix, and survives the cutoff. */
async function validateForwardPort(repo, state, disposition, github, cutoff) {
  validateDisposition(disposition);
  const fix = activeApprovals(state).find(record => record.id === disposition.approvalId && record.kind === "hotfix");
  if (!fix || fix.changes.length === 0) { fail("E_FORWARD_PORT", "Disposition requires a nonempty active terminal hotfix approval"); }
  validateRecord(fix);
  const pr = await github.pullRequest(disposition.pullRequest);
  const branch = cutoff ? cutoff.branch : state.config.activePrerelease;
  if (pr.number !== disposition.pullRequest || pr.state !== "closed" || pr.merged !== true || pr.mergeCommit !== disposition.mergeCommit ||
    pr.base.ref !== branch || pr.base.repositoryId !== state.config.repository.id || pr.head.repositoryId !== state.config.repository.id) {
    fail("E_FORWARD_PORT", "Disposition must identify its exact merged prerelease PR in this repository");
  }
  await github.mergedForwardPort(disposition);
  const merge = resolveCommit(repo, disposition.mergeCommit);
  const scope = diffScope(repo, resolveCommit(repo, `${merge}^`), merge);
  if (scope.changes.length === 0) { fail("E_FORWARD_PORT", "Merged disposition has no product/supporting-test effect"); }
  if (disposition.kind === "forward-port" && scope.changeDigest !== fix.changeDigest) {
    fail("E_FORWARD_PORT", "Forward-port merge differs from the exact approved fix; adaptations require an explicitly reviewed superseded-fix disposition");
  }
  if (cutoff) {
    if (!isAncestor(repo, merge, cutoff.commit)) { fail("E_FORWARD_PORT", "Disposition is absent from published cutoff"); }
    const retained = new Map(scopeEntries(repo, cutoff.commit).map(entry => [entry.path, entry]));
    const expected = disposition.kind === "forward-port" ? fix.changes : scope.changes;
    for (const change of expected) {
      if (JSON.stringify(retained.get(change.path) || null) !== JSON.stringify(change.newEntry)) {
        fail("E_FORWARD_PORT", `Published cutoff no longer retains disposition endpoint ${change.path}`);
      }
    }
  }
}

/** Fetch only exact GitHub-verified merge objects; no moving source-branch dependency. */
async function fetchDispositionObjects(repo, dispositions, github, repository) {
  const remote = `https://github.com/${repository.fullName}.git`;
  for (const disposition of dispositions) {
    const pr = await github.pullRequest(disposition.pullRequest);
    if (pr.state !== "closed" || pr.merged !== true || pr.mergeCommit !== disposition.mergeCommit ||
      !sha.test(pr.mergeCommit) || pr.base.repositoryId !== repository.id || pr.head.repositoryId !== repository.id) {
      fail("E_FORWARD_PORT", "Cannot fetch an unverified disposition merge");
    }
    git(repo, ["fetch", "--no-tags", "--no-recurse-submodules", remote, pr.mergeCommit]);
  }
}
/** Include already-tagged fixes on this stable line as well as changes after the baseline. */
async function validateMaintenance(repo, state, approval, github, mainCommit = state.authorityCommit) {
  validateState(state);
  const main = resolveCommit(repo, mainCommit);
  const line = snapshot(repo, approval.baseline.commit).version.split(".").slice(0, 2).join(".");
  let earliest = approval.baseline.commit;
  for (const fix of activeApprovals(state).filter(value => value.kind === "hotfix" && value.targetVersion.startsWith(`${line}.`))) {
    if (isAncestor(repo, fix.baseline.commit, earliest)) { earliest = fix.baseline.commit; }
  }
  if (!isAncestor(repo, earliest, main)) { fail("E_MAINTENANCE", "Stable baseline is not in main history"); }
  const commits = git(repo, ["rev-list", "--first-parent", "--reverse", `${earliest}..${main}`]).toString("ascii").trim().split("\n").filter(Boolean);
  const scopes = new Map(commits.map(commit => [commit, diffScope(repo, resolveCommit(repo, `${commit}^`), commit).changes]));
  const candidates = commits.filter(commit => scopes.get(commit).length > 0);
  const merges = await github.maintenanceBetween(earliest, main, candidates);
  // #303: after the baseline, a commit touching only recorded drift paths and not identified as a stable-line merge needs no hotfix registration.
  const driftPaths = new Set((approval.baselineDrift?.changes ?? []).map(change => change.path));
  const productCommits = candidates.filter(commit => !(driftPaths.size > 0 && isAncestor(repo, approval.baseline.commit, commit) &&
    !merges.some(value => value.mergeCommit === commit) && scopes.get(commit).every(change => driftPaths.has(change.path))));
  for (const commit of productCommits) {
    const parent = resolveCommit(repo, `${commit}^`);
    const merge = merges.find(value => value.mergeCommit === commit);
    const fixes = activeApprovals(state).filter(value => value.kind === "hotfix" && value.candidatePullRequest === merge?.pullRequest && value.targetVersion === merge?.version);
    let fix;
    for (const candidate of fixes) {
      try { validateApproval(repo, candidate, parent, commit); fix = candidate; break; }
      catch { /* Superseded scopes do not authorize this merge. */ }
    }
    if (!fix) { fail("E_MAINTENANCE", `Unregistered intervening stable change ${commit}`); }
    const disposition = activeDispositions(state).find(value => value.approvalId === fix.id);
    if (!disposition) { fail("E_FORWARD_PORT", `Stable fix ${fix.id} needs a merged forward-port or approved disposition`); }
    await validateForwardPort(repo, state, disposition, github, approval.source);
  }
}

module.exports = { activeDispositions, validateForwardPort, fetchDispositionObjects, activeApprovals, loadPolicy, validateLedger, findApproval, buildApproval, validateApproval, validateMaintenance, validateState, validateRecord, validateDisposition, verifySelection };
