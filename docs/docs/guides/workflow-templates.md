# Workflow templates

The [workflow authoring guide](../core-concepts/workflows.md#build-and-run-a-workflow) explains how to test and publish an imported draft.

A GAIA workflow template carries the graph, stable step and edge IDs, input and output schemas, branch mappings and canvas layout. Importing a template creates a private draft. The owner can inspect its steps, validate the new configuration, publish a version, and attach triggers in the receiving installation.

## Share a workflow

Use a GAIA `.workflow.json` file to move a workflow between installations or clients. Export a published version to share a specific snapshot. To share work in progress, complete the step settings and save the draft before exporting it.

| Client | Export | Import |
| --- | --- | --- |
| Web | In **Designer**, choose **Export draft** beside the revision. You can also expand **Definition and settings**. For a published snapshot, select a version in **Versions** and choose **Export version as template**. | In **Workflows**, choose **Use template** and then **Open JSON file**. To use text copied from a client or SDK, choose **Paste JSON** and then **Preview template**. |
| Windows | Open **Versions** and expand **Workflow templates**. Export the saved draft or a selected published version, then choose **Save JSON file**. | In the same section, choose **Open JSON file** or paste into **Template JSON**, then choose **Review and import**. |
| Android | In an open workflow, expand **Workflow templates**. Choose **Export saved draft** or **Export published template**, then **Save JSON file**. | Open **Workflow templates** from the library or an open workflow. Choose **Open JSON file** or **Paste JSON** and **Preview template**. Supply the local values and choose **Import as a new draft**. |

On the web, **Use review template** lets you try a three-step human approval without a file. Enter the decision prompt and choose **Create draft**. Open the designer to inspect both outcomes. Importing never publishes, starts a run, or replaces an existing workflow.

## Review what travels with the file

GAIA replaces literal expression values, decision prompts, registered functions, account and device references, selected agent models, assistants, allowed tools, and pinned child workflow IDs and versions with numbered slots. Choose the receiving installation’s authorized resources. Bind credentials through GAIA’s integration settings. The export omits trigger bindings, runtime profiles, grants, execution data and receipts. Inspect the retained workflow name, step labels, field names and graph before sharing a file.

Each slot declares its label, value type and location in the portable graph. A JSON slot accepts a complete JSON value, including quoted text. The server verifies the declared slot paths from the supported graph structure and rejects embedded resource values, missing or extra bindings and credential-shaped arguments. Published workflows continue to use normal capability checks and approvals.

## Exchange templates through the API or SDK

Use the complete versioned JSON template, including `slots`. The raw workflow definition from the designer has no template envelope. The service accepts up to 512 replacement values and a 512 KiB JSON request including the template and bindings. If an import fails, check the format version and required values, and export the original workflow again if the slot list has changed.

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
