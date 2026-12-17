---
title: Planning and replanning
sidebar_position: 15.1
---

# Planning and replanning

Start in **Activity → Briefing**, choose a destination and open **Planning preferences**.
Personal, project, Assistant and project-plus-Assistant each have separate settings, outlines and routines.
An assignment describes a bounded piece of work. An ongoing objective records up to 50 milestones across assignments. A plan preview does not start either one.

## Deploy

Use the same settings on API hosts and scheduling workers. The stock YAML is equivalent to the following example with `enabled` set to `false`.

```yaml
delegation:
  mode: observe
  planning:
    enabled: true
    maxReplansPerProblem: 3
    shadow: false
```

| Environment setting | Effect |
| --- | --- |
| `DELEGATION_MODE` | `off` disables delegation. Start with `observe` for tracking. Preparation and writes retain their separate capability checks. |
| `DELEGATION_PLANNING_ENABLED` | Enables the optional planning controls, versioned routines and links to active Insights goals. |
| `DELEGATION_MAX_REPLANS` | Integer from 0 to 10. Caps suggested successor depth. Zero suppresses automatic suggestions. Manual review remains available. |
| `DELEGATION_PLANNING_SHADOW` | Evaluates eligible transitions in the existing assignment save. Hides planning controls and suggestions. Independent of Insights shadow mode. |

The server advertises its limits through delegation capabilities. Feature-detect `planning` in the current Activity continuity response. A client can use legacy outlines against a server without the extension. Planning uses the current conversation's model and typed tools. Background retries and deterministic suggestions make no extra model calls. No new service, queue or worker role is required.

## From intent to evidence

```mermaid
flowchart TD
  A[Chat, voice or Activity] --> B[Authorize owner and destination]
  B --> C[Preview objective or resolve routine]
  C --> D[Review steps and requested permission]
  D --> E[Validate operations, grants, dependencies and limits]
  E --> F[Store proposal with revision]
  F --> G[Owner decision]
  G --> H[Scheduler refreshes evidence]
  H --> I{Ready?}
  I -->|Missing read| H
  I -->|Changed goal| J[Pause for review]
  I -->|Authorized effect| K[Reserve once and dispatch]
  K --> L[Verify receipt]
  L -->|Unknown| M[Reconcile without replay]
  L -->|Verified| H
  I -->|Complete| N[Record outcome]
  J --> O[Suggest successor]
  O --> D
```

1. In a regular conversation, use `find_work` before proposing duplicate work. Read [work lookup](./work-lookup.md) for ambiguity and Fresh behavior.
2. `plan_next_steps` accepts an objective and optional concrete milestones. `use_routine` resolves an existing routine. With suggestions enabled, the outline builder recognizes explicit pull requests, package versions and tagged releases. Ambiguous targets stay manual. Multiple independent checks can use `after none:`. Use `after 1,2:` on a read that requires both earlier steps.
3. Review the exact targets. Plain prose requires confirmation. The server validates a maximum of 16 distinct steps, dependency order, operation syntax, scope, permissions and expiry when preparing the proposal. Provider evidence can still be unavailable later.
4. `propose_delegation` carries the displayed `fromBriefing` object unchanged to create a proposal. The server rereads the source and compares revisions. Only one pending Activity preview exists per destination. Asking about an alternative in chat preserves a separate device's preview.
5. Start or authorize with the existing assignment command. An approval covers its reviewed inputs, revision and operation allowance. A chat acknowledgment does not authorize the next write. Use [delegated releases](./delegated-releases.md) for high-impact sequences.
6. The worker rechecks prerequisites, including receipts of already dispatched effects. It can retry reads and keep independent checks progressing. An unknown effect must be reconciled before continuing. Follow [recovery](./activity-recovery.md) if a source is unavailable.

### Planning around a changed goal

When creating an ongoing objective, choose an active Insights goal from the same destination. The Activity objective ID and Insights goal ID are distinct. The server pins a digest covering the linked goal, its revision, target time and ordered milestones. With plan suggestions enabled, outstanding exact read checks from a linked goal can join a tracking preview. For a change plan, inspect the suggested prerequisites and place them before any effect. A change between preview and proposal requires another review. A change during execution pauses the linked assignment before more effects. Review the revised goal and schedule before continuing. GAIA does not infer a new deadline or rewrite a commitment from an ambiguous email.

Automatic reconsideration is off by default. When enabled, failed or expired assignments, linked-goal pauses and changed audited outcomes can produce a revision-bound suggestion. The scheduler records a candidate with the assignment. The briefing shows up to eight eligible suggestions. Reading a suggestion does not replace a device's draft. Reviewing it regenerates the plan from current evidence. An unresolved dispatched action blocks the successor. Previous writes become historical evidence or prompts for manual review. A verified earlier output can supply an exact target for a new read. Approval and operation reservations stay on the original.

The limit counts successor depth, separate from deterministic read retries. If the problem persists, inspect the source or create a new plan manually. A paused original still exists. Stop it before starting overlapping work.

## SDK

```ts
import type { ActivityClient, ActivityDestination } from '@gaia-framework/core-sdk';

export async function previewRelease(activity: ActivityClient, scope: ActivityDestination) {
  const current = await activity.continuity(scope);
  if (!current.planning) return;
  const limit = Math.min(current.planning.limit, 2);
  const saved = await activity.updateContinuity({
    ...scope, action: 'planning', revision: current.revision,
    suggestPlans: true, suggestRoutines: true, autoReplan: limit > 0, maxReplans: limit,
  });
  if (saved.plan) return saved.plan;
  const preview = await activity.updateContinuity({
    ...scope, revision: saved.revision, action: 'plan',
    objective: 'Check example/core#42 and @example/sdk@2.0.0',
  });
  return preview.plan;
}
```

Use owner authentication for `GET` and `POST /api/v1/me/activity/continuity`. Omit unused destination IDs.
The `planning` mutation replaces all four preferences together. To link an objective, pass `insightGoalId` from `linkableGoals` on `objective`.
For a recommendation, send `plan` with its `assignmentId` and `assignmentRevision`. The returned draft includes preserved evidence, removed steps and explanations.
A 400 means the supplied values or limits were invalid. On 409, reload the latest revision and review changes. Never replay an approval against the new revision.

### When a dependency check waits

If a package step reports that the source is unavailable, check Insights for the same owner. For an npm lookup, the deployment and personal Insights settings must be enabled, out of shadow mode and unpaused. Include the dependency category, allow investigation in preferences and enable background investigations in Insights continuity. Enabling planning alone grants no provider access. GitHub checks also need access to the selected repository. Respect an owner's choice to leave these off.

After access is restored, choose **Check now** on the original assignment or let the next scheduled read run. GAIA verifies the package tarball against its recorded integrity without installing or executing it. A verified read cannot satisfy a separate manual confirmation.

See [routine versions](./parameterized-routines.md) and [reliability checks](./planning-evaluation.md).
