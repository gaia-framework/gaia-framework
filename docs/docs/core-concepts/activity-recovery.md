---
title: Activity recovery and qualification
sidebar_position: 16
---

# Activity recovery and qualification

Use this runbook with [Activity and delegated goals](./activity.md). Start with external writes disabled. Enable one connector at a time after you can identify its owner, admission, destination and independent receipt.

## What appears in Activity

Each read starts from the authenticated account. GAIA checks the current project, assistant and eligible source conversation. It excludes Fresh chats and unavailable destinations. Source details and actions stay behind the same authorization checks when opened from another device.

| Source | Root and lifecycle | Where to investigate |
| --- | --- | --- |
| Run | Top-level interactive run queued or running for at least 30 seconds, or with a visible status detail. Child runs remain under the parent. | Open the original chat for approvals, recovery and interruption. |
| Task | Task definition with a schedule, an active execution or a terminal state. A task associated with an assignment can remain active after preparation finishes. | Open Tasks and compare its schedule, execution, channel delivery and acknowledgment separately. |
| Watcher | One watcher per monitor. A quiet poll adds no item. Attention, pause and completion refer to the monitor. | Open Watchers to check the last observation and configuration. |
| Workflow | Top-level execution of an owned workflow in the same project. Child executions do not generate separate roots. | Inspect execution status, decisions and step receipts in Workflows. A successful execution may still require external evidence. |
| Goal | An eligible Insights goal with its milestone progress. | Open Insights to review dependencies and revisions. Refresh a changed plan before approving it. |
| Assignment | A proposed, active or finished delegation. Its linked task or workflow is grouped where possible. Independent child decisions remain visible. | Open the assignment for its revision, expiry, steps, evidence and outstanding decisions. |

Use the freshest revision of a duplicate row. Treat a partial response as incomplete coverage. A malformed state or a failed adapter can affect counts. The standard SQL readers walk successive windows of up to 400 rows. Continue with the returned cursor to reach older history. Recheck the source before concluding that a job disappeared. After reconnecting or receiving a change hint, refetch the authoritative page. An older client should leave unknown controls unavailable and refresh on a stale decision. Selecting a context item or claiming a handoff conveys no approval.

<a id="recover-a-personal-desk-action"></a>

## Recover a Desk action

Open [Desk](./integrations.md#desk) from Activity or Integrations as the original
owner. Desk decisions have their own receipts. Restarting an assignment worker cannot resolve them.

1. Reload the item after a disconnect. A stale decision (`409`) requires a fresh review. Check the
   current account, contacts, attachments and destination. Prepare a new review if the source changed.
2. For a connected item still `dispatching` after 30 minutes, reopen it. A read checks the operation
   ledger for the approved revision and records the available outcomes without repeating the write.
3. For `unknown`, check Sent, Drafts or the destination in the provider before acting again.
   A missing response can still mean the write succeeded. For a batch, check each message separately.
   Earlier changes can stand even if later messages failed or were skipped.
4. Treat a confirmed send as provider acceptance. Inbox delivery and a recipient's reply require
   separate evidence.

## Recover a worker

The scheduling host checks SQL every five seconds. The durable due time is on the assignment row. Losing an event, queue wakeup or client connection does not erase that time. The scheduling host must itself be running. Diagnose queue dependencies of each downstream service separately.

1. Check that the API and scheduler point to the same database, run compatible versions, share the same policy and have synchronized clocks. Confirm the configured scheduling role owns the loop.
2. Inspect backlog size, oldest due time and active leases. A sweep considers up to 32 eligible rows, oldest first within each owner. Owners get one row each before any gets a second. Each successful claim has a two-minute lease. A worker renews its live lease every 40 seconds during long evidence checks. A stale revision, replaced token or expired lease invalidates the worker result.
3. Allow a fresh worker to reclaim an abandoned lease. The candidate target is two lease periods plus one sweep interval, subject to provider latency and backlog. Avoid clearing leases manually.
4. If an action remains uncertain, look up its exact destination evidence. Admission consumes the UTC daily allowance even when the provider response is lost. A stale clock cannot roll the allowance back to an earlier date. Missing evidence keeps the action uncertain. Never retry a write solely because an acknowledgment is missing.

For a content-free backlog check, bind the same current Unix time in milliseconds to both parameters. The oldest due time is also in milliseconds.

```sql
SELECT COUNT(*) AS eligible, MIN(due) AS oldest_due
FROM delegations
WHERE due <= ? AND ("leaseUntil" IS NULL OR "leaseUntil" <= ?)
```

## Restore a snapshot or roll back

1. Take the service out of write traffic. Set `delegation.suspendWrites` and `workflows.suspendExternalWrites` on every API and worker replica. Stop old schedulers and hold downstream execution and delivery workers. Already accepted actions and existing reminders can still have effects.
2. Preserve the latest available approvals, allowance counters, execution IDs and provider evidence separately. Restore into isolation. A backup can predate a valid approval or a later revocation. Treat every restored grant as stale.
3. Keep the upgraded schema intact during a read-only rollback. Use a read-only database connection for inspection. Keep workers stopped on this copy. Dropping tables or columns can discard receipts, leases and spending history.
4. Before allowing reconciliation, verify current owner permissions and freeze affected accounts in Activity. A policy revision invalidates earlier conditional reminder grants. Keep downstream dispatch offline while comparing restored records with independent evidence. A scheduling repair can wake a previously accepted task.
5. For [delegated releases](./delegated-releases.md), check the original GitHub actor and operation receipt. A marked draft can be recovered by an exact, unique match. When no attributable receipt is available, investigate before proceeding. Do not replay a write to see whether it succeeded.
6. Reconcile the exact PR repository, author, branch revisions and marker, the reserved task ID and message schedule, or the workflow version and execution key. A similar title is insufficient. Preserve unknown outcomes for human review. Stop obsolete plans and inspect outstanding effects separately. If the restored record predates the action, never approve it again to reconstruct history.
7. Reconcile policy and spending since the snapshot. Reopen one affected action class at a time only after the operator and owner agree on any unresolved work. Keep unverifiable operations disabled.

## Repeat the qualification suite

From `packages/backend-core`, run the following with the repository Node version and installed workspace dependencies.

```sh
node --import tsx ../../node_modules/mocha/bin/mocha.js --no-config --timeout 15000 "src/modules/delegation/infrastructure/tests/{Recovery,Worker*}.test.ts"
```

The default uses fresh SQLite files. Repeat with `GAIA_ACTIVITY_TEST_POSTGRES` set to a disposable PostgreSQL test instance. The fixture creates and drops an isolated schema. Keep credentials outside logs and shell history. Set `GAIA_ACTIVITY_BENCHMARK=1` to report the p95 of 40 local delegation summary reads and check the 500 ms candidate target. This measures SQL and projection with synthetic authorization. Measure authentication, the other adapters and network delays separately on a representative deployment.

The suite kills an actual Node worker before dispatch, after a synthetic provider accepts, after receipt checkpointing and during verification. Two workers resume using separate database connections. A separate receipt ledger records every dispatch, including duplicates. Tests also restore an older assignment and policy snapshot, verify a migration and read-only database access, simulate a missed client update, and exercise 4,096 overdue jobs across 16 owners. Run a full infrastructure restore and provider rehearsal separately before widening rollout.

## Decide whether to expand

Use consented aggregate measurements per operation. Include the sample period, denominator, coverage and inaccessible observations. Keep titles, prompts, repository names, event details and identifiers out of metrics.

- Measure active roots, decisions, concurrent sources, and time from a blocked action to owner review. Compare automation users and occasional chat users separately.
- Record duplicate effects, unauthorized actions, false completions, unknown results, missed obligations, user corrections and cost per independently verified outcome. Separate planned deferrals, outages and later changes at the destination.
- Measure foreground recovery after reconnect, online time to agreement and provider latency separately. The candidate targets are ten seconds after a healthy reconnect and five seconds after an online change.
- Freeze the affected action class on any unauthorized disclosure, duplicate write or false verified completion. Keep low-volume operations under review until representative independent evidence supports expansion. Passing deterministic fixtures alone cannot establish field accuracy.

## Upgrade or roll back planning

Apply the additive delegation migrations with the existing migration runner before enabling planning on the API and scheduling hosts. Back up the continuity and delegation tables together. Versioned defaults are stored in `delegation_routine_revisions`. Existing unversioned routines remain checklists. A missing planning block means the client should use the existing briefing controls.

To roll back, disable planning on every host. Suspend writes and drain or stop assignments with new typed references before switching to a worker that cannot interpret them. Review uncertain effects at their original destinations. Keep the additive tables while older processes are running. Removing the revisions table discards restore history. Re-enable only after verifying migration status, the owner's destination, current access and outstanding reservations.

When no new plan appears, check the deployment ceiling, shadow setting, destination opt-in and successor depth. Review the most recent source revision and any unknown effect first. Reconnect a missing source before reusing its routine. See [reliability checks](./planning-evaluation.md).
