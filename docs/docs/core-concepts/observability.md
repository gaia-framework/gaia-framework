# Observability

GAIA uses OpenTelemetry to trace HTTP requests, Express routes, database calls, provider calls, and related backend work. In development or production with OpenTelemetry enabled, the backend also keeps its own request logging and HTTP metrics active.

## Following an agent Run

Start in the [Run inspector](./runs.md#run-inspector) for one conversation. It reads retained metadata after an
explicit request, including when OpenTelemetry is disabled. For aggregate operations and distributed traces, use the
[observability profile](../using-gaia/metrics.md#local-observability-stack) and [model telemetry](../using-gaia/model-telemetry.md).

1. The admission trace covers preparation and captures the server trace identity in the execution snapshot.
2. A worker starts a finite `gaia.run.execute` span for each attempt, with a link back to the admission.
   Context preparation, recovery, instrumented model requests and tool execution run under that attempt.
   A worker that parks for approval has finished an attempt. A later resumption starts another.
   A delivery for an already terminal Run records `already_terminal`. A lost execution lease records
   `lease_lost`. Neither is a fresh completion.
3. A decision has its own `gaia.run.approval` span linked to admission. Approval wait uses the persisted request
   and decision timestamps. An invocation is counted when the function adapter runs. A replay is counted separately.
4. Open linked traces in Jaeger for timing. Start with the inspector's admission trace ID and use
   `gaia.run.id` on execution spans to find attempts when the backend only displays outbound links.
   An ID can outlive sampled or retained traces. Trace access is governed by the observability deployment.

An execution timer omits time parked for approval or child work. Run wall time includes those waits.
Model reservations, provider calls, assistant replies and token reports each answer a different question.
The legacy `model_requests_total` retains its configured model identifier. Keep private identifiers out
of model aliases. New inference metrics group by provider and model family.
For repeatable regression checks, [export a reviewed evaluation sample](../using-gaia/agent-evaluations.md).

## Export controls

GAIA batches telemetry. It does not wait for the Collector on a request. The periodic metrics reader uses
`OTEL_METRIC_EXPORT_INTERVAL` (default 60000 ms) and `OTEL_METRIC_EXPORT_TIMEOUT` (default 30000 ms, capped
at the interval). Choose a cadence comfortably below the local dashboard's two-minute queue freshness window.
Snapshots run every 15 seconds while enabled. After 45 seconds without a valid snapshot, the SDK skips its
depth, active and age measurements. Downstream caches can retain older samples. Always check the timestamp.

The SDK assigns an instance ID per process. Automatic host and process resource detection is disabled. The
export filter strips automatic URL fields, database statements and paths, exception text and raw GenAI content
from supported span attributes. It preserves operational IDs on spans. Application log messages and custom
instrumentation can still contain sensitive data. Keep personal data out of custom labels, span names, log
messages and `OTEL_RESOURCE_ATTRIBUTES`. Use separate collector and dashboard access controls.

## Express 5 Router Instrumentation

GAIA runs on Express 5, which uses the standalone `router` package for middleware and route dispatch. OpenTelemetry's router instrumentation creates spans for matched router layers so traces can show middleware, mounted routers, and request handlers.

This behavior is tracked upstream in [open-telemetry/opentelemetry-js-contrib#3458](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3458).

A single request can pass through many normal layers. For example, `GET /api/v1/voices` can pass through:

```text
response listener budget
rate limiter wrapper
helmet
cors
cookie parser
json/urlencoded/raw parsers
request logger
admin metrics middleware
HTTP metrics middleware
/api/v1 mounted router
/voices mounted router
auth middleware on the mount
auth middleware on the route
controller route handler
error handler, if an error is raised
```

Having more than ten matched Express/router layers is not automatically a design issue. It becomes a design issue only when layers are accidentally duplicated, expensive middleware is mounted globally without need, or listener counts grow across requests instead of staying scoped to one response.

## Response Listener Budget

Node warns when more than ten listeners are added to the same event on the same emitter. That default is a leak-detection heuristic, not an Express route design limit.

OpenTelemetry router instrumentation currently adds a `finish` listener to the `ServerResponse` for each matched router layer so it can end the layer span when the response finishes. In a layered Express 5 application, that can produce warnings like:

```text
MaxListenersExceededWarning: Possible EventEmitter memory leak detected. 11 finish listeners added to [ServerResponse]
```

The warning is expected when all of these are true:

- OpenTelemetry is enabled.
- Router instrumentation is enabled.
- One request matches more than ten instrumented router or middleware layers.
- The listener count is bounded to that response and does not grow across requests.

GAIA keeps router instrumentation enabled and applies a scoped response listener budget when OpenTelemetry is enabled. The middleware raises `ServerResponse`'s max listener count for that response only, then restores the original value when the response closes. The default budget is `64` and can be configured with:

```yaml
logging:
  providers:
    otel:
      responseMaxListeners: 64
```

Do not use a global `EventEmitter.defaultMaxListeners` change for this case. The GAIA budget is intentionally scoped to HTTP responses and only installed when OpenTelemetry is enabled.

## Response Lifecycle Helper

GAIA's logger and HTTP metrics middleware use a shared response lifecycle helper rather than each adding a separate `finish` listener. The helper registers one `close` listener per response and fans out completion callbacks to interested middleware.

`close` is used because Node emits it after normal completion and after client aborts. GAIA classifies the lifecycle as:

- `finish` when `res.writableEnded` is true.
- `close` when the connection closed before the response completed.

This keeps first-party logging and metrics cleanup independent from OpenTelemetry's router-layer span listeners.

## Diagnostics

If response listener warnings reappear, enable the opt-in diagnostic before changing budgets:

```powershell
$env:GAIA_DEBUG_RESPONSE_FINISH_LISTENERS="true"
yarn dev:backend
```

The diagnostic logs the request path, listener count, registration method, and stack trace once a response reaches the configured threshold. It can also be enabled through config:

```yaml
observability:
  debug:
    responseFinishListeners:
      enabled: true
      threshold: 10
```

Use this to verify whether listeners are still owned by OpenTelemetry router instrumentation or whether another dependency or middleware is adding unexpected listeners.