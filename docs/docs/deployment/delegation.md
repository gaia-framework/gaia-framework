# Operating delegated goals

Use [Activity](../core-concepts/activity.md) to review one owner's assignments, decisions and evidence. The backend persists each assignment and its pending Activity update together. The [scheduling host](./workers.md) reconciles due work and retries delivery. Standalone installations use the inline scheduler by default. Distributed installations use PostgreSQL and a BullMQ worker with the `scheduler` role. There is no separate delegation worker to start.

## Verify briefing delivery

Apply the delegation migrations on the shared database before restarting workers. Verify both `delegation_continuity` and `delegation_spoken_offers` exist. The client stores no provider credentials in a briefing. An older server can return 404 for the continuity resource. Keep the existing Activity feed available during upgrades.

- Start with **Inbox only**. Complete a manual assignment and check the signed-in owner’s notifications. Realtime refresh and inbox delivery use separate paths. A missed refresh can recover on the next authenticated read.
- For device alerts, enable Insights and its push channel, select **Decisions and issues** in the destination, and register an endpoint for an enabled provider. Check for a new decision after opting in. A device without a reachable provider can still miss delivery. The inbox is the durable record.
- Follow an `activity.updated` notification by its opaque notification ID and local `/activity/{assignmentId}` route. Verify that the authenticated owner can read the assignment. Never put a title, project name, source excerpt or authorization in the lock-screen message.
- A WinUI endpoint can advertise `activityNotificationType=raw` separately from `insightNotificationType=raw`. New clients verify the signed-in account and assignment before showing a raw update. Endpoints without this capability retain their configured notification type.
- If no alert arrives, check shadow mode, quiet hours, holds, daily capacity and earlier reservations for the same transition. Named Assistant notifications stay in the inbox. Project alerts need both source access and project notification permission. A delivery reservation records an attempt, not receipt by a person.
- For voice, use an eligible Personal call with voice and spoken briefings enabled. Test first with push off. Allow the generic prompt, then accept it before the one-minute expiry. Repeat in Fresh and verify silence. Use synthetic data so test recordings contain no personal details.

## Enable a private rehearsal

Use the same backend version, database and configuration on the API and scheduling hosts. Leave delegation off until migrations finish. A host with `delegation.mode` set to `off` skips the reconciliation loop, including pending notification retries.

### Docker Compose

For the repository's root or distributed Compose recipe, set these entries in `apps/backend/.env`. For an initialized [self-hosted installation](./self-hosted.md), use the host directory's `backend.env`. Check for conflicting overrides in local YAML or `GAIA_CONFIG_` variables. Recreate the API and worker containers using the installation's usual Compose command so the containers receive the changed environment.

```dotenv
DELEGATION_MODE=prepare
DELEGATION_DAILY_CHANGE_LIMIT=0
DELEGATION_SUSPEND_WRITES=true
```

The complete environment example is in `apps/backend/.env.example`. Keep provider credentials in the existing secret store. See [dependency preparation](../core-concepts/dependency-preparation.md) for the optional isolated resolver. The rehearsal needs no Docker socket inside GAIA.

### Helm

Chart version 0.13.0 adds an optional `delegation` values block. The default empty mapping preserves existing backend configuration. To manage the policy through the chart, layer `charts/gaia-backend/examples/values-delegation.yaml` after your regular values. This preserves the distributed profile's `extraEnv` list. The chart sets per-key overrides on the API and worker containers. Omitted delegation switches use the backend defaults. Remove other overrides for these keys before enabling the block.

```yaml
delegation:
  mode: prepare
  dailyChangeLimit: 0
  suspendWrites: true
```

Render and inspect the manifests before applying the change. The [Kubernetes installation guide](./kubernetes.md) covers the migration Job and worker roles. Check the effective configuration on each API and scheduler replica before enabling provider writes.

### Verify the rollout

1. Sign in as a test owner and open Activity. Confirm that preparation is available and changes are suspended.
2. Start a preparation with a future `wait` step and a manual check. Reopen Activity after the wait. Check the assignment ID and revision, then confirm the manual step. Review the resulting report.
3. For a write-enabled deployment, review [the capability switches](../core-concepts/activity.md#configure-a-deployment) and [release permissions](../core-concepts/delegated-releases.md). Enable only the required operations. Choose a nonzero daily ceiling, set `mode` to `execute` and clear the write suspension when ready. The global workflow write suspension and owner freeze also apply.

## Bound each assignment

A proposal can set `changeLimit` to an integer from 0 through 16. Omitting it sets the ceiling to the number of proposed write steps. Zero allows checks and stops before the first write. A lower ceiling than the number of planned writes pauses the assignment before the next change. Review earlier receipts in Activity. To continue, prepare a new plan containing only the outstanding work.

`changesUsed` counts admitted writes, including a request whose outcome is uncertain. A workflow invocation counts once regardless of its internal steps. The assignment ceiling lasts for the entire plan. The lower of the deployment and owner daily ceilings resets at midnight UTC. Neither an account reset nor a new approval restores an exhausted assignment.

The SQL transaction reserves the concrete operation target for the signed-in owner, records the approved step and charges the daily allowance together. Another assignment targeting the same reserved operation pauses without spending an allowance. A changed payload for the same resource also pauses. A new internal workflow run can proceed when the new plan was created after the earlier assignment completed. External reservations persist across plans. A local reservation cannot prevent a separate account or an unrelated application from acting directly at the provider.

## Monitor delivery and outcomes

Read `GET /api/v1/delegations/capabilities` using the owner's authenticated session. Its `metrics` object reports that owner's stored records. Older servers may omit the object. Keep these results private.

| Field | Meaning |
| --- | --- |
| `pendingNotifications` | Current assignments awaiting Activity publication, including leased updates. |
| `oldestPendingSeconds` | Age of the oldest pending revision, or zero when the queue is empty. |
| `retries` | Cumulative publication failures rescheduled for retained assignments. |
| `duplicateChangesBlocked` | Duplicate or conflicting admissions blocked by the owner's reservation ledger. |
| `completed`, `failed`, `uncertain` | Current assignment counts by status. These counts do not measure end-user delivery or completion of work outside the plan. |

The scheduler checks for work every five seconds when the previous sweep has finished. It takes up to 32 assignments and up to 32 pending notices per sweep, giving different owners a turn. Each notice has a two-minute lease. Failed attempts back off from five seconds to at most one hour. A newer revision replaces a pending update. A worker checks current access and revision again before sending. If access was revoked, it discards the notice.

A realtime event prompts clients to refresh. A stable notification ID prevents duplicate inbox entries for the same transition. Activity retries these handoffs independently of provider dispatch. A delivered update does not prove that the owner read the message. Check the original source for the outcome.

| Symptom | Investigation |
| --- | --- |
| Oldest pending age keeps rising | Verify scheduler ownership, database access, time synchronization, notification storage and user-event delivery. Check for `[Delegation] Reconciliation failed`. Restore service and let leases expire. |
| An item seems missing | Check its destination, Fresh status and current source grants. Inspect `partial` in the Activity response. Follow `nextCursor` with the same section until absent. A single page does not represent the whole history. |
| A duplicate change was blocked | Inspect earlier assignments and the provider. Verify the exact repository, revision, branch, release or reminder. Keep the reservation in place while investigating. |
| An outcome is uncertain | Read back the original receipt at the provider. Check the actual side effect before approving any follow-up. Replaying the request can duplicate an external action. |

## Upgrade, restore and roll back

1. Suspend new writes on every replica. Drain in-flight work and stop old scheduling hosts before migrating. Record outstanding external actions, then take a consistent database backup.
2. Run the normal backend migrations. The delivery migration indexes assignment status and backfills reservations from previously authorized steps. It does not replay old notifications.
3. Start matching API and scheduler versions with writes still suspended. Verify assignment counts, provider receipts, notification retries and owner limits. Complete the private rehearsal before reopening writes.
4. If a rollback is needed, retain the upgraded database and use a compatible read-only application while investigating. Removing delivery columns or the effect ledger discards pending updates and reservations.
5. After restoring an earlier snapshot, keep writes suspended. Inspect the provider for work accepted after the backup. Freeze affected owners, stop obsolete grants, review existing reminder schedules and reconcile outstanding receipts. A restored database may predate a successful external write. Resume only after checking for that gap.

For isolated verification, run the backend-core tests under `src/modules/delegation/infrastructure/tests` and `src/modules/activity`. The worker fixtures use temporary SQLite files by default. Set `GAIA_ACTIVITY_TEST_POSTGRES` to a disposable PostgreSQL database with schema-creation permission to exercise the second driver. Set `GAIA_ACTIVITY_BENCHMARK=1` to include the timed summary assertion. The recovery tests deliberately kill child workers at dispatch and verification boundaries. Keep these tests separate from live provider accounts.
