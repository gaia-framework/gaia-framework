---
"@gaia-framework/backend-core": minor
---

Update OpenTelemetry to the 3.x SDK line (`@opentelemetry/sdk-node` 0.302, `core`, `resources`, `sdk-logs` and `sdk-metrics` 3.1, `api` 1.10). Every OpenTelemetry package now resolves to a single SDK version. Applications that install their own OpenTelemetry SDK alongside GAIA should use the 3.x line. The `@opentelemetry/sdk-trace-node` and `@opentelemetry/api-logs` packages are replaced by `@opentelemetry/sdk-trace` and the Logs API in `@opentelemetry/api`. Telemetry configuration and exported signals are unchanged.
