---
sidebar_position: 2
---

# Model inference telemetry

A single Run can call a model multiple times. For example, a request rejected for context length, a successful retry that asks for a tool, and a final request after the tool returns produce three inference attempts. The Run admission counter `model_requests_total` increments once. To count observed attempts, use the duration histogram's `_count` series.

## Enable collection

Follow [Metrics and telemetry](./metrics.md) to start OpenTelemetry before the backend. Built-in chat adapters use the global OpenTelemetry APIs with scope `gaia.inference`. Without a meter or active recording span the adapters skip measurement. An embedding application that installs its own global meter provider or creates recording spans can collect these signals independently of GAIA's SDK bootstrap setting. Use a single SDK owner per process.

Sampled client spans attach to the active trace. Metrics cover observed attempts independently of trace sampling when a meter is installed. The inference instruments use bounded provider, operation and model-family attributes. Unknown labels fall into `other`. An Azure deployment alias may resolve to `other` even when its underlying model family is known to the operator. The instruments omit prompts, generated text, reasoning, tool payloads, exception messages, request IDs and raw model or deployment names.

## What counts as an attempt

- The shared chat paths cover buffered and streamed chat, Responses, Anthropic, Google, Cohere, Cloudflare and compatible chat adapters. A context summary, hosted video review or tool continuation counts separately when it reaches one of these paths.
- GAIA observes the provider adapter dispatch and its result, including failures before a response arrives. Internal retries hidden by an SDK remain part of that dispatch. For Google requests with physical usage accounting, GAIA observes each generation HTTP hop directly and skips the SDK's combined result.
- An attempt finishes on terminal output, failure, cancellation or the end of stream consumption. Duration can include time spent waiting for a slow stream consumer. An incomplete stream, blocked response or output limit may still report billable tokens.
- These instruments exclude token counting, embedding, speech and media-generation requests, persistent realtime connections and custom providers that bypass the observed chat paths. A voice session's separate chat-model requests can appear here. Use provider billing records to reconcile charges.

## Read the metrics

The table uses the Prometheus names exported by the Compose collector. The inference instruments follow the [OpenTelemetry GenAI client inference conventions](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/client-inference.md) and add GAIA measurements for visible text, coverage and reported cost.

| Metric | Meaning |
| --- | --- |
| `gen_ai_client_inference_duration_seconds` | Histogram by `gaia_outcome` with values `completed`, `incomplete`, `failed` and `cancelled` |
| `gen_ai_client_inference_time_to_first_chunk_seconds` | Time to the first observed provider stream event, which can be metadata or a tool event |
| `gaia_model_time_to_first_text_seconds` | Time to the first observed nonempty, non-reasoning text delta. Tool-only streams can have a first chunk and no text sample |
| `gen_ai_client_inference_usage_input_tokens_total` and `gen_ai_client_inference_usage_output_tokens_total` | Provider-reported totals |
| `gen_ai_client_inference_usage_cache_read_input_tokens_total` and `gen_ai_client_inference_usage_reasoning_output_tokens_total` | Subsets already included in the corresponding totals |
| `gaia_model_usage_reports_total` | One sample per attempt with token coverage and a separate cost-presence flag |
| `gaia_model_reported_cost_microunits_total` | Sum of explicit cost receipts in provider micro-units, with no price inference or currency conversion |

Buffered calls do not emit simulated first-chunk or first-text samples. When an SDK buffers streaming transport internally, GAIA can measure only the final result. These timings describe backend delivery, before browser rendering or audio playback.

Token coverage is `complete` when both totals are present, `partial` when only some token fields are known and `missing` otherwise. Each stream uses the latest cumulative usage report. A reported zero is valid. A missing counter means the adapter has no reported value for that series. The built-in usage decoders currently report tokens but do not populate `costMicroUnits`, so expect `gaia_cost_reported="false"` and no cost series on those routes. Only combine receipts that use the same currency.

### Compare attempts with usage coverage

Count observed attempts by provider and outcome over the last 15 minutes.

```promql
sum by (gen_ai_provider_name, gaia_outcome) (
  increase(gen_ai_client_inference_duration_seconds_count[15m])
)
```

Check the coverage of reported usage before comparing token totals across providers.

```promql
sum by (gen_ai_provider_name, gaia_token_usage, gaia_cost_reported) (
  increase(gaia_model_usage_reports_total[15m])
)
```

For a newly observed route, inspect the raw counters until Prometheus has multiple scrapes. A range estimate can miss an increment that happened before the first scrape.
