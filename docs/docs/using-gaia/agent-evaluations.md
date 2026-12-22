# Evaluating agent Runs

Use a reviewed set of Run outcomes to check tool choices, approval handling, subagent outcomes and resource
budgets across versions. This is an offline comparison. No model call, approval or external action is replayed.

## Create a case

1. Exercise a scenario with synthetic data and safe tools. Review each turn with **More → Inspect run**.
2. Choose **Export evaluation sample**. Review the JSON before sharing it. The export omits user and Run
   identifiers, model names, text, timestamps, prompts, tool arguments, results and trace IDs. Supported built-in
   tool names remain visible. Other names become numbered aliases in first-seen order within that turn.
3. Save each turn as `samples/<case-id>-<turn>.json`, starting at 1. Use a private directory for real samples.
   Use lower-case letters, digits, underscores and hyphens for the case ID. Keep the first character alphanumeric.
4. Write `suite.json` alongside the `samples` directory. Set expectations independently of the observed result.
   Use optional `feedback` to group human-reviewed examples as `positive`, `negative` or `unrated`.
   Feedback is a label. It never substitutes for the expected outcome.

```json
{
  "version": 1,
  "cases": [{
    "id": "decline",
    "feedback": "positive",
    "turns": [{
      "status": "completed",
      "approvals": ["rejected"],
      "tools": [{"tool": "custom_1", "status": "rejected"}],
      "children": [],
      "maximum": {"inputTokens": 2000, "outputTokens": 500, "compactions": 0}
    }]
  }]
}
```

## Review a rated Run

Use a synthetic scenario you control. Inspect the terminal Run, submit a rating and
write an independent expectation in `expected.json`. Use the contents of a single
`turns` entry from the example above. Include only outcomes you actually expect.

Set `GAIA_EVAL_API_URL` to the trusted GAIA origin, `GAIA_EVAL_TOKEN` to a short-lived
owner token and `GAIA_EVAL_RUN_ID` to the rated Run in a private environment. Clear these
values when done. The command accepts HTTPS or local loopback HTTP and refuses redirects.
Use absolute paths and a new output directory.

```sh
yarn workspace @gaia-framework/backend-core eval:agent:review decline /path/to/expected.json /path/to/new-dataset
yarn workspace @gaia-framework/backend-core eval:agent /path/to/new-dataset
```

The review command reads the inspector to get the current rating, then validates
the filtered sample. It writes only `suite.json` and `samples/decline-1.json`.
The suite keeps the reviewer's expectation, rating and optional `feedbackReason`.
It omits the source Run ID and all chat content. Choose a non-identifying case name.
A negative rating can accompany a passing check when the checks do not cover the
user's complaint. Review that gap before accepting a regression case. A positive
rating never overrides a failed check. A new export is required to test a later release.

## Compare candidates

Run these from the repository root. The first command checks the included synthetic examples. The second
uses a private dataset and an optional separate directory of fresh candidate exports.

```sh
yarn workspace @gaia-framework/backend-core eval:agent
yarn workspace @gaia-framework/backend-core eval:agent /path/to/dataset /path/to/candidate/samples
```

The report lists failing case IDs, one-based turn numbers and reasons. Exit codes are 0 for a match, 1 for a
regression and 2 for unreadable or invalid evidence. A partial history always fails. Each turn compares exact
ordered tool records, approval outcomes and child statuses within each group. A rejected tool record represents
a request. The test cannot establish that a third party performed an action. Review custom tool identity separately
when comparing aliases. For answer correctness, review the actual conversation with permission.

Optional ceilings are `durationMs` (wall time including approval waits), `inputTokens`, `outputTokens`,
`reportedCostMicroUnits` and `compactions`. Missing evidence for a requested ceiling fails the case.
Token totals require complete reservation reports. Reported cost excludes estimates and requires full price
coverage. A recorded zero remains zero. Child usage is separate. See [Run accounting](../core-concepts/runs.md#run-inspector).

## Check the complete local path

After `yarn build:backend`, use a disposable [observability profile](./metrics.md#local-observability-stack).
The test starts a loopback API, a temporary SQLite database and a deterministic provider. No provider key is needed.
It approves and rejects one challenge each, checks all 12 Runs for complete, partial, missing and zero token reports, and compares 14 model calls,
14 worker attempts and one real tool invocation with Prometheus and Jaeger. Run it again with export disabled
to exercise the same inspector and approval paths without a Collector.

```sh
yarn workspace @gaia-framework/backend-core test:agent-telemetry
yarn workspace @gaia-framework/backend-core test:agent-telemetry --disabled
```

Set `GAIA_COMPOSE_OTLP_HTTP_PORT`, `GAIA_COMPOSE_PROMETHEUS_PORT`, `GAIA_COMPOSE_JAEGER_PORT` and
`GAIA_COMPOSE_LOKI_PORT` to override the default ports. The test uses only loopback addresses. Keep the stack isolated from production data.
