# Workflow templates

The [workflow authoring guide](../core-concepts/workflows.md#build-and-run-a-workflow) explains how to test and publish an imported draft.

A GAIA workflow template carries the graph, stable step and edge IDs, input and output schemas, branch mappings and canvas layout. Importing a template creates a private draft. The owner can inspect its steps, validate the new configuration, publish a version, and attach triggers in the receiving installation.

In **Workflows**, open a workflow and expand **Definition and settings** to export the saved draft. The **Versions** tab also exports a selected immutable version. On another installation choose **Use template**, select the JSON file, and supply the replacement values. A review template is included for designing a human decision.

GAIA replaces literal expression values, decision prompts, registered functions, account and device references, selected agent models, assistants, allowed tools, and pinned child workflow IDs and versions with numbered slots. Choose the receiving installation’s authorized resources. Bind credentials through GAIA’s integration settings. The export omits trigger bindings, runtime profiles, grants, execution data and receipts. Inspect the retained workflow name, step labels, field names and graph before sharing a file.

Each slot declares its label, value type and location in the portable graph. A JSON slot accepts a complete JSON value, including quoted text. The server verifies the declared slot paths from the supported graph structure and rejects embedded resource values, missing or extra bindings and credential-shaped arguments. Published workflows continue to use normal capability checks and approvals.

The Browser and Node SDKs expose the same exchange methods. The following example assumes authenticated SDK clients for two GAIA installations.

```ts
const template = await source.workflows.exportTemplate(workflowId, 2);
const bindings = await collectValuesFromOwner(template.slots);
const draft = await destination.workflows.importTemplate({
  template,
  bindings,
  name: 'Review change requests',
});
```

The HTTP resources are `GET /workflows/{id}/template` with an optional positive `version`, and `POST /workflows/imports` under the installation’s v1 API base. The import accepts `template`, `bindings`, and optional `name` and `projectId`. It returns 201, the created `workflow` and its Location. The file identifies this exchange as `gaia.workflow.template` at `formatVersion: 1`.
