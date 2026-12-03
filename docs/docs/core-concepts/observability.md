# Observability

GAIA uses OpenTelemetry to trace HTTP requests, Express routes, database calls, provider calls, and related backend work. In development or production with OpenTelemetry enabled, the backend also keeps its own request logging and HTTP metrics active.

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