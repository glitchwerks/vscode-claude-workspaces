# Versioning Policy

Claude Workspaces uses semantic versions and publishes separate stable and
pre-release channels through the VS Code Marketplace.

## Current channels

Current stable version: `0.14.0`, published from `v0.13.4` (#300).
The tag `v0.14.0` points at merge commit `b012b0b93d307eeb5e51234e55bac5fd793ecf6e`
(PR #301); Publish run 49197627529 published it under approval
`approval-0.14.0-acb359b5d6f9d481bfb1`
([GitHub Release v0.14.0](https://github.com/glitchwerks/vscode-claude-workspaces/releases/tag/v0.14.0)).
It is a full product-snapshot promotion of published `v0.13.4`
(annotated tag; peeled commit `7888e90236e82eeb8ace92d46fbea7356c4b2710`,
branch `prerelease/0.13.x`, GitHub Release 479889492, Publish run 49033236151).
Main-owned publication and guard authority is retained unchanged. Recorded
drift tooling for this release is tracked in #303 and #304.

Previous stable version: `0.12.0`, published from `v0.11.3` (#217). The
[publication receipt](https://github.com/glitchwerks/vscode-claude-workspaces/issues/217#issuecomment-6673727185)
records the exact source and matching Marketplace/GitHub package bytes. The
stable baseline for the 0.14.0 promotion was `v0.12.0`.

Latest published testing prerelease: `0.13.4`
([release](https://github.com/glitchwerks/vscode-claude-workspaces/releases/tag/v0.13.4); #297; #300).

Active development pre-release line: `0.15.x` (#308), on
`prerelease/0.15.x`. After stable 0.14.0 was published, 0.15.x was registered
(#308) and 0.13.x was retired as a development line; its published tags,
including `v0.13.4` (the source of stable 0.14.0), remain historical. Development
package 0.15.0 is initialized on that branch; main retains its stable package. The copying
companion (#215) is the primary feature of the promoted snapshot. Run, Run again,
C2 and direct companion answers remain deferred.

The validated 0.12.0 stable source is `c9ee964a671d29bf7e074fb3a41a5bb866cc91b1`;
the preceding published `v0.11.3` snapshot is
`ef5fd48f4b676881a8730afbf8e583e70565ca11` ([#217](https://github.com/glitchwerks/vscode-claude-workspaces/issues/217)).
Package preparation statements about 0.12.0 being unpublished are historical;
the publication receipt supersedes them. Stable 0.14.0 was promoted from the
validated published `v0.13.4` snapshot under separate promotion/publication
approval (#300).

Physical keyboard/layout/native queue acceptance (#145), original typing and
rendering failures (#180, #56), and broader activity/notification qualification
and the recurring macOS watcher concern (#158, #183), plus the `/clear` reply
capture follow-up (#288), remain open. Publication does not waive or close them;
their current release disposition is recorded in
[#215](https://github.com/glitchwerks/vscode-claude-workspaces/issues/215#issuecomment-7662908807)
(#300).

Published 0.11.0 provenance: immutable `v0.11.0` at
`dd3cd09f03fff5bfbeefde904d862a00eba848dc`, GitHub Release 429230332 and
successful Publish run 41085545251 (#183).

The published `v0.9.0` snapshot at
`61925e9c04408c8b3b5b5ef6e245c0786d0609e3` was promoted unchanged to stable 0.10.0
(PR #178). Exact historical approvals retain retries for both published versions
after this authority/line rollover (#183).

Historical promotion context (PR #178): Active pre-release line: `0.9.x` at
the published 0.10.0 cutoff. That line is now retired for new feature work;
the current development line is declared above (#220).

Recovery 0.8.1 uses the published `v0.7.2` snapshot at
`181370a25854fca78cc04129b6728bb3e6bbadc9`. Work after that cutoff is preserved
on `prerelease/0.9.x` at `a2c34a9ed63155dd5983a29f2568a34921eea88b` (PR #154).
The maintainer approved a narrow compatibility exception: preserve the shared
default-root and directed-import settings written by Marketplace 0.8.0,
persist them as schema v1, and drop the removed automatic-import preference
(#155, PR #156). Documentation table formatting is also corrected.
The maintainer explicitly authorized withdrawal of the GitHub `v0.8.0` release
and tag as a one-time exception; the Marketplace version is superseded by 0.8.1
without reusing 0.8.0 (#155).

See the [changelog](../CHANGELOG.md) for the changes included in each version.

## Release cadence

Develop and validate new features in an odd-minor pre-release line. Promote the latest validated odd-minor
pre-release after freezing its published tag and peeled commit, then use the
next even-minor stable version. Selection, conflict resolution, or compatibility
changes outside that snapshot require a separate exact scope approval (#157).
After stable publication, begin the next odd-minor pre-release line.

Stable maintenance fixes may increment the even-minor patch version when they
do not need a separate pre-release cycle. Additional validation or fixes within
a pre-release line increment the odd-minor patch version.

## Development branches

`main` contains the current stable even-minor line. New features for the next
odd-minor line branch from and return to `prerelease/MAJOR.MINOR.x` through
squash-merged pull requests. The active development branch is `prerelease/0.15.x` (#308).

Stable maintenance fixes use `hotfix/MAJOR.MINOR.PATCH` from `main` and return through an issue-linked, separately approved pull request (#157).

Regular-file `CONTRIBUTING.md` edits may use the main policy-documentation route
(#220). Its bytes remain in product and supporting-test fingerprints for
compatibility with existing exact-release approvals. Policy admission does not
waive publication-scope validation or admit executable/symlink document modes.
Forward-port each merged stable fix in a separate pull request to the active
pre-release branch. The forward-port branch starts from the active pre-release
branch and contains only the stable fix being carried forward.

For the recovery, `release/0.8.1` restores the published `v0.7.2` snapshot and
promotes that product code to stable. Subsequent feature pull requests target
`prerelease/0.9.x`; stable 0.8.x maintenance continues on `main`.

## Stable promotion

Create `release/MAJOR.MINOR.PATCH` from current `main`. Pin the published source
tag, peeled SHA, GitHub Release ID, and successful Publish run ID. Full promotion
reproduces that product snapshot while retaining main-owned publication and guard
authority. Selective promotion records each source PR and ordered selected squash commit; every
selected commit must be an ancestor of the published cutoff (#157).

Construct the candidate and prepare its version/changelog before computing the
approval. Merge that record through a separate `policy/ISSUE-description` PR to
main before the candidate can pass. The approval binds the baseline product,
resulting product, and exact product/supporting-test changes. It remains valid
across policy-only main updates. Another product fix or candidate/test edit needs
a refreshed approval with explicit supersession (#157).

When `main` already differs from the stable baseline tag by product or
supporting-test files, a promotion record may carry `baselineDrift`: the exact
changed entries between the baseline tag and `main`, the resulting `main` product
digest, and their change digest. The record's own scope is then measured from
`main` to the candidate. Validation requires `main` to still match the recorded
drift exactly, so any further product or supporting-test change to `main`, including
to a recorded file, invalidates the approval. Only exact drift is accepted; there is
no directory-wide exception. Policy-only `main` updates still do not invalidate it
(#303).

Selection or changed conflict/compatibility bytes require `--mode selective` or
`--mode compatibility`, a linked issue, rationale, exact changed entry identities,
and resulting fingerprints. There is no directory-wide exception. Records are
immutable; corrections append replacements using `--supersedes` (#157). Hotfix
correction chains must retain `kind: hotfix`; a historical retry or promotion
record cannot replace a hotfix obligation. Every hotfix record, including a
hand-written correction, must bind `baseline.tag` and `baseline.commit` to its
published preceding-patch `source.tag` and `source.commit`. Advancing the baseline
to the shipped fix would erase its maintenance interval and is rejected
(#157, PR #159).

After candidate review and checks, squash-merge it into main and create the
stable tag on that exact merge commit. Publication repeats merged-PR, published
cutoff, approved-scope, and maintenance-disposition checks before installation
and immediately before each Marketplace and GitHub Release write (#157).
Preflight rechecks protected main after evidence evaluation and requires its tip to
equal the selected automation authority commit; if main advanced after checkout,
restart publication with current trusted tooling before proceeding (PR #159).

### Prepare an approval record

Run these commands from a policy worktree based on current main after the tooling
is installed. Values below are explicit operator inputs obtained from the live
candidate and published source; the tool never selects a moving branch tip.

```bash
node scripts/prepare-release-approval.js prepare-promotion \
  --version "$TARGET_VERSION" --source-tag "$SOURCE_TAG" \
  --source-commit "$SOURCE_COMMIT" --source-branch "$SOURCE_BRANCH" \
  --source-release-id "$SOURCE_RELEASE_ID" --source-run-id "$SOURCE_RUN_ID" \
  --baseline-tag "$STABLE_TAG" --candidate-pr "$CANDIDATE_PR" \
  --issue "$PROMOTION_ISSUE" --rationale "$PROMOTION_REASON" \
  --output "$APPROVAL_FILE"
```

`--mode full` is the default. Selective mode also requires comma-separated
`--source-commits` and `--source-prs`, in matching order: each selected commit
must be the referenced PR's merge commit on the published source line. The guard
applies these rules to hand-written records too. Source publication must belong to the active
odd-minor line. Output must name a new JSON file directly inside
`.github/release-policy/approvals/`; it never overwrites. Without `--output`, the
tool prints the proposed record. Fetching evidence updates local Git objects and
refs, and does not publish or merge anything (#157).

```bash
node scripts/prepare-release-approval.js prepare-hotfix \
  --version "$TARGET_VERSION" --baseline-tag "$STABLE_TAG" \
  --baseline-commit "$STABLE_COMMIT" \
  --baseline-release-id "$STABLE_RELEASE_ID" --baseline-run-id "$STABLE_RUN_ID" \
  --candidate-pr "$CANDIDATE_PR" --issue "$FIX_ISSUE" \
  --rationale "$FIX_REASON" --output "$APPROVAL_FILE"
```

After merging a hotfix, forward-port it in a separate active-prerelease PR.
An open PR does not complete the requirement. Once merged, append its disposition
through another policy PR:

```bash
node scripts/prepare-release-approval.js record-forward-port \
  --approval-id "$HOTFIX_APPROVAL_ID" --pr "$FORWARD_PORT_PR" \
  --issue "$FIX_ISSUE" --rationale "$FORWARD_PORT_REASON" \
  --output "$DISPOSITION_FILE"
```

Choose the active terminal hotfix approval ID after any `--supersedes` correction
chain. Both normal forward-ports and reviewed replacement dispositions reject
inactive approval IDs before authoring output; policy admission applies the same
rule to hand-written new records. Previously committed obsolete dispositions
remain immutable history and do not fulfill the current approval's obligation
(#157, PR #159).

Disposition output belongs in `.github/release-policy/forward-ports/`. Use
`--supersedes-fix` only for an explicitly reviewed merged replacement fix. Normal
forward-ports must reproduce the complete approved product/supporting-test diff
against the actual merge parent; unrelated, partial and no-effect PRs fail. Adapted
or replacement implementations require the separate superseded-fix route and its
reviewed rationale. Publication verifies that the approved endpoints (or reviewed
replacement endpoints) are still present in the frozen cutoff; a later revert
blocks promotion. Authoring, policy admission and publication share this proof
(#157, PR #159). Before
promotion, every applicable stable fix needs a merged disposition contained in
the frozen cutoff, including fixes already present in the stable baseline.
Missing evidence or an unregistered stable change blocks promotion (#157).
## Tag source rules

Odd-minor tags must belong to the matching `prerelease/MAJOR.MINOR.x` branch.
Even-minor tags must belong to `main`. For example, `v0.7.0` must be contained
in `prerelease/0.7.x`, while `v0.8.1` must be contained in `main`.

Before installing dependencies or publishing, the Publish workflow requires
the tag to match `package.json`, a nonempty matching changelog section, and tag
commit ancestry in the authorized source branch. A tag name alone is not proof
of its source. Main-owned scope preflight adds exact approval/publication checks.
Current publication requires matching main-owned publication authority, including
the excluded policy tests and helpers that npm test executes. Product-route PRs
cannot add, edit or delete those files; update them through a separate main policy
PR and synchronize before publication. Non-document modules under docs are also
authority; Markdown/image documentation edits retain the policy route (#157, PR #159).
Stable release/hotfix admission and stable publication also bind every excluded
policy workflow (`ci.yml`, `publish.yml`, `release-guard.yml`) and the normalized
`package.json` `scripts.test:release-policy` command to protected main. Changing,
adding or deleting them requires a reviewed main policy PR; an exact product
approval cannot authorize CI no-ops. Ordinary feature PRs and odd-minor publication
retain normal review for CI/test-command changes, while publish/guard authority
remains main-owned. Exact previously published historical retries retain their
verified immutable target exception (#157, PR #159).

Register new lines through a main policy PR and synchronize that authority into
the prerelease branch (#157).

To inspect a tag without publishing, use its isolated checkout as `SOURCE_DIR`
and run current main's tooling:

```bash
node scripts/validate-release-source.js "$TAG" \
  "$SOURCE_DIR/package.json" "$SOURCE_DIR/CHANGELOG.md" "$SOURCE_DIR"
```

This retains the four CLI arguments and runs no package build or publication.
Missing objects/evidence, moved tags, wrong versions, stale approvals, and changed
scope fail closed. Refresh/rebase or prepare an explicit replacement approval;
do not substitute a branch tip (#157).

## Rollback and recovery

If a selective cherry-pick or full promotion conflicts, stop the operation and
resolve it manually. Abort the operation when the candidate cannot be made
correct; update or recreate the short-lived candidate branch and pull request
instead of changing `main` or the pre-release branch directly.

Treat release tags as immutable. If validation finds incorrect version,
changelog, or ancestry data, fix it on the authorized source branch, increment
the patch version, and create a new tag. Do not move or reuse the rejected tag.
If validation passed and publication failed for a transient reason, rerun the
Publish run, or dispatch with `gh workflow run publish.yml --ref "$TAG" -f tag="$TAG"`
so the dispatched ref and tag input identify the same immutable commit. Main-ref
dispatches with another tag input fail. Manual-run approval evidence also requires
the successful validated-source step naming that exact tag and SHA; older manual
runs without it cannot qualify (#157;
https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_dispatch,
fetched 2026-10-10). Historical retries require exact verified records: v0.7.2 at
181370a25854fca78cc04129b6728bb3e6bbadc9 and v0.8.1 at
1a309056b57409fee02f0272d53d1f7ec413af83 are seeded. The 0.11.x registration also
retains v0.9.0 at 61925e9c04408c8b3b5b5ef6e245c0786d0609e3 (Release 421342786,
successful Publish run 39879508021) and v0.10.0 at
ad53ab59166ae0dad77efd0f8f35044ee15487dd (Release 426152545, successful Publish
run 40611394437). Exact Release/tag/channel and successful Publish SHA evidence
was reverified for #183 on 2026-10-28:
https://github.com/glitchwerks/vscode-claude-workspaces/releases/tag/v0.9.0,
https://github.com/glitchwerks/vscode-claude-workspaces/actions/runs/39879508021,
https://github.com/glitchwerks/vscode-claude-workspaces/releases/tag/v0.10.0 and
https://github.com/glitchwerks/vscode-claude-workspaces/actions/runs/40611394437.
Other historical retries need separate verification and approval. Each historical record requires structured
publishedTarget evidence naming the target tag, exact release commit, channel branch,
GitHub Release and successful Publish run. Admission and retries verify the target
before accepting its source evidence. Retired source branches can be absent only in
that proven historical route; ordinary promotion retains branch containment.
Withdrawn v0.8.0 stays rejected
(#155, #157).

## Install from the Marketplace

Install the stable channel:

```bash
code --install-extension cbeaulieu-gt.vscode-claude-workspaces
```

Install or switch to the pre-release channel:

```bash
code --install-extension cbeaulieu-gt.vscode-claude-workspaces --pre-release
```

## Build a channel-specific VSIX

Install the exact dependencies, then run the packaging command that matches the
package version's channel:

```bash
npm ci
npm run package:stable
```

```bash
npm ci
npm run package:prerelease
```

Even minor versions use `package:stable`; odd minor versions use
`package:prerelease`. The channel guard rejects mismatched commands. Both
commands write the Windows x64 package to
`dist/claude-workspaces-win32-x64.vsix`; files under `dist/` are generated and
are not committed.

## Publication

Pushing a `vMAJOR.MINOR.PATCH` tag runs `.github/workflows/publish.yml`. The
workflow verifies that the tag matches `package.json`, derives the channel from
the minor version, validates and packages the extension, publishes it to the
Marketplace, and creates or updates the matching GitHub Release.

Full promotion reproduces the published prerelease product after root version
normalization. Separately approved exceptions bind their exact product/test
scope. Recovery 0.8.1 adds only the approved settings compatibility exception to
the published 0.7.2 snapshot. Later features and corrections were retained in
the 0.9.x pre-release line during that recovery (#155, PR #156). New development
now targets the registered 0.15.x line (#308).

The guard uses a native organization workflow rule scoped to this repository and
selecting `.github/workflows/release-guard.yml` from protected main. It reads
candidates as Git objects, installs no candidate dependencies, and receives
read-only contents/pull-request/Actions/Issues permissions. Issues read validates
approval/disposition references (#157; https://docs.github.com/en/rest/issues/issues#get-an-issue,
fetched 2026-10-10). Its ordinary branch filter is not
a status-check exemption: native required workflows ignore event filters. Keep
all five quality checks and branch protections; strict freshness and live
bypass/retarget probes are part of activation (#157;
https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/troubleshooting-rules,
fetched 2026-10-10).

Installation, authority synchronization, activation, and live receipts are tracked
in #157. The workflow's presence or a similarly named green candidate job does not
prove the native rule is active. Administrators who can change rules remain the
policy authority (#157).

Main's reviewed queue tooling authenticates a complete queue snapshot, the
original open same-repository PR and exact main/group refs. The initial approved
limit is one PR in the entire queue; additional entries reject and can be
dequeued before retrying the same PR. Prerelease targets retain ordinary strict
PR validation (#157; approved queue amendment).

The original source branch and PR number determine route and approval. The
prospective commit/current main determine version, scope, ledger and maintenance.
An isolated Git object merge proves exact full-tree identity without candidate
checkout, dependencies, drivers, filters or hooks. Fresh queue, PR, ref, authority
and tree checks precede success. All five existing CI checks run on merge groups,
and required guard runs cannot cancel each other. Publication still requires the
original PR's final merged squash commit, never a temporary queue SHA (#157;
scripts/check-release-pr.js; scripts/release-enforcement/queue.js;
scripts/release-enforcement/evaluate.js).

Tooling presence is not activation. Authenticated live singleton membership/OID
mapping, job-token read scopes, native required-workflow/check associations,
retarget/stale/spoof rejection and final squash identity remain rollout gates.
Queue rejection preserves the PR and branch; correct and requeue. Missing proof
keeps main blocked; do not weaken rules or add a bypass to recover (#157;
docs/superpowers/specs/2026-10-11-release-merge-queue-design.md).

Current Publish preflight receives `GH_TOKEN` from the job token and reads
Actions/pull-request evidence with explicit read permissions. Maintenance PR
lookups cover only product/supporting-test commits identified from local Git,
preserving fail-closed checks for unregistered changes while avoiding one API
request per policy-only commit. Existing historical entry workflows retain the
four-argument CLI and use these narrower reads if no token is supplied (#157;
https://docs.github.com/en/rest/actions/workflow-runs#get-a-workflow-run,
https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api,
fetched 2026-10-10).

Disposition corrections remain append-only: `record-forward-port --supersedes
<disposition-id>` replaces a record for the same hotfix approval, while
`--supersedes-fix` identifies a reviewed replacement implementation. They may be
used together. Each hotfix has exactly one terminal disposition; ambiguous,
cyclic, dangling, or forked chains fail validation regardless of filename order.
Promotion verifies the terminal disposition's exact merge and retained cutoff
endpoint (PR #159, #157).

Current publication tooling fetches immutable approval source/baseline tags,
without requiring obsolete approval source branches. A historical prerelease
retry may omit its retired branch only after its exact target Release/Publish
proof passes; ordinary prerelease releases still require active source ancestry.
Legacy workflows are frozen at their tags: v0.7.2's Publish workflow at
181370a25854fca78cc04129b6728bb3e6bbadc9 still fetches
`prerelease/0.7.x` before modern preflight. Preserve that remote ref for legacy
v0.7.2 tag-entry retries. v0.8.1's legacy entry requires `main`; modern tooling
does not additionally require its old 0.7 source branch. This compatibility
boundary does not authorize moving tags or deleting refs (PR #159).
