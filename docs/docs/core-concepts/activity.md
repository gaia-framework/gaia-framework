---
title: Activity and delegated goals
sidebar_position: 15
---

# Activity and delegated goals

**Activity** shows work for the signed-in owner. **Now** includes reviews and work in progress. **Monitoring** includes ongoing checks and schedules. **History** includes completed, expired, failed and stopped work. Opening a source takes you to its existing controls. Starting a second chat is optional.

Use [Insights](./proactive-intelligence.md) to decide what deserves attention. Use Activity to follow a specific plan over time. A suggestion, memory, approval on another assignment or model response never grants permission to act.

## Start with a private test

1. Set `delegation.mode` to `prepare` and start the API and scheduling host.
2. Open **Activity → Delegate a goal**. Choose **Monitor and prepare a private report**.
3. Add a line starting with `wait` followed by a future UTC timestamp, then a line such as “Check the release notes”. Use **Review plan** to inspect the steps.
4. Start the assignment. Close the client and reopen it after the wait. Confirm the manual step only after checking the notes.
5. Inspect the report. Manual steps are attributed to you. A checksum binds the report to the recorded evidence. It cannot prove the source was correct.

An unstarted proposal expires after one day or at its own expiry, whichever comes first. An assignment defaults to seven days and can run for up to 90 days. To revise an eligible plan, pause it, edit a replacement and review it. Starting the replacement stops its predecessor in the same database transaction. A plan that has already dispatched a change cannot be replaced this way.

## Configure a deployment

Place this block at the top level of the backend configuration. The example permits observation and private reports with explicit context transfer. The stock mode is `off`.

```yaml
delegation:
  mode: prepare
  context: true
  reminders: false
  selectedReminders: false
  drafts: false
  resolverImage: disabled
  releaseActions: none
  releases: false
  workflows: false
  suspendWrites: false
  dailyChangeLimit: 20
```

| Setting | Environment override | Effect |
| --- | --- | --- |
| `mode` | `DELEGATION_MODE` | `off` disables new assignments. `observe` permits tracking, `prepare` adds private reports, and `execute` allows separately enabled actions. |
| `context` | `DELEGATION_CONTEXT_ENABLED` | Enables selected references and one-time handoffs. |
| `reminders` | `DELEGATION_REMINDERS_ENABLED` | Allows a reviewed, one-time personal message in a dedicated chat when scheduled tasks are enabled. |
| `selectedReminders` | `DELEGATION_SELECTED_REMINDERS_ENABLED` | With reminders enabled, permits the owner to authorize one exact personal reminder in advance. |
| `drafts` | `DELEGATION_DRAFT_PRS_ENABLED` | Allows a reviewed draft PR between existing branches of a specifically authorized repository. |
| `resolverImage` | `DELEGATION_RESOLVER_IMAGE` | Immutable preloaded image for [isolated dependency preparation](./dependency-preparation.md). |
| `releaseActions` | `DELEGATION_RELEASE_ACTIONS` | Comma-separated GitHub operations. The default is `none`. |
| `releases` | `DELEGATION_RELEASE_PLANS_ENABLED` | Allow explicit plan-wide authorization for [delegated releases](./delegated-releases.md). |
| `workflows` | `DELEGATION_WORKFLOWS_ENABLED` | Allows review of an active, published workflow version with empty input in the same project. Workflow permissions and approvals still apply. |
| `suspendWrites` | `DELEGATION_SUSPEND_WRITES` | Suspends new dispatches. The workflow recovery switch `WORKFLOWS_SUSPEND_EXTERNAL_WRITES` also blocks delegated dispatches. |
| `dailyChangeLimit` | `DELEGATION_DAILY_CHANGE_LIMIT` | Per-owner admissions per UTC day, from 0 through 1000. Zero prevents new changes. A lost provider acknowledgment still consumes the reservation. |

Use identical settings on API and worker replicas. The scheduling host starts the reconciliation loop inline or on the dedicated scheduling worker according to the BullMQ durability configuration. It checks due rows every five seconds, reads up to 32 per sweep and claims two-minute leases. Active workers renew leases every 40 seconds while checking evidence. It does not call a language model while waiting. Existing model, task and workflow budgets apply to those services. The daily limit counts authorized dispatches, not money or the number of operations inside a workflow.

## Choose the least permission needed

| API value | Owner decision |
| --- | --- |
| `track` | Read supported evidence and confirm subjective steps yourself. |
| `prepare` | Also assemble a private, downloadable text report. |
| `review` | Start the plan, then review each action separately before it runs. |
| `release` | Review and authorize a specific sequence of release actions once. Use `authorize` at the exact reviewed revision. |
| `selected` | Review and explicitly authorize one final personal reminder. Only read checks, waits and owner confirmations can precede it. Use `authorize` instead of the general start endpoint. |

The account freeze in Activity blocks new changes. Pausing a plan or changing the account freeze invalidates a pending one-time permission. Check the refreshed plan and approve again if appropriate. Previously scheduled tasks and workflow executions have their own controls. Stop prevents further steps and requests supported cancellation. A dispatched effect can still finish.

## Owner controls

The dashboard shows account-wide totals and paged results. Continue with the opaque `nextCursor` from the same section until it is absent. A short page does not prove that older assignments are exhausted. Refresh from the first page to see newer work. Conversation tools intentionally return a short list of relevant, visible work.

A proposal may set `changeLimit` from zero through 16. New plans default to one admission per planned change. A replacement inherits the paused plan’s limit, including zero, unless the proposal supplies a new limit for review. Starting the replacement stops the paused plan. An admission counts even if the provider reply is lost. `changesUsed` persists across restarts and UTC day boundaries. Reaching the ceiling stops further changes. The daily allowance, deployment policy and per-plan limit must all allow the next operation. These are counts of admitted operations, not money, token limits or a cap on downstream workflow jobs.

`GET /api/v1/me/delegations/capabilities` includes owner-scoped `metrics` when supported. Inspect pending notifications, oldest pending age in seconds, retries, duplicate changes blocked, completed, failed and uncertain work. State and the pending update are written together. Delivery retries can coalesce newer revisions and never replay provider writes. Clients should re-read the assignment, even if a notification was missed. A sent update does not prove the device displayed it. See [deployment settings and recovery](../deployment/delegation.md).


In **Activity → Controls**, set a personal daily allowance or clear it to use the operator limit. Zero stops new changes. Reservations count even when a provider acknowledgment is lost. The counter resets at midnight UTC. Read the current count and limits from `GET /api/v1/me/delegations/capabilities`. The server enforces the lower limit during the same database transaction that admits the change.

Owners can turn off selected references and handoffs. The deployment must also allow context. Saving controls changes the policy revision, invalidating old codes, pending selections and advance approvals even after the setting is restored. Send the current `revision` and `frozen` values to `POST /api/v1/me/delegations/policy`. Omitted `ownerDailyLimit` and `contextAllowed` preserve the existing choices. A null limit restores the server allowance.

### Appointments

Choose an appointment in a personal plan. `GET /api/v1/me/delegations/appointments` lists eligible timed events over the next seven days from the owner's selected Insights calendars. The picker includes solo appointments without generating unsolicited meeting alerts. Treat an incomplete response as partial coverage. Use the exact returned label, which binds an opaque occurrence key and instant. The generated label omits the title and guest list.

### Dependent checks and private preparation

Each SHA must contain 40 lowercase hexadecimal digits. Prefix a read check with `after 1,2: ` to require fresh evidence from the first two steps. Use `after none: ` to mark an independent read check that may run before earlier work finishes. References must point backward. Any unresolved required step prevents completion. Effects still require prior steps in order and their own review.

[Dependency preparation](./dependency-preparation.md) checks package bytes, resolves supported dependency graphs and independently replays the diff. Inspect the private report and require a separate build check for compatibility. To create a branch from that diff, use a new [release plan](./delegated-releases.md).

### Reviewing outcomes

When a completed assignment offers **Check daily until expiry**, an owner can request an immediate read-only sample followed by daily samples until expiry. Follow-up compares current proof with the original record. A moved branch, reverted result or missing permission can change the observation. The original report stays intact. Stop ends sampling. Appointment reminders have their own earlier schedule.

One-tap feedback records **Wrong result**, **Already resolved**, **Bad timing** or **Wrong context**. It cannot grant authority, trigger a rerun or replace independent proof. Clients should offer only the returned actions. Keep the original assignment revision when submitting a correction and refresh on conflict.

See [Recovery and qualification](./activity-recovery.md) for the operating procedure and test boundaries.

## Supported steps

Enter one line per step. A plan accepts up to 16 distinct steps. Independent evidence before the next action may be collected together. An action or manual confirmation blocks later operations.

| Example | What GAIA checks |
| --- | --- |
| `pr owner/repo#42` | The exact pull request was merged. |
| `checks owner/repo#42 COMMIT_SHA Build` | The specified check on the requested 40-character commit and the current PR head. |
| `release owner/repo v2.0.0` | A published release at the specified tag. |
| `asset owner/repo v2.0.0 app.zip` | The named release artifact and size. Append `sha256:` and 64 lowercase hex digits to verify the exact bytes of an asset up to 32 MiB. A matching digest does not establish a platform signature. |
| `npm package@2.0.0` | Public registry metadata and the SHA-2 integrity of the compressed tarball, up to 32 MiB. Do not enter confidential names. |
| `artifact package@2.0.0 sha512-…` | The exact package bytes must also match the supplied full base64 SHA-512 digest. GAIA never extracts the archive. |
| `consumer owner/repo package@2.0.0` | An exact declaration in the root package manifest. |
| `lock owner/repo package@2.0.0` | An unambiguous resolution in a supported root lockfile. A build needs separate evidence. |
| `ready owner/repo#42 HEAD_SHA BASE_SHA` | Verify a pinned, clean pull request with approval, required checks and resolved discussions. List additional named checks separately. |
| `merged owner/repo#42 HEAD_SHA main MERGE_SHA` | Verify the exact two-parent merge and ancestry in the target branch. |
| `sync owner/repo SHA develop` | Check whether a specific commit is reachable from that branch. |
| `provenance owner/repo @org/sdk@2.0.0 latest SHA` | Verify the public npm distribution tag, archive and signed build identity. |
| `published owner/repo v2.0.0 SHA` | Verify publication and resolve the tag to the requested commit. |
| `build owner/repo SHA Build` | Verify the named GitHub Actions job at that revision. |
| `dependency owner/repo SHA packages/app name@1.2.3` | Check the workspace manifest and supported npm, pnpm or Yarn resolution. Use a dot for the root. |
| `patch owner/repo SHA [path] name@1.2.3` | Prepare a private root or workspace diff with up to six public packages. npm, pnpm and modern Yarn lockfiles are supported with the resolver. The default branch must match the commit. |
| `workspace RUN_ID` | Existing test evidence in a completed, approved workspace run in the same destination. This never launches a shell. |
| `wait 2030-02-01T14:00:00Z` | The timestamp must be within the plan window. Choose a suitable future date. |
| `remind 2030-02-01T15:00:00Z Check the results` | Scheduling of one personal message. Delivery and acknowledgment are distinct events. |
| `workflow WORKFLOW_ID` | Approval of the displayed workflow version, followed by execution status. External results need separate checks. |
| `draft-pr owner/repo feature main` | A reviewed PR with matching repository, author, branches, commit IDs and correlation marker. No automatic merge. |

For a meeting, select the verified current meeting in personal Insights. GAIA binds the occurrence, revision and original time. When a personal appointment precedes a verified reminder, follow-up checks run at most hourly with a final check 15 minutes before the meeting, within the plan expiry. A discrepancy asks for review. GAIA never silently reschedules the reminder. You can stop follow-up from Activity.

For a goal, use the action on the active goal. Other text is a manual milestone. Review the proposed types before starting.

GitHub requires the connected primary account, a selected repository in Insights, dependency checks and background investigation permission. The provider account must have write permission for a draft. The GitHub App and personal OAuth flow use different callbacks, respectively `/api/v1/integrations/github/app/callback` and `/api/v1/integrations/github/oauth/callback`. Match the full callback for the specific client ID. An allowed front-end return origin is a separate setting.

## SDK and API

Use an authenticated human session. Service accounts and API keys cannot manage these assignments. For a signed-in browser or Node client, the following function prepares a read-only plan. Call the returned start function only after showing the proposal to the owner and receiving confirmation.

```ts
import type { ActivityClient } from '@gaia-framework/core-sdk';

export async function preview(activity: ActivityClient) {
  const caps = await activity.capabilities();
  if (!caps.enabled) throw new Error('Delegation is disabled');
  const draft = await activity.propose({
    objective: 'Follow a release rehearsal',
    permission: 'track',
    steps: ['wait ' + new Date(Date.now() + 120_000).toISOString(), 'Read the release notes'],
  });
  const decision = { revision: draft.revision, requestId: crypto.randomUUID() };
  return { draft, start: () => activity.start(draft.id, decision) };
}
```

Read `GET /api/v1/me/activity/summary` and `GET /api/v1/me/activity?section=now`. Follow the opaque cursor within the same section. A nonempty `partial` means some sources are unavailable or outside the bounded window. Counts cover visible roots and exclude recognized children. Re-fetch after reconnect or an `activity.changed` hint. Never authorize a change from a notification.

Read `GET /api/v1/me/delegations/{id}` before presenting a decision. Submit the exact revision and a random request ID to the commands endpoint. Reuse the same request ID for transport retries of the same decision. A 409 requires refreshing and reviewing the current evidence. Do not automatically approve the next revision.

## Processing and recovery

```mermaid
flowchart TD
  Owner[Signed-in client] --> Router[DelegationRouter]
  Conversation[Eligible private chat or voice] --> Tools[DelegationTool]
  Tools --> Service[DelegationService]
  Router --> Service
  Service --> Store[(Knex assignment, policy and leases)]
  Worker[Scheduling host] --> Store
  Worker --> Service
  Service --> Evidence[Insights, GitHub and workspace evidence]
  Service --> Gate{Current owner approval and allowance}
  Gate -->|admitted| Source[Task, workflow or GitHub adapter]
  Source --> Receipt[Read back result]
  Receipt --> Store
  Store --> Feed[Activity and authenticated detail]
```

- `modules/activity` reads existing owner-scoped runs, schedules, watchers, workflows, goals and assignments. A source failure should show partial coverage.
- `modules/delegation` separates domain state, proposal validation, reconciliation, the HTTP and tool adapters, SQL storage and provider checks. Its migrations run with the backend. Keep schema and worker versions aligned.
- The `get_delegation` and `explain_outcome` tools read owner-authorized evidence. The latter separates the latest audit from the original outcome. `request_delegation_change` can propose a replacement for a paused, unexecuted plan after mandatory review. It cannot start it.
- A dedicated chat reminder shows delivery only after GAIA finds its exact task, scheduled execution, message and sent conversation receipt. Press **Acknowledge reminder** to record personal acknowledgment. A successful schedule, heartbeat or notification alone never counts.
- Chat and managed voice can read relevant assignments and propose a draft with approval. `control_tracking` accepts `start`, `pause`, `resume` or `stop` only for a read-only plan and its exact ID and revision. The owner must approve the displayed request. Direct realtime providers require a separate authenticated UI decision for tracking. If the client cannot display that decision, use Activity. A spoken answer alone cannot authorize it. They cannot authorize an external action. Fresh and subagent conversations are excluded. Personal, project and assistant destinations are separate.
- Explicit selections expire in one minute. Handoff codes work once for the same signed-in owner. They transfer an assignment reference, never browser credentials or approval. Dismissal and expiry require a new selection.

### Troubleshooting

| Symptom | Check |
| --- | --- |
| No progress after the due time | Confirm scheduling host ownership, the API and worker database, clock synchronization, lease expiry, enabled capabilities and the latest recorded source check. |
| Repository unavailable | Check OAuth identity, the specific Insights source and category, connected account access and investigation settings. Retry after restoring access. Never infer a deletion from a timeout. |
| Changed target or permission | Review the exact SHA, workflow version, account policy and occurrence time. Create a new plan for a changed action. |
| Uncertain dispatch | Inspect the destination and correlation receipt before taking action. Reconciliation reads back the original operation. Never replay a provider write just because the response was lost. |
| Restore or rollback | Suspend writes on all replicas before restoring a snapshot. Reconcile pending entries with each provider, invalidate outstanding grants and review existing schedules before enabling changes. A stale database alone cannot establish that a remote write never occurred. |

For qualification, run the tests under `src/modules/activity` and `src/modules/delegation` in backend-core. The recovery suite uses SQLite by default. Set `GAIA_ACTIVITY_TEST_POSTGRES` to a disposable PostgreSQL connection to run it in an isolated schema. The voice acceptance harness under `test/acceptance/insights` requires a configured test provider. Keep fixture credentials and recordings outside the repository.

[Delegated releases](./delegated-releases.md) covers operation syntax, exact approvals, provider permissions and recovery. Verify publication, distribution and deployment separately.
