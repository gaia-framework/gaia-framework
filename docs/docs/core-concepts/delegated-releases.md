---
title: Delegated releases
description: Plan GitHub operations, review exact targets and verify the results in Activity.
---

# Delegated releases

Use [Activity](./activity.md) to coordinate explicit checks and GitHub actions. Start with read checks. Connect the primary GitHub account and select every affected repository in Insights. Enable dependency checks and background investigations. The account needs push access and the appropriate provider permissions, including Actions write access for workflow runs.

## Enable specific operations

Use identical settings on the API and scheduler. This example allows an individually reviewed update on a new branch and a draft PR.

```yaml
delegation:
  mode: execute
  drafts: true
  releaseActions: apply-patch
  releases: false
  dailyChangeLimit: 5
```

Set `DELEGATION_RELEASE_ACTIONS` to a comma-separated subset of `branch,apply-patch,merge,tag,draft-release,rerun,dispatch,publish`. The default is `none`. Set `DELEGATION_DRAFT_PRS_ENABLED` separately for drafts. The [isolated resolver](./dependency-preparation.md) requires its own configuration. Check `GET /api/v1/me/delegations/capabilities` before presenting actions. Repository permissions can restrict the available operations further.

## Prepare a downstream change

1. Verify the producer's merge, release and package evidence with the required versions and integrity checks.
2. Choose **Monitor and prepare a private report** and add a patch against the consumer's current default-branch SHA.
3. Review the manifest and lockfile. Patch replay verifies the proposed edits. Require separate build or test evidence for compatibility.
4. From the completed patch, start a branch review. Choose a unique branch and optionally add a draft PR. Under **Ask before changes**, the branch and draft require separate decisions.
5. After GitHub review, create a new plan for the resulting PR number and revisions.

Replace the placeholder with the completed assignment's ID. Step numbers start at one.

```text
apply-patch example/client PREPARED_ASSIGNMENT_UUID 1 gaia/update-sdk
draft-pr example/client gaia/update-sdk develop
```

The source preparation must belong to the same owner, project and assistant. The new assignment inherits its access restrictions. GAIA regenerates the diff, creates a Git tree and commit and verifies the actor, parent, correlation marker and exact file changes before creating a new ref. A lost response while staging may leave an unreferenced object.

## Owner authorization

Use `review` to pause before each change. Optionally enable `DELEGATION_RELEASE_PLANS_ENABLED` to allow the owner to authorize several specified changes once. The `release` permission requires an explicit `authorize` command at the reviewed revision. Starting a plan, transferring a selection or requesting work in voice or chat cannot grant that permission.

Use release actions, checks and waits. Keep personal reminders, manual decisions and GAIA workflows in separate plans. A pause, changed policy or uncertain outcome withdraws automatic authorization. Review remaining actions individually. Stopping cannot undo work already sent. Each admitted change consumes one daily allowance, regardless of how many jobs it starts or how much those jobs cost.

## Supported steps

Use full lowercase 40-character commit IDs. Repository names are case insensitive. Branch and tag names retain their case.

| Step | Checks and effect |
| --- | --- |
| `branch owner/repo SHA release/1.2.3` | Create a new release or gaia branch from the current develop head, or a hotfix branch from main. Verify the exact new ref. |
| `apply-patch owner/repo UUID STEP gaia/topic` | Create a new branch from a completed preparation. Never overwrite an existing branch. |
| `draft-pr owner/repo gaia/topic develop` | Use existing branches or the result of an earlier patch branch step. Verify actor, revisions, destination and marker. |
| `merge owner/repo#42 HEAD_SHA main BASE_SHA` | Wait for an open, same-repository PR with current approval, resolved discussions, successful required checks and clean mergeability. Request a merge commit without bypass. Verify actor, both parents and ancestry. |
| `rerun owner/repo RUN_ID ATTEMPT SHA` | Rerun failed jobs and dependents once. Check the next attempt, triggering actor and conclusion. Jobs can repeat prior effects. |
| `dispatch owner/repo WORKFLOW_ID TAG SHA` | Run an active workflow with its defaults at an existing unambiguous tag. Verify ID, workflow, actor, event, revision and conclusion. Review secrets, cost and possible deployment effects beforehand. |
| `publish owner/repo DRAFT_ID TAG SHA` | Publish an existing draft at an existing tag. Review notes and assets in GitHub. Bind the contents and uploaded asset digests. Send the approved tag and commit with the publication request. Check the published release and tag independently. |

## Coordinate multiple repositories

Use the step numbers shown in the review. They start at one and refer only to earlier steps of the same plan. Replace uppercase placeholders with the exact revisions, PR numbers, workflow IDs and check names. Keep one line per step. The workflow must support dispatch with its default inputs. A tag may also trigger other workflows automatically. Review those triggers before enabling an explicit dispatch.

```text
merge org/core#42 HEAD_SHA main BASE_SHA
tag org/core v1.2.3 @1
draft-release org/core v1.2.3 @1
dispatch org/core WORKFLOW_ID v1.2.3 @1
build org/core @1 Verify fixture
publish org/core @3 v1.2.3 @1
published org/core v1.2.3 @1
provenance org/core @org/sdk@1.2.3 latest @1
merge org/client#16 CLIENT_HEAD_SHA main CLIENT_BASE_SHA
tag org/client v4.5.6 @9
draft-release org/client v4.5.6 @9
publish org/client @11 v4.5.6 @9
published org/client v4.5.6 @9
```

The dispatch in this example must actually publish the npm package. GAIA checks publication, and does not upload it. Remove that gate for a repository without a public package and renumber the following references. The client merge needs its own current approval and checks. The core SHA never becomes a client revision. Use separate, already reviewed PRs. A single plan can contain up to 16 steps.

- `@1` in a commit position resolves only after GAIA verifies the merge receipt. Supported positions include `tag`, `draft-release`, `dispatch`, `publish`, `published`, `build`, `sync` and `provenance`. With explicit `after` dependencies, include the referenced merge. Do not reorder steps without updating references.
- A linked tag must be new. A linked draft uses the same repository, tag and merge, with a generated title and notes. `@3` in the first publish step is its draft ID. The author, unedited notes, asset list and tag are checked again before publishing. Use a separate review for a customized draft.
- `provenance owner/repo PACKAGE@VERSION DIST_TAG SHA` reads the public npm registry. It checks the requested tag before and after verification, the tarball SHA-512, the signed SLSA v1 subject and the GitHub Actions workflow, repository ID, ref and revision. It checks the Sigstore identity and transparency evidence. See [npm provenance](https://docs.npmjs.com/generating-provenance-statements/). A missing or unsupported attestation, tag drift or unavailable verifier leaves the check unverified. Never send private package names to this gate.
- A dropped draft creation reply can be recovered when one unambiguous draft carries the same owner, assignment marker and target. A tag by itself or a recent workflow run does not prove who initiated a change. Inspect uncertain outcomes before proceeding.

## Evidence and recovery

GitHub's [merge API](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request) accepts an expected head. GAIA checks the target before and after merging. The [release update](https://docs.github.com/en/rest/releases/releases#update-a-release) and [workflow dispatch](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event) APIs cannot guarantee a transaction across refs, workflows and releases. Protect release branches and tags. A target can change after the final check. A detected mismatch blocks dependent work.

GAIA requests `make_latest: false` when publishing. GitHub can still show the first published release as Latest. The publication receipt verifies the named release and its tag. Check the repository’s latest release separately when that designation matters.

Use separate `published`, `asset`, `artifact`, `npm`, `dependency`, `build` and `sync` steps as appropriate. A successful workflow alone cannot prove delivery to registries, stores or deployment environments. Use a linked output for the supported operations below. For a future PR number, new approval, patch or other unbound input, start a separate plan once the target is known.

A lost workflow dispatch ID, branch confirmation or publication response leaves that operation uncertain. Where supported, GAIA can reconstruct a result from correlated evidence such as an actor-bound commit. It never automatically repeats an uncertain write. Follow the [recovery runbook](./activity-recovery.md) for worker outages and restores.

## Check a pull request created by an earlier step

For a pull request opened by step one, use `checks example/client#@1 HEAD_SHA validate`. The step number is one-based. Replace HEAD_SHA with the full lowercase commit hash. The same read binding works in `ready` and `merged`. If you supply explicit dependencies, include the earlier draft step. The server requires the reviewed draft's authorization, a verified receipt, an exact numeric PR number and the same repository. A future PR cannot become an authorized merge target through this reference. Review the actual PR separately.

For a dependency on a verified merge, use `dependency example/client @1 . @example/core@2.0.0` after the merge of that repository. A release step can only establish what its receipt verifies. Place required dependency, lockfile and CI checks **before** publication. A later check can detect an issue but cannot undo an earlier publication. See [planning and replanning](./autonomous-planning.md).
