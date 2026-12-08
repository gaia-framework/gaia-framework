# Workflows

A workflow runs a published graph with a specific input. GAIA records the version, owner, runtime profile, steps and decisions for each execution. A conversation Run can author a workflow or perform one agent step within it.

You can publish a workflow once and run that version on any runtime your installation offers. To configure Native, Temporal Self-Hosted, or Temporal Cloud, see [Deploying workflow runtimes](../deployment/workflows.md).

## Build and run a workflow

1. Open **Workflows** and choose **New workflow** or **Use template**. A project-scoped workflow requires access to that project.
2. Add steps in the graph or outline. Select a step to edit its properties. Connect each outcome to a destination. A decision can take the approve or reject branch. A condition evaluates its expression to choose true or false.
3. Save and validate the draft, then publish it. Its first publication appears as **Version 1** under **Versions**. Runs and triggers use that snapshot. You can continue editing the draft and publish version 2 when it is ready.
4. Start an execution with JSON input and an enabled runtime profile. Open the timeline to inspect the current step, child Runs, results and waits. Exact tool approvals show the operation and its arguments. Changing the destination or arguments requires a new authorization.
5. Create a trigger binding to run the published version automatically. A binding pins the version and runtime. Pause it to stop further admissions. Reactivation starts a new generation at the source's current position.

In the React library, search by workflow name and select **Active**, **Archived** or **All**. You can bookmark the filtered list or return to it from a designer. Each signed-in owner sees the workflows available to that account.

Archiving a workflow makes its definition read-only and pauses its active triggers. Existing executions keep their pinned version. Published versions, history and exports remain available from the archived library.

A Watcher can start one execution per match or per identified qualifying item. Device events use the owner's trusted device and its advertised event type. An authenticated HTTP caller can deliver an object to an owned webhook binding with a stable `Idempotency-Key`. A GitHub App binding can use signed pull request deliveries from a selected installation and repository.

In execution history, expand **Trigger evidence** and choose **Open Watcher check** to inspect the observation that started the run. If one check admitted several items, each execution links to that same check and retains its own delivery ID. On older per-item executions that only recorded a delivery ID, open the Watcher’s history to inspect its retained checks.

Schedule bindings accept an IANA time zone and five or six cron fields. Five fields begin with minutes and imply zero seconds. For example, `0 9 * * *` and `0 0 9 * * *` both run at 9 a.m. in the selected zone. A six-field expression begins with seconds. The scheduler computes due instants in the binding's time zone, including daylight saving transitions.

The optional `catchUpLimit` determines how many of the most recent due occurrences GAIA admits after downtime. It defaults to one and accepts integers from 1 to 32. If earlier occurrences were skipped, the source payload includes `missedFrom` and `missedBefore`. Map those fields into workflow input when the definition needs them.

```ts
await client.workflows.bind(workflowId, {
  version: 1,
  source: {
    kind: 'schedule',
    recurrenceRule: '0 9 * * *',
    timezone: 'America/New_York',
    catchUpLimit: 3,
  },
});
```

## Working in the designer

Select a step to inspect its settings. The React designer shows the total numbers of steps and connections. A collapsed group appears as one card. Choose **Show all steps** or select a group card to see its members. You can bookmark the expanded view. To change the grouping saved in the draft, use **Step groups**.

To group a series of related steps, select the first step, open **Step groups**, enter a **New group name**, and choose **Create group**. Select each additional step and choose the same **Assigned group**. Choose **Ungroup** to remove a group and keep its steps and connections. Grouping only changes how the designer displays the workflow.

At **Fit**, a large workflow can shrink an individual card to a few pixels. In React and Windows, point to a card to read its full title at normal size. On a phone or tablet, tap a step to see its selected title, or use **Find step** to locate it by name. Use the controls below to center that step at reading size.

The step count describes this definition. A group containing 32 steps contributes 32 to that count even when collapsed to one card. A subworkflow call contributes one step to its parent. Open its child execution to inspect the steps the child ran. A particular execution follows the branches chosen by its input and decisions.

| Client | Navigate a large graph |
| --- | --- |
| React | **Fit graph to canvas** shows the whole workflow. Select **Read at 100%** or double-click a card to read a step at actual size. Hold **Ctrl** or **Command** and scroll to zoom around the pointer. Right-drag to pan. With the canvas focused, **0** restores actual size, **1** fits, and **+** or **−** zooms. |
| Windows | Right-drag to pan. Choose **Fit** for the overview or **100%** to center the selected step at actual size. **Inspect** opens its settings and **Connect** wires a named outcome to its destination. |
| Android and iOS | Choose **Fit** for the overview and **Focus** to read the selected step. Expand the designer for more space. The **Arrange** menu supports top-to-bottom and left-to-right layouts. Long-press and drag a step on Android to move it. |

On the web, **Outline** lists steps and their named routes. Search appears for workflows with more than twelve steps and includes members of collapsed groups. Select a search result, switch to **Canvas**, then choose **Center selected step**. **Expand designer** opens the canvas and settings in the full window. Press Escape to return with the same selection.

Choose **Auto arrange** to line up connected steps on the web or Windows. Drag a card by its grip for individual placement. Save the draft to retain layout changes across clients.

For a subworkflow, a for-each step, or a parallel branch, choose a published child by name from the same project. Personal workflows can use other personal workflows. Selecting a different child starts with its latest published version. You can pin an earlier version, and publishing a newer child leaves existing pins intact. For a GitHub pull request trigger, choose a linked installation and one of its readable repositories. Link the GitHub App in integration settings if your installation is missing. GAIA checks current repository access again when you save the trigger.

Save a draft at any stage. **Validate** checks the executable graph, nested versions, capabilities, and installed resource bindings. Publication uses the same checks. A diagnostic can direct you to the step that needs attention. The field picker offers input fields and outputs from steps that must have completed on every route to the selected step. Define an input schema or a structured result schema on an agent step to make individual fields discoverable. Use an explicit path for other JSON data.

An account or device can be referenced by a symbolic slot such as `slot:kitchen`. In the step inspector, select an authorized account or a connected device that advertises the required action. The installed workflow stores the owner's concrete resource ID in `resourceBindings`. Publish a new version to use a different resource on future runs. Executions retain their pinned version, while permission and device trust checks still apply when an action runs. Portable templates ask the importing owner to select replacements.

A notification step sends a message to the owner's GAIA inbox. Opening it takes the owner to the execution that sent it. In notification settings, **Workflows** controls toasts and push delivery independently. Toasts start enabled and push starts disabled.

## SDK and HTTP

All three runtimes use the same definition and APIs. This example starts a published workflow with a stable request key. Use an authenticated GAIA client.

```http
POST /api/v1/workflows/{workflowId}/executions
Content-Type: application/json
Idempotency-Key: inventory-review-2026-12-06

{"version":1,"input":{"sku":"GAIA-001"},"runtimeProfile":"native"}
```

Follow the returned execution location or list executions in the designer. Read ordered history at `GET /api/v1/workflow-executions/{executionId}/events`. Request `text/event-stream` for live history and reconnect with the last numeric event ID. Definitions use revision ETags on edits. Starting, publishing and responding to waits require durable request keys. Reuse the same key for retries of the same operation.

When a timeline cursor has expired, the events endpoint returns HTTP 410. Follow the response's related link or `details.snapshotUrl` to reload the execution, then request events after `firstAvailableSequence - 1`. The React history view performs this recovery automatically.

The browser and Node SDKs expose the same workflow client. Page through active definitions with `client.workflows.listPage({ status: 'active', limit: 25, cursor })`. Add `search` to find a literal substring in workflow names across the whole library. Start with a fresh cursor when the search or status changes.

Query executions with `client.workflows.executionPage({ workflowId, status: 'waiting', since, until, cursor })`. The optional time bounds are UTC ISO timestamps. Use the returned `nextCursor` for the next page and stop when it is null. Pass a parent execution ID as `parentExecutionId` to inspect its child executions.

In execution history, expand **Mapped input** or the operation receipt to see the recorded step inputs, approval target, expiry and decision receipt. GAIA retains a bounded preview and redacts protected arguments. If an external result is uncertain, record evidence of completion or failure. Requesting another attempt requires an explicit acknowledgement that the destination may apply it twice and a fresh approval for the resolved arguments. The attempt links to its predecessor. **Run again** creates a separate execution linked to the original.

A tool step invokes a registered function under the owner's current permissions. An agent step starts a GAIA Run and uses the model and tools available to that Run. Use a subworkflow to call a published version, a parallel step for a bounded collection of branches, or a for-each step for a bounded list. GAIA records child execution IDs so each branch can be inspected independently.

The SDK exports `defineWorkflow`, `workflowInput`, `workflowStepOutput`, `upstreamWorkflowNodes` and `workflowFieldPaths`. Definitions authored in code, chat and the designer share the same JSON contract. For an atomic resource change, send `{definition, resourceBindings}` to the draft endpoint with its current revision. A plain definition remains accepted.

## Operations

The native engine uses the deployment's existing SQL database. Standalone hosts can use SQLite or PostgreSQL with in-memory wakeups. Distributed hosts use the framework's PostgreSQL and BullMQ worker configuration. Lost queue notifications are recovered from SQL. Temporal profiles add GAIA workers that poll Temporal and execute the same authorized operations. Keep shared workers on the same configuration and deploy a scheduling worker when using dedicated worker groups.

A workflow that reports an uncertain external effect needs evidence from the destination before the owner resolves that step. A restored GAIA database may predate effects already delivered to another service. Set `WORKFLOWS_SUSPEND_EXTERNAL_WRITES=true` on all API and worker processes before starting a restored deployment, reconcile operation receipts against destination state, then resume writes. Restore the Temporal persistence databases as a consistent set for self-hosted Temporal. A changed Temporal run identity or externally terminated execution is held for operator reconciliation.

Completed trees retain full step history for `WORKFLOWS_HISTORY_RETENTION_DAYS` (90 by default). Compaction preserves the terminal snapshot and receipt identities. A client with an expired history cursor can reload the execution and the available history.

## Client compatibility

A Run started by a workflow can carry `origin: "workflow"` and a workflow execution reference. Clients that switch on Run origin should handle this value and keep a fallback for future origins. Ship that reader support before enabling workflow-triggered Runs for those clients. Existing Watcher Runs keep their original Watcher and check IDs.

The GitHub installation picker requests `scope=linked` and receives installation and account IDs as decimal strings. Settings requests without a scope keep numeric IDs for values that are exactly representable. The multi-account response can use a decimal string for a larger ID to preserve its identity. Treat GitHub IDs as opaque when comparing, storing or passing them back to GAIA. Converting a large ID to a JavaScript number can select the wrong installation.

## Review a GitHub pull request

The [pull request review definition](pathname:///examples/github-pull-request-review.workflow.json) reads a signed GitHub pull request event and proposes one line comment. Use the JSON as the draft definition, publish it, then add a `github_webhook` binding for the linked installation, repository ID, repository name and `pull_request` event. Activate it for `opened` or `synchronize`; each action uses its own binding. Leave the input mapping empty to pass the verified observation fields through.

The same published version also accepts a manual start with `installationId`, `repositoryId`, `repository`, `number` and the observed `headSha`. Use decimal strings for GitHub database IDs, a JSON number for the PR number and a full 40-character commit SHA.

To start it from a Watcher, select `get_repo_pull_requests` with the linked installation ID and repository ID alongside `owner`, `repo` and `state: "open"`. Choose `new_match` on the Watcher and `per-item` on the workflow binding. Use this binding input mapping.

```json
{
  "installationId": ["item", "reviewTarget", "installationId"],
  "repositoryId": ["item", "reviewTarget", "repositoryId"],
  "repository": ["item", "reviewTarget", "repository"],
  "number": ["item", "reviewTarget", "number"],
  "headSha": ["item", "reviewTarget", "headSha"]
}
```

The first complete observation establishes a baseline. The Watcher records each qualifying addition under GitHub's stable PR node ID, so a title edit stays quiet. A single settled check can admit multiple PRs. Replay reuses their original execution IDs. New commits on an existing PR are available through the signed `synchronize` webhook.

The read step resolves current repository access, checks the observed head before and after reading the changed files, and supplies bounded diff evidence to a tool-free child Run. The child returns a JSON finding or a no-finding result. Its ordinary text remains visible in the Run. A valid JSON object is also available as `data` for step mappings.

A finding opens an approval for the resolved repository, commit, file, line, side and exact comment. Dispatch checks the human's linked installation, repository write permission, active approval and current pull request head. GitHub receives the exact reviewed commit ID; GitHub's comment endpoint offers no atomic current-head precondition. A successful execution includes the comment's GitHub web link. An interrupted post with an unknown outcome requires evidence before resuming.

See the [runtime deployment guide](../deployment/workflows.md), [template exchange guide](../guides/workflow-templates.md), and [conversation Runs](./runs.md).
