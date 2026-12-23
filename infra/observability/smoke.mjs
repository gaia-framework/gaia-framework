// Run against a disposable local observability profile. No model credentials or user data.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { register } from 'tsx/esm/api';
import { logs, metrics, trace } from '@opentelemetry/api';

const serviceName = 'gaia-observability-smoke';
const canary = 'private-fixture-marker';

function local(component, defaultPort) {
  const port = Number(process.env[`GAIA_COMPOSE_${component}_PORT`] ?? defaultPort);
  assert(Number.isInteger(port) && port > 0 && port < 65536);
  return `http://127.0.0.1:${port}`;
}

const otlp = local('OTLP_HTTP', 4318);
const prometheus = local('PROMETHEUS', 9090);
const grafana = local('GRAFANA', 3002);
const loki = local('LOKI', 3100);
const zipkin = local('ZIPKIN', 9411);
const jaeger = local('JAEGER', 16686);

async function read(url, headers = {}) {
  const response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(5000) });
  assert(response.ok, `${response.status} for ${url}`);
  return response.json();
}

async function eventually(check) {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await delay(1000);
    }
  }
}

async function query(expression) {
  const result = await read(`${prometheus}/api/v1/query?query=${encodeURIComponent(expression)}`);
  assert.equal(result.status, 'success', expression);
  return result.data.result;
}

async function verifyProvisioning() {
  const password = process.env.GAIA_COMPOSE_GRAFANA_PASSWORD || 'admin';
  const headers = { Authorization: 'Basic ' + Buffer.from('admin:' + password).toString('base64') };
  const api = path => read(grafana + '/api/' + path, headers);

  for (const uid of ['prometheus', 'jaeger', 'loki']) {
    const health = await api(`datasources/uid/${uid}/health`);
    assert.equal(health.status, 'OK', uid + ' datasource health');
  }

  const { data } = await read(prometheus + '/api/v1/rules');
  const rules = data.groups.flatMap(group => group.rules);
  assert(rules.some(rule => rule.name === 'GaiaInferenceFailuresElevated'));
  assert(rules.some(rule => rule.name === 'GaiaCollectorQueuePressure'));
  assert.equal((await query('up{job="gaia-collector-internal"}'))[0]?.value[1], '1');
  assert((await query('otelcol_exporter_queue_capacity')).length > 0);
  assert(rules.every(rule => rule.health === 'ok'), 'Prometheus rules must evaluate successfully');

  assert(rules.some(rule => rule.name === 'GaiaTeamFinalizationStalled'));
  const dashboards = await api('search?type=dash-db');
  for (const uid of ['gaia-agent-operations', 'gaia-agent-channels', 'gaia-agent-reliability', 'gaia-runs-scheduling-overview',
    'gaia-agent-teams', 'gaia-agent-teams-reliability']) {
    assert(dashboards.some(item => item.uid === uid), 'Missing dashboard ' + uid);
  }
  let checks = 0;
  for (const { uid } of dashboards.filter(item => item.folderTitle === 'Gaia Observability')) {
    const { dashboard } = await api('dashboards/uid/' + uid);
    for (const panel of dashboard.panels) {
      for (const { expr } of panel.targets ?? []) {
        await query(expr);
        checks++;
      }
    }
  }
  assert(checks > 0);
  console.log(`Verified 3 data sources, ${rules.length} rules and ${checks} dashboard queries.`);
}

function recordSignals(service, startInference) {
  const queue = { dispatch_class: 'smoke', queue_name: 'smoke' };
  service.setGauge('gaia.agent_teams.active', 1);
  service.setGauge('gaia.agent_teams.backlog', 2, { state: 'ready' });
  service.setGauge('gaia.agent_teams.age_known', 1, { state: 'ready' });
  service.setGauge('gaia.agent_teams.oldest', 10, { state: 'ready' });
  service.incrementCounter('gaia.agent_teams.messages', 1, { outcome: 'retrieved' });
  service.incrementCounter('gaia.agent_teams.cost_microunits', 46, { role: 'revision', source: 'estimated' });
  service.recordHistogram('gaia.agent_teams.phase.duration', 0.75, { phase: 'retrieval' });
  service.recordHistogram('gaia.subagents.parent_wakeup', 0.25);

  service.setGauge('run_oldest_queued_age_ms', 250, queue);
  service.recordHistogram('run_queue_wait_ms', 30_000, queue);
  service.recordHistogram('run_context_compaction_duration_ms', 300, { provider: 'other' });
  service.recordHistogram('workflow_completion_ms', 5_000, { profile: 'smoke', outcome: 'completed' });
  service.incrementCounter('scheduled_task_delivery_attempts_total', 1, { channel: 'smoke', outcome: 'delivered' });
  service.incrementCounter('media_upload_attempt_total', 1, { outcome: 'completed' });
  service.recordHistogram('run_context_input_tokens', 96_000, { provider: 'other' });
  service.recordHistogram('run_attempt_duration_ms', 50_000, { role: 'ordinary', outcome: 'completed' });
  service.recordHistogram('voice_turn_latency_ms', 150, { stage: 'transcript_to_delegation' });
  service.recordHistogram('run_tool_duration_ms', 15, { category: 'other', outcome: 'completed' });
  service.recordHistogram('run_approval_wait_ms', 7200000, { decision: 'approved' });
  service.recordRequestDuration(0.125, '/smoke', 'GET', 200);
  service.incrementCounter('run_attempts_total', 1, { role: 'ordinary', outcome: 'completed' });
  service.incrementCounter('run_approval_decisions_total', 1, { decision: 'approved' });
  service.incrementCounter('run_tool_invocations_total', 1, { category: 'other', outcome: 'completed' });
  service.incrementCounter('run_tool_replays_total', 1, { category: 'other', status: 'completed' });
  service.incrementModelRequest('other/example');
  service.incrementCounter('run_client_measurements_total', 1, { platform: 'web', stage: 'first_text', outcome: 'received' });
  service.recordHistogram('run_client_experience_ms', 450, { platform: 'web', stage: 'first_text' });
  service.recordHistogram('run_release_attempt_ms', 550, { release: '1.0.0', result: 'other' });
  service.recordHistogram('voice_result_submission_ms', 125, {});
  service.recordHistogram('run_sdk_backoff_ms', 500, {});
  service.recordHistogram('run_context_utilization_percent', 62, {});
  service.incrementCounter('voice_result_delivery_total', 1, { status: 'accepted' });
  service.incrementCounter('run_feedback_submissions_total', 1, { rating: 'positive', reason: 'unspecified' });

  return trace.getTracer('gaia.smoke').startActiveSpan('gaia.smoke', span => {
    span.setAttributes({ 'db.statement': canary, 'http.target': canary });
    span.addEvent('example', { 'exception.message': canary });
    logs.getLogger('gaia.smoke').emit({ body: 'Smoke test', attributes: { 'http.url': canary } });

    for (const stream of [true, false]) {
      const call = startInference('other/' + canary, 'chat', stream);
      if (stream) {
        call.chunk(false);
        call.chunk(true);
      }
      call.finish({ usage: {
        inputTokens: 10, outputTokens: 3, cachedInputTokens: 6, reasoningOutputTokens: 1,
      } });
    }

    span.end();
    return span.spanContext().traceId;
  });
}

async function exerciseMediaStages() {
  const { mediaStage, generatedDownload } = await import('../../packages/backend-core/src/shared/utils/diagnostics/MediaStages.ts');

  const { observeMediaCost, observeSettlement } = await import('../../packages/backend-core/src/shared/utils/diagnostics/CostObservations.ts');
  const model = 'google/' + canary;
  const rates = [{ operation: 'video', model, microUnitsPerOperation: 73 }];
  observeMediaCost({ getOptional: () => rates }, 'video', model);
  observeSettlement({ model, role: 'subagent', first: true, tokensComplete: true, estimated: 17 });

  await mediaStage('video', 'provider', () => generatedDownload(async () => 'synthetic'));
  await mediaStage('video', 'save', async () => undefined);
  await mediaStage('video', 'delivery', async () => undefined);
  await mediaStage('video', 'notification', async () => undefined);
  await assert.rejects(mediaStage('music', 'save', async () => { throw new Error(canary); }));
}

async function exerciseBackend() {
  const unregister = register({
    tsconfig: fileURLToPath(new URL('../../packages/backend-core/tsconfig.json', import.meta.url)),
  });
  const { createGaiaTelemetrySdk } = await import('../../packages/backend-core/src/infrastructure/telemetry/createGaiaTelemetrySdk.ts');
  const { TelemetryMetricsService } = await import('../../packages/backend-core/src/core/infrastructure/services/telemetry/TelemetryMetricsService.ts');
  const { startInference } = await import('../../packages/backend-core/src/core/infrastructure/services/telemetry/InferenceTelemetry.ts');
  const config = {
    nodeEnv: 'test',
    'logging.providers.otel.endpoint': otlp + '/v1/traces',
    'logging.providers.otel.logEndpoint': otlp + '/v1/logs',
    'logging.providers.otel.metricEndpoint': otlp + '/v1/metrics',
    'logging.providers.otel.serviceName': serviceName,
  };
  const sdk = createGaiaTelemetrySdk({ getString: key => config[key] });
  sdk.start();
  try {
    const service = new TelemetryMetricsService({ getBoolean: key => key === 'logging.providers.otel.enabled' });
    await exerciseMediaStages();
    recordSignals(service, startInference);
    await metrics.getMeterProvider().forceFlush();
    // Let the first sample reach Prometheus before testing a delta.
    await delay(6500);
    return recordSignals(service, startInference);
  } finally {
    await sdk.shutdown();
    await unregister();
  }
}

async function verifyTrace(traceId) {
  const { data } = await read(jaeger + '/api/traces/' + traceId);
  const spans = await read(zipkin + '/api/v2/trace/' + traceId);
  const logQuery = `{service_name="${serviceName}"} | trace_id = "${traceId}"`;
  const logs = await read(loki + '/loki/api/v1/query_range?query=' + encodeURIComponent(logQuery));

  assert.equal(data[0].spans.filter(span => span.operationName === 'chat other').length, 2);
  assert(spans.some(span => span.name === 'gaia.smoke'));
  assert(logs.data.result.some(stream => stream.values.some(([, line]) => line === 'Smoke test')));
  assert(!JSON.stringify([data, spans, logs.data.result]).includes(canary), 'Private attribute reached a backend');
  const instance = Object.values(data[0].processes).flatMap(process => process.tags)
    .find(tag => tag.key === 'service.instance.id')?.value;
  assert(instance, 'Missing process resource identity');
  return instance;
}

async function verifyMetrics(instance) {
  const selector = `job="${serviceName}",instance="${instance}"`;
  const metrics = await query(`{${selector}}`);
  assert(!JSON.stringify(metrics).includes(canary));
  assert(!JSON.stringify(metrics).includes(canary), 'Private deployment name in a metric');
  const media = metrics.filter(item => item.metric.__name__ === 'gaia_media_stage_duration_seconds_count');
  const stages = media.map(({ metric, value }) => [metric.medium, metric.stage, metric.status, value[1]].join('/'));
  assert.deepEqual(stages.sort(), [
    'music/save/failed/1', 'video/delivery/completed/1', 'video/download/completed/1',
    'video/notification/completed/1', 'video/provider/completed/1', 'video/save/completed/1',
  ]);
  for (const [name, expected] of Object.entries({
    gaia_agent_teams_active: 1,
    gaia_agent_teams_backlog: 2,
    gaia_agent_teams_age_known_ratio: 1,
    gaia_agent_teams_oldest_seconds: 10,
    gaia_agent_teams_messages_total: 2,
    gaia_agent_teams_cost_microunits_total: 92,
    gaia_agent_teams_phase_duration_seconds_sum: 1.5,
    gaia_subagents_parent_wakeup_seconds_sum: 0.5,
    model_requests_total: 2,
    run_release_attempt_ms_sum: 1100,
    run_client_experience_ms_sum: 900,
    run_client_measurements_total: 2,
    gaia_run_cost_microunits_total: 17,
    gaia_run_first_settlements_total: 1,
    gaia_media_provider_completions_total: 1,
    gaia_media_estimated_cost_microunits_total: 73,
    voice_result_submission_ms_sum: 250,
    run_sdk_backoff_ms_sum: 1000,
    run_context_utilization_percent_sum: 124,
    voice_result_delivery_total: 2,
    run_feedback_submissions_total: 2,
    run_attempts_total: 2,
    run_attempt_duration_ms_milliseconds_count: 2,
    run_oldest_queued_age_ms_milliseconds: 250,
    run_tool_invocations_total: 2,
    run_tool_duration_ms_milliseconds_sum: 30,
    run_tool_replays_total: 2,
    run_approval_wait_ms_milliseconds_count: 2,
    run_approval_decisions_total: 2,
    run_context_compaction_duration_ms_milliseconds_sum: 600,
    workflow_completion_ms_sum: 10000,
    scheduled_task_delivery_attempts_total: 2,
    media_upload_attempt_total: 2,
    run_context_input_tokens_sum: 192000,
    voice_turn_latency_ms_milliseconds_sum: 300,
    gen_ai_client_inference_duration_seconds_count: 4,
    gen_ai_client_inference_time_to_first_chunk_seconds_count: 2,
    gaia_model_time_to_first_text_seconds_count: 2,
    gen_ai_client_inference_usage_input_tokens_total: 40,
    gen_ai_client_inference_usage_output_tokens_total: 12,
    gen_ai_client_inference_usage_cache_read_input_tokens_total: 24,
    gen_ai_client_inference_usage_reasoning_output_tokens_total: 4,
    gaia_model_usage_reports_total: 4,
  })) {
    const values = metrics.filter(item => item.metric.__name__ === name);
    assert.equal(values.length, 1, name);
    assert.equal(Number(values[0].value[1]), expected, name);
  }
  assert(!metrics.some(item => item.metric.__name__ === 'gaia_model_reported_cost_microunits_total'));
  const [p95] = await query(
    `histogram_quantile(0.95, sum by (le) (rate(run_queue_wait_ms_milliseconds_bucket{${selector}}[10m])))`,
  );
  assert(Number(p95?.value[1]) > 10000, 'The 30-second fixture must exceed the alert threshold');
}

// Keep real resource attributes, auth headers and sampling policies out of this isolated process.
for (const key of Object.keys(process.env)) {
  if (key.startsWith('OTEL_')) delete process.env[key];
}

await eventually(verifyProvisioning);
const traceId = await exerciseBackend();
const instance = await eventually(() => verifyTrace(traceId));
await eventually(() => verifyMetrics(instance));
console.log('Verified GAIA SDK export, correlated traces and logs, redaction, queue p95, counts and usage.');
