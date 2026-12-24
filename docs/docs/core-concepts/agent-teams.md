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
      maxNotes: 128
      leadRequestReserve: 0
```

The shipped configuration reads `AGENT_TEAMS_ENABLED`, `AGENT_TEAM_MESSAGING_ENABLED`,
`AGENT_TEAM_MAX_TASKS`, `AGENT_TEAM_MAX_DEPENDENCIES`, `AGENT_TEAM_MAX_ATTEMPTS` and
`AGENT_TEAM_MAX_NOTES`. Deployment policy and the subagent tool capability still apply.
These graph limits do not increase concurrent worker or budget limits.

With a finite shared model request budget, set `leadRequestReserve`
(`AGENT_TEAM_LEAD_REQUEST_RESERVE`, 0–1000) to protect the last few requests
from team workers. For example, setting 2 stops new worker requests once two
requests remain. The lead can still use them for review or synthesis. A reserve
equal to or larger than the budget leaves no requests for workers. Zero disables
this protection. Token, cost and time limits still apply. A durable worker that
reaches a limit pauses for a budget decision. The reserve does not release
unfinished dependencies or force the lead to finalize a waiting run.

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

### Try a workshop decision from start to finish

In the web app, open **Agent Teams**, choose **Create team** and name it
Workshop review. Add three roles named Capacity, Catering and Reviewer.
Choose **Hybrid** under **Execution strategy**. Use **Add template task**
three times and set up the following graph.

| Task key | Role | Prerequisites | Instructions and evidence to return |
| --- | --- | --- | --- |
| `seats` | Capacity | None | Count everyone including crew. Report total seats, occupied seats and spare seats. |
| `meals` | Catering | None | Include crew meals and the flat fee. Report the subtotal, total and remaining budget. |
| `review` | Reviewer | `seats` and `meals` | Recalculate both findings. Flag any disagreement and recommend whether to proceed. |

To try messaging, first enable `runs.subagents.teams.messaging` on the
server. Check **Allow peer messages** on both `seats` and `meals`. Ask
Capacity to send its headcount to `meals` while both are running. Give both
workers the attendance figures so neither has to wait for a note.

Save the team, select a lead model with tool support and choose **Start team
chat**. Send this request:

> Use the saved Workshop review plan. We have 72 guests and 4 crew members,
> 10 tables seating 8 each, meals at $12 per person, a single $52 delivery
> fee and a $1,000 budget. Include crew in both checks. Publish the calculations
> as findings when you accept each check. Have the reviewer verify both before
> giving me a go or no-go decision.

Open **Agent team** on the reply and verify the handoff:

- **Plan** shows the two eligible checks. They can overlap if worker capacity
  permits. The review needs both checks accepted, even if both workers finished.
- **Agents** opens each worker's conversation. Compare its calculation with
  the accepted finding in **Workspace**. Expect 76 people, 80 seats, 4 spare
  seats, a $912 meal subtotal, $964 total and $36 left over.
- **Activity** shows any peer notes. If the checks did not overlap, a missing
  note is expected. The reviewer still gets the accepted findings.

If no tasks appear, check **Inspect run** for `team_plan` and confirm the
saved team was selected before sending the request. If the review stays
blocked, check each prerequisite for pending approval, a budget pause or
a result awaiting acceptance. If you request a revision, assign the next
attempt explicitly.

## Save a task graph

Open **Agent Teams** to save roles and optional tasks. Choose a saved Assistant
for a role to select its model and narrow its tools. Unmatched roles use the
lead's defaults unless you restrict the team to saved roles. A project-bound
template can only start in that project. Each Run has a separate board. Saving
a template does not copy conversations, worker memory or deliverables between Runs.

| Strategy | What happens |
| --- | --- |
| Lead managed (default) | The lead assigns ready work and reviews results. |
| Hybrid | GAIA dispatches eligible first attempts and the lead reviews the results. |
| Automatic | The same scheduler can accept an exact text match specified by the owner when no additional evidence is required. Other decisions need review. |
| Human supervised | The owner assigns and reviews work. The lead waits for the owner to resolve the plan or change strategies. |

A saved graph is applied when the lead calls `team_plan`. An empty graph lets
the lead propose tasks. Hybrid and automatic scheduling pass accepted findings
from direct prerequisites to dependent tasks. Use lead or owner assignment to
select a smaller subset. If more than eight findings would be needed, choose
the handoff manually. Revisions require explicit assignment. Changing strategy
does not undo work already admitted.

## Coordinate access across runs

On servers with `coordinationVersion` 2, put named exclusive claims in
`resources` and shared claims in `readResources`. Use matching, case-sensitive
keys across teams, for example `lab_camera`. A key can appear only once per task.
Multiple readers may overlap. Writers exclude readers and other writers.
The scope is one owner on the same GAIA database, including other projects
and backend processes. A busy key defers automatic dispatch. For manual
assignment, retry after the current holder finishes.

Admission takes all claims in the same transaction as the worker assignment.
The dispatcher renews active claims as they approach the end of a two-minute
lease, including during approval waits. Claims end on settlement, cancellation
or expiry. The child Run must still own its leases before new model requests
and GAIA tool calls. If a lease expires during an outage, check any external
effects before deciding whether to reassign the task. A claim coordinates
declared keys. It cannot revoke work already sent to a device, enforce read-only
file permissions or prevent unrelated applications from accessing the resource.

## Reuse accepted project knowledge

Choose a project in a saved team and enable **Reuse accepted project findings**
(`shareKnowledge`). By default each run starts without this history.
The team receives a snapshot when it plans a new run in that same project.
The lead and assigned workers receive the accepted findings and pinned text
deliverables as historical data. Review those facts before relying on them.
Peer messages, tool history, raw worker conversations, media bytes and access
permissions are excluded. The history never grants approvals.

GAIA considers the eight most recent completed boards for this owner,
project and preset, taking the newest finding per task and finding key.
The context budget is approximately 10,000 characters. Larger artifacts can
be omitted. Turning sharing off, changing projects or deleting the preset
disconnects existing sources from future runs. Already delivered content
remains in earlier run snapshots. Creating another preset isolates its history.

## Set backup models

An owner can list up to three distinct tool-capable model IDs per saved role
in `fallbackModels`, for example `["google/gemini-3.5-flash"]`. Enabling a
backup can send the assignment and its authorized context to another provider.
Use only providers approved for the project's data. Set the attempt allowance
high enough to include the primary and intended backups.

Hybrid and Automatic can select an unused available backup after a rate limit,
timeout, model outage or provider outage on the first request. GAIA checks
for recorded tool invocations and a result before retrying. A new attempt
uses the same worker, pinned inputs, a fresh model configuration, and the
existing shared budgets. The attempt records the model and failure reason.
Authorization errors, user cancellation, tool calls and later-turn failures
require review. Lead-managed and supervised assignments remain manual.

## Check a worker's result

Use **Evidence and limits** to configure a task. This example expects an integer
and a Boolean, an accepted finding and a versioned report.

```json
{
  "key": "test",
  "role": "qa",
  "instructions": "Run tests and publish the report",
  "acceptance": "Check the test count and review any failures",
  "dependsOn": [],
  "requiredFindings": ["test_results"],
  "requiredArtifacts": ["report"],
  "resources": ["test_device"],
  "maxAttempts": 2,
  "maxRequests": 8,
  "resultSchema": {
    "type": "object",
    "properties": { "count": { "type": "integer" }, "passed": { "type": "boolean" } },
    "required": ["count", "passed"]
  }
}
```

The schema accepts 1–12 named scalar properties of type string, integer, number
or boolean. Additional fields are allowed. Output must be a JSON object without
Markdown fences. Validation checks the final answer, excluding progress, tool
records and reasoning metadata. The owner can instead specify `expectedResult`
for an exact trimmed text check. Neither a well-formed result nor a completed
tool proves that the claim is correct. Confirm findings against the evidence.
Independent review requires at least one dependency and a different worker.
Each attempt captures the original instructions, requirements and prerequisite
revisions. If a preview is shortened, open the assignment or fetch the authorized
child result at `GET /api/v1/runs/{childRunId}/result`.

`maxRequests` limits physical model calls per attempt, including continuations.
It cannot increase the shared Run budget. Leave headroom for the lead's review
and final answer. A request budget cannot guarantee an exact monetary cost.

## Share deliverables

Workers publish text and optional ready media references with
`team_artifact_publish` using `expectedVersion: 0`. A later update uses
`team_artifact_update` with the current version. Workers can list, read or
compare authorized versions with `team_artifact_list`, `team_artifact_read`
and `team_artifact_compare`. A finding references artifacts by `artifactKeys`.
Acceptance pins the specific versions published by that attempt. If a new
attempt publishes a key from an earlier attempt of the same task, the conflict
reports the version to use for an update. Prior content stays private. Workers see
their own output and selected inputs. Media is checked again at handoff and
uses normal model input support and limits. Use **Workspace** to inspect versions.
The board holds up to eight versions per configured task slot, capped at 128
versions across the board, with at most 8,000 characters per version.

## Run from a workflow

Select the team in a workflow agent step. The step stores `teamId` and
`teamRevision` together. Re-select and republish after an intentional template
change. If the team has changed, the old binding requires attention. Without an
explicit team, workflow agents continue with delegation disabled. A published
workflow can run manually, on a schedule or from a Watcher match. Use the
workflow's normal input mapping for variable data. Configure the agent step's
tool list explicitly. A team decision cannot approve a tool call.

When exporting a portable workflow, GAIA replaces the local team ID and
revision with two required bindings. During import, choose a saved team
available to the destination project. GAIA pins its current revision.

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
notes for the current attempt. To recover a delivered but unacknowledged note,
set `includeUnacknowledged` on that attempt. Each batch contains up to 24 notes
or 12,000 characters. A positive `remaining` count signals another batch.
A note can contain up to 4,000 characters. Workers can send consecutive notes.
The shared limit defaults to 128 recipient copies per Run. Set `maxNotes`
between 1 and 512 to tune that budget. Existing Runs retain their original limit.
A worker that finishes before its next checkpoint may leave a note unread.
A note cannot delegate, grant access, approve a tool or satisfy a prerequisite.
Use findings when a downstream worker must receive evidence. Use `noteKind`
for information, questions, answers, blockers, handoffs, reviews, assistance
or broadcasts. A broadcast sends one copy per eligible peer and consumes the
same quota per recipient. Replies use `replyTo`. Workers may receive notes
with a progress report or workspace tool result. They can acknowledge a
retrieved note with `team_ack`. Acknowledgment does not assert completion.
Use a worker progress report for a blocker that requires lead intervention.
Workers must keep making progress without polling or waiting on one another.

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

Evaluation samples include optional counts for acknowledged notes, artifact versions,
tasks with required evidence, accepted tasks with required evidence, accepted independent
reviews and revision requests. These count recorded events and accepted contracts.
They do not grade subjective correctness. Compare the same objective with and without
delegation. Use the sample's duration for elapsed time and the inclusive team tree for
usage. Exclude partial trees and treat missing usage as unknown.

### Repeat a coordination comparison

Use a fresh conversation for each trial. Keep the model, tool set, streaming
setting, provider region and Run budget fixed. Run these cases in rotating
order and record failures as well as successes.

1. Ask for 17 times 23, checked independently, returning only the integer.
   Disable delegation for the control.
2. Repeat with ordinary subagents. Ask one worker to calculate and a different
   worker to verify. Check that the lead actually used two workers.
3. Save a graph with roles and tasks named `calculate` and `verify`. Require
   `verify` to depend on `calculate` and enable independent review. Give both
   tasks the owner's expected answer of `391`. Run this graph once per strategy
   with lead managed, hybrid and automatic scheduling.
4. Check that the final text is exactly `391`, both tasks were accepted and
   the verifier used a different worker. Report separately any missing results,
   extra attempts, extra model calls and evidence that was unavailable.
5. For a negative control, change the expected value to `392` while leaving
   the calculation unchanged. A worker returning `391` must stay in review.
   Stop the trial once that behavior has been verified.

Capture `GET /api/v1/runs/{runId}/inspection/sample` for each trial. Set
the evaluation case's `team` counts to `accepted: 2`, `dependencies: 1`,
`evidenceAccepted: 2`, `reviewsAccepted: 1` and `retries: 0` for the
positive graph cases. Keep the answer check separate because the sample
excludes message contents. Compare latency distributions over repeated runs.
A single faster trial does not establish a general improvement.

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
