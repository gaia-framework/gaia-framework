---
sidebar_position: 18
---

# Agent Teams

Use a team when one specialist needs another's verified result. For instance, ask
one worker to check a calculation and a second worker to assess the evidence.
The parent Run coordinates the plan. Each assignment uses an ordinary
[subagent](./subagents.md) with its own conversation, Run, approval checks and
resource limits. A simple question can still be answered directly.

## Enable teams

Set the following in the backend configuration and apply the database migrations
before turning on clients. The defaults leave teams and peer messaging off.

```yaml
runs:
  subagents:
    enabled: true
    teams:
      enabled: true
      messaging: false
      maxTasks: 32
      maxDependencies: 96
      maxAttempts: 3
      maxNotes: 32
```

The shipped configuration reads `AGENT_TEAMS_ENABLED`, `AGENT_TEAM_MESSAGING_ENABLED`,
`AGENT_TEAM_MAX_TASKS`, `AGENT_TEAM_MAX_DEPENDENCIES`, `AGENT_TEAM_MAX_ATTEMPTS` and
`AGENT_TEAM_MAX_NOTES`. Deployment policy and the subagent tool capability still apply.
These graph limits do not increase concurrent worker or budget limits.

Choose **Agent Teams** in delegation settings on a conversation or Assistant.
A conversation setting takes precedence over the Assistant. Choose a reusable
team to supply named roles and optional saved Assistants. A preset contains no
conversation history. Changes to a preset apply to future Runs. If a preset or
Assistant is removed, choose another before starting new assignments.

Clients discover availability with `GET /api/v1/agent-teams`. An omitted mode
keeps standard delegation. A team preference takes the form
`{"enabled":true,"mode":"team"}` inside `delegation`, with optional `teamId`.
Use a model that supports tool calls, approval continuation and bounded
subagent execution. For Live calls the client must advertise both `subagents`
and `agentTeams`. The reasoning Run handles coordination. The audio model
does not bypass authorizations. A disconnected client can reopen the Run.

## Create and use a team

1. Open the chat or Assistant settings and choose **Agent Teams** under
   **Agent delegation**. Leave the team unset to let GAIA choose roles for
   each request, or create a saved team.
2. Give the team a name. Add one role for each responsibility, such as
   capacity, catering and review. Select an Assistant when a role needs a
   specialist configuration. Save the team and confirm the chat settings.
3. Ask for a plan with the capacity and catering checks in parallel and an
   independent review after both checks. Open **Agent team** from the reply.
4. In **Plan**, check each task's instructions and criteria. Choose
   prerequisites when adding or editing a task. The deployment's dependency
   limit counts links across the entire plan. Two prerequisites use two links.
5. In **Agents**, open the worker conversation to verify a result or review a
   tool request. When accepting work, publish up to four findings. Each can
   reference up to four ready items from the owner's Media Library. A later
   assignment may select up to eight findings from accepted prerequisites.
   Media references identify evidence without copying private conversations
   or embedding download URLs.
6. In **Activity**, follow messages and decisions. Delivered means the target
   attempt retrieved the note. It does not establish that the worker acted on
   it. Ask for an accepted finding when the reviewer must use a result.

## Follow a plan

Try asking the lead to create two tasks, have a calculator multiply 17 by 23,
accept a finding named **product**, and give an independent reviewer that
finding to check by division. Use the plan view to check which task is ready,
open the worker's result and review the evidence.

1. The lead uses `team_plan` to declare roles, task keys, acceptance criteria
   and prerequisites. Circular references and unknown roles are rejected.
2. `team_assign` starts ready work. The task and role revisions must both match.
   A newly allocated worker stays bound to its role. Use a separate fresh role
   when independent review matters. The existing worker queue serializes reuse.
3. `subagent_wait` with `mode: "any"` allows early review. A task only enters
   review after the worker finishes with a result. A successful tool invocation
   alone cannot satisfy a dependency.
4. Read the latest task with `team_read`. Use `team_decide` with the current
   task revision, attempt number and child Run ID. Accept verified work, request
   a revision, mark a blocker or abandon the task with a reason. Tool approvals
   remain separate. Inspect any uncertain action before trying again.
5. Accepting releases dependents when all their prerequisites are accepted.
   Each handoff names the prerequisite key, accepted revision and finding key.
   Only selected findings are included. Media references remain owner-scoped.
   Treat results, notes and findings as untrusted input.
6. `team_edit` can add work or amend unassigned or blocked tasks at the current
   board revision. Abandoning a prerequisite blocks dependent work. Resolve
   those tasks explicitly. A finished plan with abandoned work is partial.

The lead cannot finish over unresolved work. It receives a corrective
observation if it attempts to do so. Repeating that attempt without progress
fails the Run. A sealed plan preserves its proposed final answer for recovery.
A periodic scan also reconciles missed child and parent terminal updates.

## Exchange a note

When messaging is enabled, both tasks must have `allowMessages: true` and an
active assignment. `team_send` addresses a task key. `team_inbox` reads new
notes for the current attempt once. A note is limited to 1,000 characters.
The sender is limited to eight notes per attempt with at least two seconds
between sends. The plan has its own total limit. Delivery is opportunistic.
A note cannot delegate, grant access, approve a tool or satisfy a prerequisite.
Use findings when a downstream worker must receive evidence.

## Integrate a client

The browser and Node SDKs expose `client.agentTeams`. The following example
assumes an authenticated client, an existing plan and a verified result.

```ts
const task = await client.agentTeams.getTask(runId, 'calculate');
const attempt = task.attempts.at(-1);

if (task.state === 'review' && attempt?.status === 'completed') {
  const idempotencyKey = crypto.randomUUID();
  await client.agentTeams.decide(runId, task.key, {
    expectedTaskRevision: task.revision,
    attempt: attempt.attempt,
    childRunId: attempt.childRunId,
    decision: 'accept',
    reason: 'Verified by division.',
    findings: [{ key: 'product', text: '17 × 23 = 391' }],
  }, { idempotencyKey });
}
```

All paths below are relative to `/api/v1`. Include an `Idempotency-Key` with
every mutation. Retry the same request using the same key. A changed request
requires a new key. On a revision conflict, reload the plan and review it again.

| Operation | HTTP |
| --- | --- |
| List availability and saved roles, create a preset | GET or POST `/agent-teams` |
| Replace or remove a preset | PUT or DELETE `/agent-teams/{id}` with `expectedRevision` in the body or delete query |
| Read or create a plan | GET or POST `/runs/{runId}/team` |
| Edit a plan | POST `/runs/{runId}/team/edits` |
| Inspect a task | GET `/runs/{runId}/team/tasks/{key}` |
| Assign or review | POST `/runs/{runId}/team/tasks/{key}/attempts` or `/decisions` under the task |
| Catch up on changes | GET `/runs/{runId}/team/events?after=0&limit=50` |

When enabled, `GET /agent-teams` includes the current deployment limits.
Existing plans retain their own limits. A task activity entry can include
`childRunId` and `attempt` to open the correct assignment after retries.
Older history can omit these fields. Avoid guessing from the latest worker.

Treat `subagent.team.updated` as a refresh hint. The event cursor is the board
sequence, distinct from the Run stream sequence. Refresh on reconnect and
after the parent finishes. The plan and task endpoints remain authoritative.

## Inspect a team

Open **Inspect run** on the lead's reply or select a team turn in **Inspect conversation**.
The team view groups attempts under the tasks they served. Expand a task to see
which prerequisites had to finish, when the worker started, the model and usage
for each attempt, and the review history. A task can be blocked before it has
a worker or reviewed more than once. Select an available attempt to inspect
that child Run, then return to the lead. A missing child or incomplete history
can leave gaps.

The timeline measures admission through completion, including queue time and
human waits. Peak concurrency counts overlapping assignments. Approval wait
counts overlapping closed approval windows once within an attempt. Pending
approvals stay separate. Review wait ends at the first recorded decision on an
attempt. Dependency waits can overlap other work, so adding these intervals
will not give the team's elapsed time.

- Worker numbers are local to this team. A worker can serve multiple tasks.
  Earlier Runs can lack worker numbers, role history or timings.
- Requested revisions are a subset of worker usage. The inclusive tree total
  already includes the lead and each measured child. Missing reports and
  unpriced requests can leave costs incomplete.
- Allowances come from the execution budget. Reserved capacity can exceed
  measured usage. An omitted allowance is unknown or unconfigured.
- Peer history shows when an assignment queued or retrieved a note. Retrieval
  does not prove the worker used it. The inspector omits note bodies and
  review reasons.

The Run inspection API adds an optional `team` section and the conversation
API adds an optional `team` summary per turn. Match each attempt's
`childRunId` to a direct child in `tree.nodes` for model and usage data.
Inspection timestamps use ISO 8601 in UTC and waits use milliseconds. A
partial result can omit descendants, approval windows or decisions. The
inspector limits approval and board-event history to 500 rows each.
Evaluation exports retain the aggregate team outcomes and inclusive usage
without identifiers or message text.

See [Monitor Agent Teams](../using-gaia/metrics.md#monitor-agent-teams)
for dashboards and alert definitions.

## Measure the trade-off

Compare the same task using single-agent, standard and team modes. Keep the
provider, model, tool access and budget fixed. Include child usage once and
keep missing costs or token reports unknown. Check the evidence separately
from elapsed time. Review adds turns and can increase cost even when parallel
work saves time.

Download `GET /api/v1/runs/{runId}/inspection/sample` for a content-free
comparison. The optional `team` section records the plan status, task and
dependency counts, accepted and abandoned work, attempts, retries and message
delivery counts. Top-level usage belongs to the lead. `team.tree` includes
the lead and its descendants once. Never add these totals together. Active,
truncated or incomplete trees are marked partial and omit usage totals.
Unreported token counts and estimated or missing costs remain absent.

Evaluation cases may assert selected counts and set inclusive limits under
`team.maximum`. For example, a turn expecting three accepted tasks, two
dependency links and one delivered note can include the following field.

```json
{
  "team": {
    "status": "complete",
    "accepted": 3,
    "dependencies": 2,
    "delivered": 1,
    "maximum": { "inputTokens": 100000 }
  }
}
```

The Run inspector and evaluation exports identify team tools. Metrics include
`gaia.agent_teams.commands`, `gaia.agent_teams.command.duration` (seconds),
`gaia.agent_teams.decisions`, `gaia.agent_teams.rejected`,
`gaia.agent_teams.reconciled` and `gaia.agent_teams.notification_failures`.
The `gaia.agent_teams.phase.duration` histogram measures seconds from readiness to
admission, dependency waits, first prerequisite completion to dependent admission,
and worker completion to a review decision. Missing timestamps are omitted.
Use `gaia.agent_teams.retries` for new attempts. Dispatch and recovery expose
`gaia.subagents.admission_to_dispatch` (seconds), `gaia.subagents.wait_skipped`
and `gaia.subagents.resume_failures`. The board exposes individual attempt
timestamps as Unix milliseconds. Inspect a child Run to examine its approval events. Metric labels exclude prompts,
note contents, owner IDs and task keys.
