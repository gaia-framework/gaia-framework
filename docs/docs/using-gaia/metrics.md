---
sidebar_position: 1
---

# Metrics & Telemetry

GAIA exposes Prometheus metrics and supports tracing with OpenTelemetry and Azure Application Insights. On a distributed installation, watch queue depth and head age in the scheduling dashboard. In Prometheus the metrics are `run_queue_depth` and `run_oldest_queued_age_ms_milliseconds`. Use `routed_command_requests_total`, `routed_command_duration_ms`, `routed_command_missing_owner_total`, and `cross_pod_delivery_duration_ms` to investigate socket routing and delivery latency.

## Stream Diagnostics

Run streaming uses bounded aggregation so debug logging does not perform console and rotating-file
writes for every text or reasoning delta. The default `aggregate` mode emits one debug summary per
process window and one terminal Run summary. `sampled` adds bounded sanitized examples; `off`
disables the recorder. Full generated content, reasoning, event payloads, and tool arguments are
never included.

The recorder exports these low-cardinality OTEL metrics when OTEL is enabled:

- `run_stream_events_observed_total`: observed events by stage, category, transport, and source
- `run_stream_bytes_observed_total`: streamed bytes by stage and category
- `run_stream_stage_duration_ms`: bounded duration samples flushed outside the provider-delta path

`STREAM_TRACING_MODE`, `STREAM_TRACING_INTERVAL_MS`, `STREAM_TRACING_SAMPLE_RATE`,
`STREAM_TRACING_MAX_SAMPLES_PER_WINDOW`, and `STREAM_TRACING_MAX_TRACKED_RUNS` map to the
corresponding YAML settings. `STREAM_TIMING_DEBUG_ENABLED` is deprecated and now selects bounded
sampled tracing for compatibility.

Full per-token console logging is intentionally unsupported because synchronous logger transports
distort the stream latency being measured. Use `sampled` mode for bounded event-level evidence and
the aggregate metrics for performance comparisons.

## Telemetry

### Azure Application Insights Setup

To enable Azure Application Insights, add the following environment variables to the backend `.env` file: 

  - `AZURE_APPINSIGHTS_ENABLED`
  - `AZURE_APPINSIGHTS_CONNECTION_STRING`

### OpenTelemetry (OTel)

#### From Backend Directly

When running the backend as a standalone server, you can configure telemetry and metrics using either the consuming app's YAML config files, such as `apps/backend/config.yaml`, or environment variables.

**Example YAML config (`apps/backend/config.yaml`):**
```yaml
logging:
  level: info
  providers:
    otel:
      enabled: true
      endpoint: http://127.0.0.1:4318/v1/traces
      metricEndpoint: http://127.0.0.1:4318/v1/metrics
      logEndpoint: http://127.0.0.1:4318/v1/logs
      serviceName: gaia-framework-backend
```

**Or set environment variables:**
```env
LOG_LEVEL=info
OTEL_ENABLED=true
OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=http://127.0.0.1:4318/v1/traces
OTEL_EXPORTER_OTLP_METRICS_ENDPOINT=http://127.0.0.1:4318/v1/metrics
OTEL_EXPORTER_OTLP_LOGS_ENDPOINT=http://127.0.0.1:4318/v1/logs
OTEL_SERVICE_NAME=gaia-framework-backend
```

The backend will automatically use these settings at startup—no additional setup is required.

#### From External Repository

Use the framework's telemetry entry point before importing the backend or other instrumented libraries. A separate hand-written OpenTelemetry SDK duplicates the framework's setup and shutdown ownership.

Create a preload module:

~~~ts
import 'dotenv/config';
import { initializeGaiaTelemetry } from '@gaia-framework/backend-core/instrumentation';

await initializeGaiaTelemetry();
~~~

Load its compiled JavaScript before your application:

~~~json
{
  "scripts": {
    "start": "node --import ./build/telemetry/instrumentation.js build/index.js"
  }
}
~~~

The backend handle owns telemetry shutdown so exporters can flush during graceful termination. See the backend-core README for the full preload and explicit-bootstrap alternatives.

## Metrics

### Local observability stack

The `observability` profile starts the Collector and its local destinations. Instrumentation is separately opt-in.
Set `OTEL_ENABLED=true` in `apps/backend/.env` before starting the backend. In the full Compose application,
the bundled backend already targets `http://otel-collector:4318` on the private network.

```sh
# Full application plus telemetry, after the normal local setup
docker compose --profile observability up -d

# Alternatively, start just the six observability services for a backend running on the host
docker compose --profile observability up -d otel-collector grafana
```

Use the host endpoints below only for local development. The published ports bind to IPv4 loopback.
The Collector and local data stores accept unauthenticated traffic from their container network.
Restrict network access and configure authentication before exposing these services elsewhere.

| Service | Host endpoint | Root Compose port variable |
| --- | --- | --- |
| Grafana | [Dashboards](http://127.0.0.1:3002/d/gaia-agent-operations) | `GAIA_COMPOSE_GRAFANA_PORT` |
| Prometheus | [Targets](http://127.0.0.1:9090/targets) | `GAIA_COMPOSE_PROMETHEUS_PORT` |
| Jaeger | [Trace search](http://127.0.0.1:16686) | `GAIA_COMPOSE_JAEGER_PORT` |
| Zipkin | [Trace search](http://127.0.0.1:9411) | `GAIA_COMPOSE_ZIPKIN_PORT` |
| Loki | `http://127.0.0.1:3100` | `GAIA_COMPOSE_LOKI_PORT` |
| Collector OTLP/HTTP | `http://127.0.0.1:4318` | `GAIA_COMPOSE_OTLP_HTTP_PORT` |
| Collector OTLP/gRPC | `127.0.0.1:4317` | `GAIA_COMPOSE_OTLP_GRPC_PORT` |

If a host port changes, update any host-run exporter and smoke-test environment accordingly. The service-to-service ports stay fixed.
Grafana initially uses `admin` and password `admin` unless you set `GAIA_COMPOSE_GRAFANA_PASSWORD` before first startup.
The Jaeger image is pinned to a release providing the service discovery API used by Grafana.

### Check the pipeline

1. Check `up{job="gaia-backend-local"}` in Prometheus. A value of `1` means Prometheus can scrape the Collector's exported application metrics on port 8889. This scrape needs no GAIA account or GAIA API token.
2. Send a message in a conversation. Look for `gaia.run.execute` under the configured service in Jaeger. Expand the attempt to see its child spans. A linked admission or earlier execution can belong to another trace.
3. Allow a full SDK export interval (normally 60 seconds) plus the five-second Prometheus scrape interval. Query `sum by (role, outcome) (run_attempts_total)` and `sum by (gen_ai_provider_name, gaia_outcome) (gen_ai_client_inference_duration_seconds_count)`.
4. Open the **Gaia Observability** folder in Grafana. **Run and Inference Operations** includes Run attempts, bounded model families, provider latency, first chunk and visible text, token coverage, tools, approvals and context. **Voice, Media and Automation** covers observed voice stages, media tools and uploads, workflows and scheduled delivery.
5. Use **Explore traces** or **Explore logs** for the selected time window. The links start on `gaia-framework-backend`. Change the service selector or Loki filter in Explore if you use a custom service name. Trace-linked Loki records expose **Open trace**. Uncorrelated application logs have no such link.

**Read the numbers carefully.** The top row sums the last cumulative values across reporting processes. A restarted process gets a new instance label.
Old series can remain visible for up to three minutes after their last export. Rolling panels use [Prometheus rate and increase](https://prometheus.io/docs/prometheus/latest/querying/functions/#increase).
These estimate change from observed samples, so low-volume traffic can produce fractional values or miss events that occurred before the first scrape. Latency percentiles interpolate between histogram boundaries.
Use the owner-restricted Run Inspector for an individual Run.

- `model_requests_total` is the historical Run admission counter by selected model. One Run can cause multiple instrumented provider calls or none. See [model telemetry](./model-telemetry.md) for scope and usage accounting.
- Cached input and reasoning tokens are reported subsets. Missing monetary reports mean unknown cost.
- A replay consumes an existing result. A suspended tool or an approval denial does not count as a tool execution error.
- Voice histograms measure observations on the backend clock. First audio or reported playback alone cannot establish whether the assistant spoke a verified tool result.
- Issuing a media tool call, rendering a file and registering an upload are separate events.

### Experience and reliability

Open [GAIA Agents / Experience and reliability](http://127.0.0.1:3002/d/gaia-agent-reliability)
to compare worker attempts by release, inspect delivery failures, or check the pipeline
before interpreting empty charts. Use your configured Grafana port if different.

Apply the Run diagnostics migration before starting the API and workers. The tables
`run_operation_batches` and `run_feedback` are removed with their parent Run.
Settings live in `apps/backend/config.yaml` under `observability.runDiagnostics`.

| Key | Environment override | Default | Effect |
| --- | --- | --- | --- |
| `enabled` | `RUN_DIAGNOSTICS_ENABLED` | `true` | Store additional worker and admission intervals and configuration revisions. Existing Run records remain inspectable when disabled. |
| `feedbackEnabled` | `RUN_FEEDBACK_ENABLED` | `true` | Allow owners to submit ratings for finished Runs. |
| `clientSampleRate` | `RUN_CLIENT_SAMPLE_RATE` | `0` | Accept a fraction from 0 to 1. Clients sample timing measurements only when telemetry export is enabled. |

For local testing use a rate of `1`. Clients read `GET /api/v1/runs/experience/config`
on connection. Reconnect after changing the configuration. The authenticated
`POST /api/v1/runs/experience` accepts up to 24 samples per request. Each contains
a stage and a duration in milliseconds from 0 through 3,600,000. Each batch includes the platform and can also include grouped coverage counts. No message IDs, Run IDs, text or device details are sent with these
measurements. They cannot be joined to a particular Run.

- First activity, first text and final display measure local progress from a submitted
  turn. Approval display starts at client receipt. Resume measures from the decision
  to observed progress, including a recovered completion or the next approval request.
  Seeing the same pending request again does not count as progress.
  Catch-up measures recovery after a disrupted stream. Voice playback observes local
  player progress. Missing boundaries produce no measurement. The reports are sampled
  client observations, unsuitable for billing or access decisions.
- Server voice signals distinguish result acceptance, submission, playback progress,
  interruption and expiry. Progress does not establish which words were spoken or heard.
  Media measures provider work, nested downloads where instrumented, saving, delivery
  and notification. Cancellations are distinct from failures.
- Feedback counts submissions, including replacements. The inspector retains the
  latest rating. Release charts group by `GAIA_VERSION` or the backend package version
  when available. Unrecognized labels appear as `unknown`. Compare similar workloads
  and sample sizes. Worker attempts include resumed work.
- Failure labels use bounded categories and HTTP statuses where available. Unknown
  errors stay unknown. SDK retry and backoff reporting covers instrumented OpenAI
  clients. Other providers may retry internally without emitting this detail.
  Aggregate retries and repeated-tool warnings continue after the inspector reaches
  its limit of 100 recorded operations per attempt.
- Check `up{job="gaia-collector-internal"}` for the Collector's own metrics on port
  8888. Check exporter queues, refused data and failed sends separately. A healthy scrape
  alone cannot establish delivery. The local rules also flag diagnostic write drops
  and repeated media save, delivery or notification failures. A full 256-entry worker
  buffer drops diagnostic batches instead of waiting in the user request.

### Interpreting coverage and cost

Apply the conversation inspection migration to the shared database before upgrading the
API and workers. The two nullable columns store admission revisions and reservation model
attribution. An index supports paging through a conversation. The inspector reads retained
data on demand. Export and client sampling are optional.

The **Agent reliability** dashboard separates three kinds of evidence.

- `run_client_measurements_total` counts sampled stages by platform, stage and outcome.
  A start opens a marker. Discarded markers ended without a valid visible measurement.
  Dropped timings could not fit in a client buffer. Received counts come from validated
  timing samples in coverage-aware batches. A start and a completion can arrive in separate
  windows. Sign-out, offline clients and failed uploads can leave gaps. These counts do
  not measure all sessions or prove delivery. Clients send bounded aggregate counts only
  when the server advertises `coverageEnabled` and sampling is active. Older clients can
  still send latency samples without affecting coverage.
- `gaia_run_first_settlements_total` records the first committed usage settlement for a
  reservation by root or subagent, provider, model family, token completeness and pricing
  availability. Later updates can fill gaps. `gaia_run_cost_microunits_total` separates new
  reported amounts from estimates based on frozen, fully covering token rates. When a
  report replaces an estimate, `estimate_replaced` offsets the old amount, which may
  belong to an earlier window. Never sum all three series or add these amounts to the
  inference provider counter. Read the inspector for the current retained values.
- `gaia_media_provider_completions_total` counts successful generation operations before
  storage and delivery. `gaia_media_estimated_cost_microunits_total` uses optional
  deployment rates. Both use bounded dimensions. Unknown private model aliases fall into
  the other group. No raw model identifiers, user identifiers or revision codes are labels.

For a provider with a fixed price per successful operation, configure a rate in the same
micro-units used for your deployment's budgets. This illustrative price is per operation,
even when it returns multiple files.

```yaml
observability:
  mediaGenerationEstimates:
    - operation: image
      model: example/fixed-price-model
      microUnitsPerOperation: 20000
```

The default list is empty. Each pair of operation (`image`, `image_edit`, `video` or
`music`) and exact selected model can appear once. Leave variable-duration, per-file or
resolution-dependent rates unconfigured unless the flat rate covers every supported
option. A missing price stays unknown. These metrics do not change authorization,
billing or budget enforcement. A dropped export or process exit can leave gaps.

### Follow a Run in Grafana

A single Run can have several traces. For example, a worker can pause for approval and a
different worker can finish the Run. Searching only for the admission trace misses both attempts.

1. In the [Run inspector](../core-concepts/runs.md#run-inspector), expand **Context and identifiers**.
   Copy the Loki query when available, or copy the Run ID into the query below.
2. In **Grafana → Explore**, select **Loki**. Set the time range to include the start and end of
   the Run. On a large installation, narrow the service selector to your API and worker services.
3. Expand a matching log record and select **Open trace** to inspect that attempt or decision.
   On tool spans, `gen_ai.tool.name` identifies known built-in tools. Unrecognized tools share
   the `other` category and omit their names. Tool arguments and results are excluded.

```logql
{service_name=~".+"} | gaia_run_id = "<run-id>"
```

With OpenTelemetry logging enabled, the `gaia.runs` scope emits these records.

| Event | What it measures |
| --- | --- |
| `gaia.run.attempt.finished` | The worker role, outcome and elapsed milliseconds for one execution attempt. A worker can stop for approval, lose its lease or skip an already terminal Run. |
| `gaia.run.approval.decided` | A saved approval or rejection, the number of gated calls and the wait in milliseconds when both timestamps are valid. |

Loki stores the Run ID as structured metadata, outside the stream labels. These events omit
message content, tool payloads and approval comments. They do not backfill historical Runs.
Export settings, trace sampling and retention affect what you can retrieve. An absent log or
trace alone cannot establish whether a tool ran. Check the saved timeline as well.

### Monitor Agent Teams

The Compose observability profile provisions **GAIA — Agent Teams Overview**
and **GAIA — Agent Teams Reliability**. The first shows work in progress,
outcomes, parallel assignments, review time, retries and reported usage.
The second shows backlog and age, dispatch and parent wake-ups, recovery,
failed notifications and peer inbox activity. Dispatch and wake-up signals
cover ordinary subagents too.

Start with a slow or incomplete [team Run](../core-concepts/agent-teams.md#inspect-a-team).
Follow the lead in Loki using the query above. The `gaia.teams` scope writes
`GAIA team transition committed` after a board transaction commits. Open the
correlated trace and follow links to the plan and assignment where available.
A transition span marks a change. Use the timestamps, linked worker traces and
phase histograms to measure work across pauses. A recovery event identifies
reconciliation by the periodic sweep and can occur during normal operation.
Team spans and logs include Run identifiers for correlation. Metrics omit
these identifiers, task keys and custom role names. None of these signals
include note text, findings, review reasons or prompts.

| Signal | Interpretation |
| --- | --- |
| `gaia.agent_teams.active`, `workers`, `backlog`, `oldest` | The dispatcher samples open boards in pages of 100, at most once every 15 seconds per process. Use the maximum across replicas sharing a database. The dashboards ignore samples older than 90 seconds. Short tasks may fall between samples. |
| `gaia.agent_teams.unobserved`, `age_known`, `sample_failures` | Older boards may lack lifecycle clocks. Unknown ages are excluded from age alerts. A failed collection leaves the previous sample to expire. |
| `gaia.agent_teams.parallelism` | Sum of measured assignment durations divided by elapsed time from first admission to last completion. Includes waits. Teams without usable closed intervals are omitted. |
| `gaia.agent_teams.phase.duration` | Seconds by phase. Team lifetime starts at planning. Finalization starts when the last task is accepted or abandoned and ends at terminal reconciliation. Reopening work resets this clock. |
| `gaia.subagents.parent_wakeup` | Seconds from known wait readiness to the engine's successful readiness check. Polls and dispatch hints do not produce samples. Edit wake-ups and missing clocks are omitted. |
| `gaia.agent_teams.messages`, `empty_inboxes`, `rejected` | Counts queued, retrieved and unretrieved notes, empty inbox calls and rejected operations. Filter rejections by `operation="send"` and `code="team_note_limit"` for note limits. |
| `gaia.agent_teams.requests`, `tokens`, `cost_microunits`, `unpriced`, `missing_tokens` | A single asynchronous snapshot of the ledger at closure separates lead, worker and requested revision requests. Reported and estimated costs are separate. Missing prices and missing token counts can overlap. |
| `gaia.agent_teams.usage_omitted` | Closing snapshot unavailable or above 500 reservations. Use Inspect run for later adjustments and check coverage before comparing costs. |

Counters and traces are best effort. A process exit after commit can leave
a gap. Use the durable board and usage ledger for individual investigations.
Grafana's rate and increase panels need at least two samples and can miss the
first occurrence in a new series.

Edit `infra/observability/prometheus/rules/gaia-team-alerts.yml` to tune the
dispatch failure threshold, ready backlog, queued worker age and finalization
delay. The age rules use fresh, known clocks and exclude teams paused for
approval or other external input. Work waiting on a subagent still counts.
Validate the corresponding examples in `prometheus/tests/gaia-team-alerts.test.yml`
before reloading Prometheus.

### Retention and external destinations

Prometheus retains up to 31 days or 1 GB of blocks, whichever limit it reaches first. Loki is configured for seven days.
Jaeger and Zipkin use in-memory storage. Local Zipkin retains up to 10,000 spans. Expect local data to disappear when containers or volumes are replaced.
The default stack does not write OTLP payloads to the host. For short, isolated diagnostics, add the optional override.

```sh
docker compose -f docker-compose.yml -f infra/observability/compose.files.yaml --profile observability up -d otel-collector grafana
```

This writes JSONL to `out/observability/`. Each signal rotates at 16 MB and keeps up to two backups.
The one-day age limit is checked on rotation and does not remove the current file. On Linux, ensure the Collector user can write the directory.
Treat all exports as sensitive, including operational identifiers. Remove the override when finished by rerunning the ordinary profile command.
Delete retained files according to your retention policy.

To reduce trace volume, use the [SDK sampling settings](https://opentelemetry.io/docs/languages/sdk-configuration/general/#otel_traces_sampler), for example
`OTEL_TRACES_SAMPLER=parentbased_traceidratio` and `OTEL_TRACES_SAMPLER_ARG=0.1`. Separate root attempts can be sampled independently.
Metrics still count instrumented operations. No external trace destination is enabled by default.

### Forward traces to a second OTLP destination

Forwarding is off by default. To enable it, create a private YAML file outside the repository,
readable only by the operator and Collector. Supply **only** the OTLP/HTTP exporter settings.
Use a trusted HTTPS endpoint reachable from the Collector container. For a service on the same
Compose network use its service name. Inside the Collector, `localhost` means the Collector itself.

```yaml
endpoint: https://traces.example.org
headers:
  Authorization: "Bearer REPLACE_IN_PRIVATE_FILE"
tls:
  min_version: "1.2"
```

The exporter appends `/v1/traces` to `endpoint`. For an exact ingestion URL, use `traces_endpoint`
instead. Adapt or omit the header according to your destination. A private CA can be supplied
as a PEM block under `tls.ca_pem`. Keep certificate verification enabled.

Set `GAIA_COMPOSE_TRACE_EXPORTER_FILE` to the absolute path of that file and run the following command.
Only the path enters Compose configuration. The Collector reads the exporter settings from a mounted secret.

```sh
docker compose -f docker-compose.yml -f infra/observability/compose.traces.yaml --profile observability up -d otel-collector grafana
```

The existing privacy processor runs before forwarding. Jaeger and Zipkin still receive the same spans.
Logs and metrics stay local. Confirm a synthetic trace appears in both destinations and check the
Collector logs for export errors. Recreate the Collector after rotating credentials. To disable
forwarding, rerun the ordinary profile without the overlay. Use the trace and JSONL overlays separately.

Custom span names, resource attributes and other metadata can remain after filtering.
Review these alongside access controls, region, sampling and retention at any destination,
including [LangSmith over OTLP](https://docs.langchain.com/langsmith/trace-with-opentelemetry).
Forwarding spans does not create evaluation datasets or authorize disclosure of conversation content.

### Verify a local change

Use a disposable observability project for this check. It emits synthetic application metrics into that project and needs no model keys.
After installing the workspace dependencies, start only the observability services as above, then run these commands from the repository root.

```sh
yarn workspace @gaia-framework/workspace-machine-protocol build
node infra/observability/smoke.mjs
```

The smoke test checks the provisioned data sources, rules and dashboard queries, then sends two batches through GAIA's telemetry SDK.
It checks trace and log correlation, sensitive-field filtering, counts, token totals and the long queue-wait histogram.
Use `promtool test rules gaia-runs-alerts.test.yml` from `infra/observability/prometheus/tests` to verify alert behavior
against deterministic time series, including the stale-observer and low-traffic cases.

### Runs / Scheduling Dashboard

The provisioned Grafana dashboard is built around the run orchestration metrics emitted by the backend. It includes panels for:

- interactive vs recovery queue depth
- active run count by dispatch class
- oldest observed queue head age
- dispatch rate
- queue wait p95
- execution duration p95 by terminal status
- recovery scans, recovered runs, and recovery candidate volume
- recovery scan duration p95
- lease acquisition/loss anomalies
- cancel-to-stop latency p95
- run lifecycle volume and outcomes over the last 15 minutes

This makes it easier to see whether fresh interactive traffic is being protected, whether stale recovery work is backing up, and whether leases or cancellations are behaving correctly.

Each queue observer reads counts every 15 seconds, then checks only the first waiting, prioritized and delayed job timestamps.
Priority and due-time order can hide an older job behind a head. Age includes intentional delays. Failed or incomplete samples do not update freshness.
The scheduling panels and backlog alerts ignore observations older than two minutes.
The stale-observation rule covers queues seen in the last 15 minutes. Separately monitor expected worker availability to detect
queues that have never reported or have disappeared entirely.

This dashboard is driven by the durable Runs pipeline. All bundled GAIA conversation and Assistant execution uses Runs. To populate the Runs and scheduling dashboard, create a Run through `POST /api/v1/runs` with `conversationId` and `content` in the request body.

### Auth / Abuse Protection Dashboards

The auth-abuse dashboards are split into a live operational view and a longer-horizon trend view around adaptive Turnstile protection on public email-issuance endpoints.

The live `Gaia Auth / Abuse Protection Overview` dashboard includes panels for:

- Turnstile challenges requested over the last 15 minutes
- verification failures over the last 15 minutes
- verification successes over the last 15 minutes
- challenge triggers by route and trigger reason
- verification outcomes by route
- protected-route HTTP error rate alongside the Turnstile panels so abuse pressure can be correlated with actual endpoint failures

The trend `Gaia Auth / Abuse Protection Trends` dashboard includes panels for:

- last 24 hours total challenges by route
- last 7 days daily challenge volume
- last 7 days daily verification failures
- last 30 days daily verification success ratio
- last 30 days daily challenge-to-request rate by protected route

These panels are driven by the backend counters:

- `auth_turnstile_challenges_total{route,action,trigger}`
- `auth_turnstile_verifications_total{route,action,result}`

Use the overview dashboard for short-window incident detection, the trends dashboard for 24-hour, 7-day, and 30-day tuning, and `security_events` for per-request investigation.

### Prometheus Alert Rules

Prometheus loads alert rules from `infra/observability/prometheus/rules/gaia-runs-alerts.yml`.

The local rule set includes these signals.

- `GaiaCollectorScrapeUnavailable`
- `GaiaQueueObservationStale`
- `GaiaInferenceFailuresElevated`
- `GaiaToolErrorsElevated`
- `GaiaInteractiveRunQueueBacklog`
- `GaiaRecoveryQueueAgeHigh`
- `GaiaInteractiveQueueWaitP95High`
- `GaiaRunLeaseAcquireFailures`
- `GaiaRunLeaseLost`
- `GaiaRecoveryCandidateSpike`
- `GaiaRunCancelStopLatencyP95High`
- `GaiaRunFailuresElevated`
- `GaiaTurnstileChallengeSpike`
- `GaiaTurnstileVerificationFailuresElevated`

The inference alert requires at least 20 observed non-cancelled attempts in the rolling ten-minute window
and a failure or incomplete ratio above 20% for five minutes. The tool alert excludes suspensions, cancellations and replays.

These rules evaluate inside Prometheus and are visible in the Prometheus UI even without Alertmanager. If you later add Alertmanager or Grafana contact points, this same signal set can be routed into notifications.

### Multi-Instance Reliability Signals

Connected-device event delivery reports bounded status counters for accepted, duplicate, expired, conflicting, and rejected ingestion, plus runtime lifecycle signals for queued, resent, acknowledged, overflowed, and oldest-pending age. Labels contain transport, delivery mode, and status only; event payloads, credentials, and outbox paths are never metric labels or log fields.

MQTT fleets additionally report connection/reconnect lifecycle, publish/subscribe failures, in-flight publishes, command receipt/result latency and certainty, artifact starts/chunks/resumes/commits/failures, provisioning failures, and oldest pending command/artifact age. Labels are bounded transport, outcome, and state values. Broker passwords, topics containing device IDs, commands, event bodies, and artifact bytes are excluded.

Realtime media reports bounded session, viewer-grant, recording, snapshot, analysis, provider-cleanup,
and maintenance outcomes. Recording and snapshot byte metrics do not include object keys. Labels never
contain user, device, session, room, ingress, Egress, participant, provider, prompt, or content values.
Alert on sustained provider unavailability, recording finalization approaching its deadline, cleanup
backlog growth, and repeated lease expiry while publishers are expected online. See
[Realtime media](./realtime-media.mdx#metrics-and-audits) for the emitted metric families.

Alert when durable outbox overflow is nonzero, oldest-pending age approaches the descriptor lifetime, conflicts occur, or rejected/expired rates rise. Duplicate deliveries are expected after an ACK is lost, but sustained duplicate volume usually indicates an unstable connection or backend acknowledgment path.

Distributed deployments should also alert on sustained non-success outcomes from:

- `run_sequence_allocations_total`
- `webhook_delivery_intake_total`
- `connected_device_event_evaluation_claims_total`
- `connected_device_rule_effect_claims_total`
- `connected_device_rule_effect_outcomes_total`
- `user_event_delivery_claims_total`
- `user_event_delivery_retries_total`
- `routed_socket_close_total`
- maintenance lock renewal and confirmed-loss counters
- `connected_device_enrollment_claim_conflicts_total`
- `auth_artifact_replay_rejections_total`
- `oauth_refresh_claim_conflicts_total`
- `oauth_refresh_waits_total`
- `oauth_refresh_lease_renewals_total`
- `account_recovery_effect_claims_total`
- `account_recovery_effect_outcomes_total`
- `scheduled_task_delivery_claim_conflicts_total`
- `scheduled_task_delivery_attempts_total`
- `scheduled_task_delivery_outcome_unknown_total`

These metrics contain bounded outcome labels only. Event payloads, commands, identities,
credentials, and provider responses are never metric labels.

### Media Durability Signals

Media registration and cleanup expose low-cardinality counters:

- `media_upload_intent_total` (`created`, `ready_reused`, `contended`, or `lease_reclaimed`)
- `media_upload_attempt_total` (`completed`, `cancelled`, `lease_lost`, `object_conflict`, or
  `storage_unavailable`)
- `media_upload_lease_renewal_total` (`renewed`, `lost`, or `unavailable`)
- `media_pending_registration_total`
- `media_reference_attachment_total`
- `media_remediation_total`
- `media_orphan_claim_total`
- `media_orphan_deletion_deferred_total`
- `media_orphan_cleanup_completed_total`

Alert on sustained contention, abandoned upload claims, pending registration growth, or deferred
deletion. These counters never contain
media bytes, URLs, bucket keys, filesystem paths, prompts, or user identities.

### Prometheus Local Config Example

```
global:
  scrape_interval: 5s

scrape_configs:
  - job_name: 'gaia-backend-local'
    static_configs:
      - targets: ['otel-collector:8889']
    honor_labels: true
```

#### Example PromQL queries

HTTP duration and error metrics use the declared route after matching. A request that ends before matching
uses `unmatched`. Unknown router mounts use `/:resource` followed by the declared endpoint path.
Active requests share `route="pending"` until they finish. Size histograms include only responses or requests
with a valid `Content-Length` header, so streamed responses can be absent.

```
sum by (route) (rate(http_request_duration_seconds_sum[5m]))
/
sum by (route) (rate(http_request_duration_seconds_count[5m]))
* 1000
```

```
sum by (route, method) (route_requests_total)
```

```
sum by (gen_ai_provider_name, gaia_model_family, gaia_outcome) (gen_ai_client_inference_duration_seconds_count)
```

```
histogram_quantile(
  0.95,
  sum by (le, route, method) (rate(http_request_duration_seconds_bucket[5m]))
) * 1000
```

```
sum by (route, method, status_code) (http_request_errors_total)
```

```
sum by (method) (http_active_requests)
```

```
sum by (route, method) (rate(http_response_size_bytes_sum[5m]))
/
sum by (route, method) (rate(http_response_size_bytes_count[5m]))
```
