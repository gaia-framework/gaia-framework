---
sidebar_position: 1
---

# Metrics & Telemetry

GAIA exposes Prometheus metrics and supports tracing with OpenTelemetry and Azure Application Insights. On a distributed installation, watch `run_queue_depth` and `run_oldest_queued_age_ms` for worker capacity. Use `routed_command_requests_total`, `routed_command_duration_ms`, `routed_command_missing_owner_total`, and `cross_pod_delivery_duration_ms` to investigate socket routing and delivery latency.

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

### Open Telemetry (OTEL)

#### From Backend Directly

When running the backend as a standalone server, you can configure telemetry and metrics using either the consuming app's YAML config files, such as `apps/backend/config.yaml`, or environment variables.

**Example YAML config (`apps/backend/config.yaml`):**
```yaml
logging:
  level: info
  providers:
    otel:
      enabled: true
      endpoint: http://localhost:4318/v1/traces
      serviceName: gaia-framework-backend
```

**Or set environment variables:**
```env
LOG_LEVEL=info
OTEL_ENABLED=true
OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=http://localhost:4318/v1/traces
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

GAIA Framework exposes metrics through OTEL Collector

### Local Observability Stack

When running the local Docker observability profile, the stack provisions:

- Prometheus at `http://localhost:9090`
- Grafana at `http://localhost:3002`
- Loki at `http://localhost:3100`
- the `Gaia Runs / Scheduling Overview` Grafana dashboard
- the `Gaia Auth / Abuse Protection Overview` Grafana dashboard
- the `Gaia Auth / Abuse Protection Trends` Grafana dashboard
- Prometheus alert rules for run queue pressure, recovery lag, lease anomalies, cancellation latency, and elevated failures
- Prometheus alert rules for Turnstile challenge spikes and verification failure spikes on protected public auth routes

Run the stack from the repository root:

```sh
docker compose --profile observability up
```

Grafana uses the default local credentials:

- username: `admin`
- password: `admin`

Once the backend is emitting OTEL metrics, open Grafana and navigate to the `Gaia Observability` folder to view the `Gaia Runs / Scheduling Overview` dashboard.
For auth-abuse monitoring, the same folder also includes `Gaia Auth / Abuse Protection Overview`.

### Prometheus - Local

1. Generate API key as an admin
2. Run `cp infra/observability/prometheus/secrets/gaia_metrics_token.example.txt infra/observability/prometheus/secrets/gaia_metrics_token.txt` to create a file to store your metric token in there

3. Open a terminal to the root of the project, and run `docker compose --profile observability up` to spin up the observability stack that includes Prometheus
   
4. Create a Conversation and submit a Run through `POST /api/v1/runs`

5. Run a PROMQL command to verify it works after its been scraped: `sum by (model) (model_requests_total)`

### Runs / Scheduling Dashboard

The provisioned Grafana dashboard is built around the run orchestration metrics emitted by the backend. It includes panels for:

- interactive vs recovery queue depth
- active run count by dispatch class
- oldest queued run age
- dispatch rate
- queue wait p95
- execution duration p95 by terminal status
- recovery scans, recovered runs, and recovery candidate volume
- recovery age and scan duration p95
- lease acquisition/loss anomalies
- cancel-to-stop latency p95
- run lifecycle volume and outcomes over the last 15 minutes

This makes it easier to see whether fresh interactive traffic is being protected, whether stale recovery work is backing up, and whether leases or cancellations are behaving correctly.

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

The initial local rule set includes:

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
    bearer_token_file: /run/secrets/gaia_metrics_token
```

#### Example PROMQL Queries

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
sum by (model) (model_requests_total)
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
sum by (route, method) (http_active_requests)
```

```
sum by (route, method) (rate(http_response_size_bytes_sum[5m]))
/
sum by (route, method) (rate(http_response_size_bytes_count[5m]))
```
