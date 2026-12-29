import assert from 'node:assert/strict';
import { z } from 'zod';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createAcceptanceAuthEnvironment } from '../approvals/support/acceptanceAuthEnvironment.js';

const app = fileURLToPath(new URL('../../../../../apps/backend/', import.meta.url));
const directory = await mkdtemp(join(tmpdir(), 'gaia-telemetry-test-'));
const enabled = !process.argv.includes('--disabled');
const service = 'gaia-probe-' + randomBytes(4).toString('hex');

function local(component: string, port: number) {
  const value = Number(process.env['GAIA_COMPOSE_' + component + '_PORT'] ?? port);
  assert(Number.isInteger(value) && value > 0 && value <= 65535);
  return 'http://127.0.0.1:' + value;
}

const collector = local('OTLP_HTTP', 4318) + '/v1/';
const prometheus = local('PROMETHEUS', 9090);
const jaeger = local('JAEGER', 16686);
const loki = local('LOKI', 3100);
const approvals = new Map<string, { decision: string; admission: string }>();

const logStreams = z.object({
  data: z.object({ result: z.array(z.object({
    stream: z.record(z.string(), z.string()),
    values: z.array(z.tuple([z.string(), z.string()])),
  })) }),
});

const metricSeries = z.object({
  metric: z.record(z.string(), z.string()),
  value: z.tuple([z.number(), z.string()]),
});

const traceSpan = z.object({
  operationName: z.string(),
  references: z.array(z.object({ refType: z.string() })),
  tags: z.array(z.object({ key: z.string(), value: z.unknown() })),
});

const observedMetrics = z.object({ data: z.object({ result: z.array(metricSeries) }) });
const observedTraces = z.object({ data: z.array(z.object({ spans: z.array(traceSpan) })) });

const runState = z.object({
  status: z.string(),
  statusDetail: z.string().nullish(),
  errorCode: z.string().nullish(),
});

const recoveryState = z.object({
  pendingApproval: z.object({ approvalRequestId: z.string() }).nullish(),
});

const inspection = z.object({
  status: z.string(),
  admissionTraceId: z.string().optional(),
  usage: z.object({
    reservations: z.number(),
    missingTokenReports: z.number(),
    inputTokens: z.number().optional(),
    outputTokens: z.number().optional(),
    cachedInputTokens: z.number().optional(),
    reasoningOutputTokens: z.number().optional(),
    unpriced: z.number(),
  }),
  timeline: z.array(z.object({ kind: z.string(), status: z.string().optional() })),
});

async function read(url: string) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10000) });
  assert(response.ok, 'Local observability endpoint returned ' + response.status);
  return response.json();
}

async function verifyLogs() {
  const query = '{service_name="' + service + '"} |= "GAIA run "';
  const url = loki + '/loki/api/v1/query_range?since=1h&query=' + encodeURIComponent(query);
  const deadline = Date.now() + 45000;

  for (;;) {
    const result = logStreams.parse(await read(url));
    const rows = result.data.result.flatMap(({ stream, values }) => values.map(([, body]) => ({ stream, body })));
    const attempts = rows.filter(row => row.body === 'GAIA run attempt finished');
    const decisions = rows.filter(row => row.body === 'GAIA run approval decided');

    if (Date.now() < deadline && (attempts.length < 14 || decisions.length < 2)) {
      await sleep(1000);
      continue;
    }

    assert.equal(attempts.length, 14);
    assert.equal(decisions.length, 2);
    assert.equal(approvals.size, 2);
    const markers = /private-marker|synthetic-local-only|run-test@|synthetic_check|Synthetic check complete/;
    assert.doesNotMatch(JSON.stringify(rows), markers);
    // Search every log line from this isolated service, including auto-instrumented Winston messages.
    const unexpected = '{service_name="' + service + '"} |~ "' + markers.source + '"';
    const matches = await read(loki + '/loki/api/v1/query_range?since=1h&limit=1&query=' + encodeURIComponent(unexpected));
    assert.equal(logStreams.parse(matches).data.result.length, 0, 'Sensitive data found in an application log');

    for (const [id, { decision, admission }] of approvals) {
      const related = rows.filter(row => row.stream.gaia_run_id === id);
      const outcomes = related.map(row => row.stream.gaia_run_outcome ?? row.stream.gaia_approval_decision);

      assert.equal(outcomes.length, 3);
      assert.deepEqual(new Set(outcomes), new Set([decision, 'waiting_for_approval', 'completed']));
      assert(related.every(row => row.stream.gaia_run_admission_trace_id === admission));
      assert.equal(new Set(related.map(row => row.stream.trace_id)).size, 3);

      for (const { stream } of related) {
        assert.match(stream.trace_id, /^[0-9a-f]{32}$/);
        if (stream.gaia_approval_decision) {
          assert.equal(stream.gaia_approval_gated_calls, '1');
          assert(Number(stream.gaia_approval_wait_ms) >= 0);
        } else {
          assert(Number(stream.gaia_run_duration_ms) >= 0);
        }
      }
    }
    return;
  }
}

async function verifySignals() {
  // Check a single isolated process. No extrapolation, rate calculations or baseline subtraction.
  const counts = {
    runs_created_total: 12,
    run_release_attempt_ms_count: 14,
    run_feedback_submissions_total: 2,
    run_client_experience_ms_count: 2,
    run_client_measurements_total: 8,
    gaia_run_first_settlements_total: 14,
    runs_completed_total: 12,
    run_attempts_total: 14,
    run_approval_requests_total: 2,
    run_approval_decisions_total: 2,
    run_tool_invocations_total: 1,
    gen_ai_client_inference_duration_seconds_count: 14,
    // Eleven full reports plus one input-only report, one explicit zero and one missing report.
    gen_ai_client_inference_usage_input_tokens_total: 11 * 120 + 12,
    gen_ai_client_inference_usage_output_tokens_total: 11 * 25,
    gen_ai_client_inference_usage_cache_read_input_tokens_total: 11 * 80,
    gen_ai_client_inference_usage_reasoning_output_tokens_total: 11 * 5,
    gaia_model_usage_reports_total: 14,
  };
  const expression = '{job="' + service + '",__name__=~"' + Object.keys(counts).join('|') + '"}';
  const deadline = Date.now() + 90000;

  for (;;) {
    const metrics = observedMetrics.parse(await read(prometheus + '/api/v1/query?query=' + encodeURIComponent(expression)));
    const totals: Record<string, number> = {};

    for (const { metric, value } of metrics.data.result) {
      const { __name__: key } = metric;
      totals[key] = (totals[key] ?? 0) + Number(value[1]);
    }

    if (Date.now() >= deadline || totals.runs_completed_total === 12) {
      assert.deepEqual(totals, counts);
      const decisions: Record<string, number> = {};
      const coverage: Record<string, number> = {};
      for (const { metric, value } of metrics.data.result) {
        if (metric.__name__ === 'run_approval_decisions_total') decisions[metric.decision] = Number(value[1]);
        if (metric.__name__ === 'gaia_model_usage_reports_total') coverage[metric.gaia_token_usage] = Number(value[1]);
      }
      assert.deepEqual(decisions, { approved: 1, rejected: 1 });
      assert.deepEqual(coverage, { complete: 12, partial: 1, missing: 1 });
      break;
    }

    await sleep(1500);
  }

  for (;;) {
    const result = await read(jaeger + '/api/traces?service=' + service + '&operation=gaia.run.execute&limit=100&lookback=1h');
    const spans = observedTraces.parse(result).data.flatMap(item => item.spans);
    const operations = (name: string) => spans.filter(span => span.operationName === name);
    const attempts = operations('gaia.run.execute');

    if (Date.now() < deadline && (attempts.length < 14 || operations('chat gpt').length < 14)) {
      await sleep(1500);
      continue;
    }

    assert.equal(attempts.length, 14);
    assert.equal(operations('gaia.run.context').length, 14);
    assert.equal(operations('chat gpt').length, 14);
    assert.equal(operations('execute_tool').length, 1);
    assert(attempts.every(span => span.references.some(reference => reference.refType === 'FOLLOWS_FROM')));
    const outcomes = attempts.map(span => span.tags.find(tag => tag.key === 'gaia.run.outcome')?.value);
    assert.equal(outcomes.filter(outcome => outcome === 'waiting_for_approval').length, 2);
    assert.equal(outcomes.filter(outcome => outcome === 'completed').length, 12);

    const raw = JSON.stringify(result);
    for (const marker of ['private-marker', 'Synthetic check complete', 'synthetic-local-only', 'test.sqlite',
      'process.command_args', 'process.owner', 'db.statement', 'url.full', 'run-test@']) {
      assert(!raw.includes(marker), 'Unexpected sensitive field in exported traces: ' + marker);
    }
    break;
  }
}

let calls = 0;
let approved = 0;

// These sequential scenarios exercise the provider decoder, persisted usage and inspector together.
const receipts = {
  missing: undefined,
  partial: { input_tokens: 12 },
  zero: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
  full: {
    input_tokens: 120, output_tokens: 25, total_tokens: 145,
    input_tokens_details: { cached_tokens: 80 }, output_tokens_details: { reasoning_tokens: 5 },
  },
};

let receipt: keyof typeof receipts = 'full';

function checkUsage(usage: z.infer<typeof inspection>['usage'], expected: keyof typeof receipts, invoked: number) {
  const sample = receipts[expected];
  assert.equal(usage.reservations, invoked);
  assert.equal(usage.missingTokenReports, expected === 'missing' || expected === 'partial' ? invoked : 0);
  assert.equal(usage.inputTokens, sample ? sample.input_tokens * invoked : undefined);
  assert.equal(usage.outputTokens, sample && 'output_tokens' in sample ? sample.output_tokens * invoked : undefined);
  assert.equal(usage.cachedInputTokens, expected === 'full' ? 80 * invoked : undefined);
  assert.equal(usage.reasoningOutputTokens, expected === 'full' ? 5 * invoked : undefined);
  assert.equal(usage.unpriced, invoked);
}

const vendor = createHttpServer(async (request, response) => {
  const body = [];
  for await (const chunk of request) body.push(chunk);
  const data = JSON.parse(Buffer.concat(body).toString());
  const send = (payload: object) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(payload));

  if (request.url?.endsWith('input_tokens')) return send({ object: 'response.input_tokens', input_tokens: 120 });
  if (!request.url?.endsWith('responses')) return response.writeHead(400).end();

  calls++;
  const tool = data.tools?.some((entry: {name: string}) => entry.name === 'synthetic_check')
    && !data.input.some((item: {type: string}) => item.type === 'function_call_output');
  const output = tool
    ? { type: 'function_call', status: 'completed', id: 'fc_' + calls, call_id: 'call_' + calls, name: 'synthetic_check', arguments: '{}' }
    : { type: 'message', id: 'msg_' + calls, role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: 'Synthetic check complete.', annotations: [] }] };
  const result = {
    object: 'response', id: 'resp_' + calls, model: data.model, status: 'completed', output: [output],
    usage: receipts[receipt],
  };
  if (!data.stream) return send(result);

  response.writeHead(200, { 'content-type': 'text/event-stream' });
  function event(type: string, values: object) {
    response.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...values }) + '\n\n');
  }
  event('response.created', { response: { ...result, output: [], status: 'in_progress' } });
  event('response.output_item.added', { item: output, output_index: 0 });
  if (!tool) event('response.output_text.delta', { delta: 'Synthetic check complete.', item_id: output.id, output_index: 0, content_index: 0 });
  event('response.output_item.done', { item: output, output_index: 0 });
  event('response.completed', { response: result });
  response.end();
});
vendor.listen(0, '127.0.0.1');
await once(vendor, 'listening');
const socket = vendor.address();
assert(socket && typeof socket !== 'string');

async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  await new Promise<void>((done) => server.close(() => done()));
  return address.port;
}
const port = await freePort();
const base = 'http://127.0.0.1:' + port;
const email = 'run-test@example.invalid';
const password = 'Gaia-1!' + randomBytes(24).toString('hex');
const model = 'openai/gpt-5.4-mini';

const env: NodeJS.ProcessEnv = {
  // Deliberately exclude workstation database, auth, OAuth, and deployment credentials.
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  TEMP: directory,
  TMP: directory,
  TMPDIR: directory,
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  ...createAcceptanceAuthEnvironment('isolated-telemetry-acceptance'),
  GAIA_FRAMEWORK_CONFIG_DIR: directory,
  NODE_ENV: 'development',
  GAIA_ENV: 'development',
  PORT: String(port),
  HOST: '127.0.0.1',
  API_BASE_URL: base,
  PUBLIC_API_BASE_URL: base + '/api/v1',
  FRONTEND_BASE_URL: base,
  ALLOWED_ORIGINS: base,
  USE_HTTPS: 'false',
  GAIA_DEPLOYMENT_MODE: 'standalone',
  GAIA_PROCESS_ROLE: 'combined',
  DATABASE_TYPE: 'sqlite',
  SQLITE_FILENAME: join(directory, 'test.sqlite'),
  DATABASE_MIGRATIONS_MODE: 'auto',
  REDIS_ENABLED: 'false',
  QUEUE_PROVIDER: 'memory',
  GAIA_ROUTING_PROVIDER: 'local',
  GAIA_RATE_LIMIT_PROVIDER: 'memory',
  BLOB_STORAGE_ENABLED: 'false',
  EMAIL_ENABLED: 'false',
  ENABLE_KNOWLEDGE_GRAPH: 'false',
  MCP_ENABLED: 'false',
  RUNTIME_EXECUTOR_ENABLED: 'false',
  CODE_REVIEW_ENABLED: 'false',
  OTEL_ENABLED: String(enabled),
  RUN_CLIENT_SAMPLE_RATE: '1',
  GAIA_VERSION: '1.2.3',
  INITIAL_OWNER_EMAIL: email,
  INITIAL_OWNER_PASSWORD: password,
  GAIA_AUTH_EMAIL_ENABLED: 'true',
  GAIA_ACCESS_MODE: 'restricted',
  TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  EMAIL_CONFIRMATION_TOKEN_HMAC_KEY: randomBytes(32).toString('hex'),
  PASSWORD_RESET_TOKEN_HMAC_KEY: randomBytes(32).toString('hex'),
  IDENTITY_LINK_TOKEN_HMAC_KEY: randomBytes(32).toString('hex'),
  OPENAI_LLM_PROVIDER_ENABLED: 'true',
  OPENAI_API_KEY: 'synthetic-local-only',
  OPENAI_BASE_URL: 'http://127.0.0.1:' + socket.port + '/v1',
  OTEL_SERVICE_NAME: service,
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: collector + 'traces',
  OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: collector + 'logs',
  OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: collector + 'metrics',
  OTEL_METRIC_EXPORT_INTERVAL: '2500',
  OTEL_BSP_SCHEDULE_DELAY: '1000',
  MEMORY_SEMANTIC_MODE: 'disabled',
  GAIA_WORKER_HEALTH_PORT: String(await freePort()),
};
await copyFile(join(app, 'config.yaml'), join(directory, 'config.yaml'));
const instrumentation = import.meta.resolve('@gaia-framework/backend-core/instrumentation');
const entrypoint = import.meta.resolve('@gaia-framework/backend-core');
const child = spawn(process.execPath, ['--input-type=module', '--eval', `
  import { initializeGaiaTelemetry } from '${instrumentation}';
  await initializeGaiaTelemetry();
  const { startGaiaBackend } = await import('${entrypoint}');
  await startGaiaBackend({ tools: [{
    id: 'telemetry-check', isEnabled: true, description: 'Synthetic local check',
    functions: [{
      schema: { name: 'synthetic_check', description: 'Local synthetic receipt',
        parameters: { type: 'object', properties: {}, required: [], additionalProperties: false } },
      approval: { mode: 'always' },
      handler: async () => { process.send('approved'); return { ok: true }; },
    }],
  }] });
`], { cwd: directory, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env });
child.on('message', message => { if (message === 'approved') approved++; });

try {
  console.log('Service', service);
  const deadline = Date.now() + 120000;
  while (!(await fetch(base + '/health/ready').catch(() => undefined))?.ok) {
    assert.ok(Date.now() < deadline && child.exitCode === null, 'Disposable API did not become ready');
    await sleep(500);
  }

  const login = await fetch(base + '/api/v1/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-gaia-client': 'gaia-web' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie().find(value => value.startsWith('gaia_access='));
  assert.ok(cookie);
  const token = decodeURIComponent(cookie.split(';')[0].slice('gaia_access='.length));
  async function api(path: string, body?: object) {
    const res = await fetch(base + '/api/v1/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.ok(res.ok, path.split('/')[0] + ' returned ' + res.status);
    if (res.status === 204 || path === 'auth/logout') return {};
    return res.json();
  }
  const config = z.object({
    sampleRate: z.number(), coverageEnabled: z.boolean(), conversationInspectionEnabled: z.boolean(),
  }).parse(await api('runs/experience/config'));
  assert.equal(config.sampleRate, enabled ? 1 : 0);
  assert.equal(config.coverageEnabled, enabled);
  assert.equal(config.conversationInspectionEnabled, true);
  await api('runs/experience', { platform: 'web', samples: [], coverage: [
    { stage: 'first_text', outcome: 'started', count: 2 },
    { stage: 'first_text', outcome: 'discarded', count: 1 },
    { stage: 'final_render', outcome: 'started', count: 2 },
    { stage: 'final_render', outcome: 'dropped', count: 1 },
  ] });
  await api('runs/experience', { platform: 'web', coverage: [], samples: [
    { stage: 'first_text', durationMs: 37 }, { stage: 'final_render', durationMs: 55 },
  ] });
  const durations: number[] = [];
  const variants = ['missing', 'partial', 'zero'] as const;
  for (const scenario of ['approve', 'reject', ...new Array<string>(10).fill('text')]) {
    receipt = scenario === 'text' ? variants.at(durations.length) ?? 'full' : 'full';
    const chat = z.object({ id: z.string() }).parse(await api('conversations', { title: 'Telemetry ' + scenario, model }));
    const start = performance.now();
    const { runId } = z.object({ runId: z.string() }).parse(await api('runs', {
      conversationId: chat.id, model, content: [{ type: 'text', text: 'Synthetic probe, private-marker-2947.' }],
      tools: scenario === 'text' ? [] : [{ name: 'telemetry-check' }],
      providerStreamingEnabled: false,
    }));
    const route = 'runs/' + runId;
    let decided = false;
    for (;;) {
      const run = runState.parse(await api(route));
      if (run.status === 'completed') break;
      assert.notEqual(run.status, 'failed', 'Failed Run: ' + run.errorCode);
      assert(performance.now() - start < 30000);
      if (!decided && run.statusDetail === 'waiting_for_approval') {
        const recovery = recoveryState.parse(await api(route + '/recovery'));
        assert.equal(approved, scenario === 'approve' ? 0 : 1);
        if (recovery.pendingApproval) {
          await api(route + '/approvals/' + recovery.pendingApproval.approvalRequestId + '/' + scenario, {});
          decided = true;
        }
      }
      await sleep(10);
    }
    if (scenario === 'text') durations.push(performance.now() - start);
    else assert(decided);

    const rawReport = await api(route + '/inspection');
    assert(!JSON.stringify(rawReport).includes('private-marker'));
    const report = inspection.parse(rawReport);
    assert.equal(report.status, 'completed');
    assert.equal(!!report.admissionTraceId, enabled);
    const invoked = scenario === 'text' ? 1 : 2;
    checkUsage(report.usage, receipt, invoked);

    const page = await api('runs/conversations/' + chat.id + '/inspection');
    assert(!JSON.stringify(page).includes('private-marker'));
    const revision = z.object({ tools: z.string(), instructions: z.string(), settings: z.string(), agent: z.string() });
    const summary = z.object({
      turns: z.array(z.object({ runId: z.string(), model: z.string(), versions: revision })).length(1),
      partial: z.boolean(),
      usage: inspection.shape.usage,
      models: z.array(z.object({ model: z.string(), usage: inspection.shape.usage })).length(1),
    }).parse(page);

    assert.equal(summary.turns[0].runId, runId);
    assert.equal(summary.turns[0].model, model);
    assert.equal(summary.partial, false);
    assert.deepEqual(summary.turns[0].versions, z.object({ versions: revision }).parse(rawReport).versions);
    assert.deepEqual(summary.usage, report.usage);
    assert.deepEqual(summary.models[0], { model, usage: report.usage });
    if (scenario !== 'text') {
      if (enabled && report.admissionTraceId) {
        approvals.set(runId, { decision: scenario === 'approve' ? 'approved' : 'rejected', admission: report.admissionTraceId });
      }

      const feedback = scenario === 'approve' ? { rating: 'positive' } : { rating: 'negative', reason: 'wrong_tool' };
      await api(route + '/feedback', feedback);
      const sample = await api(route + '/inspection/sample');
      assert(!/synthetic_check|private-marker|openai|runId|traceId/i.test(JSON.stringify(sample)));

      const until = Date.now() + 5000;
      // Writes are intentionally not awaited by the worker or the end-user request.
      for (;;) {
        const detail = z.object({
          feedback: z.object({ rating: z.string(), reason: z.string().optional() }),
          tree: z.object({ usage: z.object({ reservations: z.number() }) }),
          diagnostics: z.object({ operations: z.array(z.object({ kind: z.string() })) }).optional(),
        }).parse(await api(route + '/inspection'));
        assert.deepEqual(detail.feedback, feedback);
        assert.equal(detail.tree.usage.reservations, 2);
        const kinds = detail.diagnostics?.operations.map(item => item.kind) ?? [];
        if (kinds.filter(k => k === 'attempt').length >= 2) {
          assert.equal(kinds.filter(k => k === 'approval').length, 1);
          assert.equal(kinds.filter(k => k === 'admission').length, 1);
          assert.equal(kinds.filter(k => k === 'model').length, 2);
          assert.equal(kinds.filter(k => k === 'tool').length, scenario === 'approve' ? 1 : 0);
          break;
        }
        assert(Date.now() < until, 'Missing durable operations');
        await sleep(50);
      }
      const tool = report.timeline.find(item => item.kind === 'tool');
      assert.equal(tool?.status, scenario === 'approve' ? 'completed' : 'rejected');
    }
  }
  assert.equal(approved, 1);
  assert.equal(calls, 14);
  await api('auth/logout', {});
  console.log('Completed', { enabled, calls, approved, durations: durations.map(Math.round) });
  if (enabled) {
    await verifySignals();
    await verifyLogs();
  }
} finally {
  child.kill();
  vendor.close();
  if (child.exitCode === null) await once(child, 'exit').catch(() => undefined);
  await rm(directory, { recursive: true, force: true, maxRetries: 3 });
}
