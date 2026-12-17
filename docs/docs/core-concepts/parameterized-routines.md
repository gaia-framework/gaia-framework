---
title: Parameterized routines
sidebar_position: 15.2
---

# Parameterized routines

Save a successful assignment in **Activity → Briefing → Routines**. Give it a name that distinguishes it from similar work in this destination. For example, save “Check the SDK release” after verifying a specific package. The next run can check another package version without copying the old target.

A routine is a reusable procedure. Saving one grants no permission to run it. The server checks access to the original assignment on reuse. If an audit later contradicts the result or the owner supplies corrective feedback, review the original before relying on it. Losing access to its source hides the routine.

## Resolve and review

- Use the parameter labels shown in the client. Identical values in the same typed slot can share a key across steps. Supply one exact value per key.
- Enter a new value to use it once. Save a version to retain it as a default. Avoid storing credentials or unrelated private details in labels or defaults.
- Leave a required value blank for a manual checklist. When one binding is missing, the server falls back for the entire routine. An older client that omits `inputs` always receives the checklist.
- Inspect the resolved steps, dependency order and requested permissions. The normal assignment parser runs before proposal creation. If your targets exceed the original operation allowance or need a different permission, create a new plan.
- A disabled routine cannot be previewed. Editing, restoring or deleting a routine invalidates its pending preview. Existing assignments and their receipts stay available.

On the web, enter a date in the displayed device time zone or choose **Enter exact timestamp** to supply an offset. Local times that skip or repeat when clocks change require a different time or an explicit offset. The editor preserves saved seconds and offsets until you edit the field.

Known slots include repositories, pull requests, checks, releases, package coordinates, exact commits, workspace paths, workflow identifiers, times with offsets and reminder messages. A reminder message occupies the final argument of a single command. It cannot add a second step. Unrecognized command layouts use manual prompts. No scripting, URL interpolation, patch reuse or expression evaluation is supported.

## Preview and save from a conversation

In a regular private chat or managed voice session, ask to preview the saved version. `get_briefing` supplies authorized names, IDs, versions, input labels and whether defaults are complete. It omits the values. To use those defaults at the owner's request, call `use_routine` with `routine` set to the exact title or known ID, and `useSavedDefaults: true`. A spoken title can end with the word “routine” and ignores capitalization. If two names could fit, the owner must choose. Partial, ambiguous or disabled names cannot select a routine. An empty `inputs` object has the same meaning for existing callers. Omit both for a checklist. Supplying a flag and inputs together is rejected. The preview includes the resolved steps. Distinguish the number of steps from the change limit. A release with seven publication operations can also include five checks.

For `use_routine`, supply the exact package coordinate (for example `express@5.1.0`) or an ISO timestamp with its offset. A malformed value returns `resolution: invalid_input`. No draft is created. Correct the format only when the owner already supplied the value, otherwise ask for clarification.

To save a draft with the complete saved defaults, use `propose_routine` with the exact `routineId`, `title` and `version`. This requires a managed Run with an explicit approval, active planning, matching destination and unchanged saved version. The server rebuilds the draft. The tool accepts no steps, grants or permission changes. For one-off inputs use `propose_delegation` with the unchanged preview reference including `routineDigest` and permission. Stale or edited previews need a fresh review.

Draft approval only saves the assignment. Review the exact repositories, tags, commits, dependency checks and limits in Activity before starting. Each proposed publication under review permission needs a separate confirmation. A call can end without cancelling the saved assignment. Direct voice connections without a managed approval path can preview when authorized and leave drafting to Activity. Fresh conversations have no access.

Open **Recent assignments** to see up to five accessible uses and the version used for each. Open an older version to inspect its stored defaults and availability before restoring it. A restore creates another version. A previous approval never transfers.

## Improve a routine

Enable outcome learning and routine suggestions in the same destination. The briefing compares observed uses of the current version with the saved source assignment. At least two separate successful uses must agree on a single additional verified check. For example, you might repeatedly insert a package availability check before the existing steps. A correction, a missing verification timestamp, an ambiguous insertion or inconsistent uses suppresses the suggestion.

Review the linked assignment before saving. Saving creates a separate routine with blank targets. You can choose a name, edit its defaults or remove the copy and return to the original. Forgetting a supporting lesson removes it from consideration. Turning off routine suggestions hides the recommendations. The comparison covers only the current outcome sample and cannot establish that the check caused a better result.

## SDK and HTTP

```ts
import type { ActivityClient, ActivityDestination } from '@gaia-framework/core-sdk';

export async function tryPackage(
  activity: ActivityClient, scope: ActivityDestination, routineId: string, coordinate: string,
) {
  const current = await activity.continuity(scope);
  const routine = current.routines.find(r => r.id === routineId);
  if (!current.planning || current.plan || !routine?.enabled) return;
  const parameter = routine.parameters?.find(p => p.kind === 'package');
  if (!parameter) return;
  return activity.updateContinuity({
    ...scope, revision: current.revision, action: 'plan', routineId,
    inputs: { [parameter.key]: coordinate },
  });
}
```

The shared [continuity endpoint](./autonomous-planning.md#sdk) accepts the following mutations. Include the latest destination revision with each mutation.

| Action | Required data | Result |
| --- | --- | --- |
| `routine` | Assignment ID, assignment revision and title | A saved outline. With planning enabled the initial version is 1. |
| `plan` | Routine ID, optional `inputs` | A preview. An empty object requests saved defaults. Explicit blank values clear individual defaults for this preview. |
| `editRoutine` | Routine ID, current `version`, `title`, `enabled`, complete `defaults` map | A new version. Use an empty map to clear defaults. |
| `restoreRoutine` | Routine ID, current `version`, previous `restoreVersion` | Copies the historical name, defaults and availability into a new version. |
| `deleteRoutine` | Routine ID | Removes this template and its saved versions. |

The current definition lives in `delegation_continuity`. The update, revision comparison and historical snapshot use one transaction. Historical entries are keyed by owner, destination, routine and version in `delegation_routine_revisions`. The latest 20 prior versions are retained. Restoring never rolls an assignment back. An old outline has no defaults and can be upgraded by saving a version. If another device edits the same routine, refresh before submitting again.

## Learning

Outcome learning and routine suggestions have separate controls. The server looks for matching steps among up to 100 eligible outcomes. Repeated successes can suggest a routine. Contradictory evidence in the group suppresses the suggestion. A suggestion never saves a routine or changes an existing definition. Save, edit and restore are explicit owner decisions.
