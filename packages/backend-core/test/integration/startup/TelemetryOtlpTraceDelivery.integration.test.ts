import { expect } from 'chai';
import { afterEach, beforeEach, describe, it } from 'mocha';
import { logs, metrics, trace } from '@opentelemetry/api';
import http from 'node:http';
import path from 'node:path';
import { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sinon from 'sinon';
import { NodeSDK } from '@opentelemetry/sdk-node';

// Enabled delivery tests preload the optional SDK, just as the runtime bootstrap does.
// The disabled-consumer regression below runs in a separate, uninstrumented process.
import '../../../src/infrastructure/telemetry/createGaiaTelemetrySdk.js';

import { createConfigServiceFromFiles } from '../../../src/config/config.js';
import { clearActiveRuntimeContext } from '../../../src/infrastructure/runtime/runtimeContext.js';
import { initializeGaiaTelemetry, shutdownGaiaTelemetry } from '../../../src/instrumentation.js';
import { TelemetryMetricsService } from '../../../src/core/infrastructure/services/telemetry/TelemetryMetricsService.js';
import { IdentityMetrics } from '../../../src/core/application/services/identity/IdentityMetrics.js';

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
);
const telemetryModuleUrl = new URL(
  '../../../build/src/infrastructure/telemetry/instrumentation.js',
  import.meta.url,
).href;

async function runBuiltTelemetryConsumer(script: string): Promise<void> {
  const result = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', script], {
    cwd: packageRoot,
    timeout: 5_000,
    windowsHide: true,
  });

  expect(result.stderr).to.equal('');
}

interface StartupEnvSnapshot {
  GAIA_FRAMEWORK_CONFIG_DIR: string | undefined;
  GAIA_ENV: string | undefined;
  NODE_ENV: string | undefined;
  OTEL_ENABLED: string | undefined;
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: string | undefined;
  OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: string | undefined;
  OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: string | undefined;
}

interface CapturedOtlpRequest {
  method: string | undefined;
  path: string | undefined;
  body: Buffer;
}

function captureStartupEnv(): StartupEnvSnapshot {
  return {
    GAIA_FRAMEWORK_CONFIG_DIR: process.env.GAIA_FRAMEWORK_CONFIG_DIR,
    GAIA_ENV: process.env.GAIA_ENV,
    NODE_ENV: process.env.NODE_ENV,
    OTEL_ENABLED: process.env.OTEL_ENABLED,
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT,
    OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: process.env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT,
    OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: process.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT,
  };
}

function restoreStartupEnv(snapshot: StartupEnvSnapshot): void {
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

async function startCollectorStub(requests: CapturedOtlpRequest[]): Promise<http.Server> {
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];

    request.on('data', (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });

    request.on('end', () => {
      requests.push({
        method: request.method,
        path: request.url,
        body: Buffer.concat(chunks),
      });

      response.statusCode = 200;
      response.end();
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  return server;
}

async function stopServer(server?: http.Server): Promise<void> {
  if (!server) {
    return;
  }

  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  });
}

describe('telemetry OTLP signal delivery integration tests', () => {
  const sandbox = sinon.createSandbox();
  let envSnapshot: StartupEnvSnapshot | undefined;
  let collectorServer: http.Server | undefined;
  let configService: ReturnType<typeof createConfigServiceFromFiles>;
  let capturedRequests: CapturedOtlpRequest[];

  beforeEach(async function () {
    this.timeout(120_000);
    capturedRequests = [];
    collectorServer = await startCollectorStub(capturedRequests);

    const address = collectorServer.address() as AddressInfo;
    const collectorBaseUrl = `http://127.0.0.1:${address.port}`;

    envSnapshot = captureStartupEnv();
    process.env.GAIA_FRAMEWORK_CONFIG_DIR = packageRoot;
    process.env.GAIA_ENV = 'test';
    process.env.NODE_ENV = 'test';
    process.env.OTEL_ENABLED = 'true';
    process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT = `${collectorBaseUrl}/v1/traces`;
    process.env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT = `${collectorBaseUrl}/v1/metrics`;
    process.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT = `${collectorBaseUrl}/v1/logs`;

    configService = createConfigServiceFromFiles();
    const start = sandbox.spy(NodeSDK.prototype, 'start');

    await Promise.all([
      initializeGaiaTelemetry(configService),
      initializeGaiaTelemetry(configService),
    ]);

    sinon.assert.calledOnce(start);
  });

  afterEach(async () => {
    clearActiveRuntimeContext();
    await shutdownGaiaTelemetry();
    sandbox.restore();
    await stopServer(collectorServer);
    collectorServer = undefined;

    if (envSnapshot) {
      restoreStartupEnv(envSnapshot);
      envSnapshot = undefined;
    }
  });

  it('delivers correlated traces and logs plus application metrics to their configured endpoints', async function () {
    this.timeout(10000);

    const metricsService = new TelemetryMetricsService(configService);
    metrics.getMeter('@opentelemetry/instrumentation-pg').createHistogram('db.client.operation.duration').record(0.02, {
      'db.operation.name': 'SELECT',
      'db.namespace': 'private-database',
      'db.client.connection.pool.name': 'localhost:5432/private-pool',
    });
    const identity = new IdentityMetrics(metricsService);
    identity.usage({ inputTokens: 18, outputTokens: 4, costMicroUnits: 7 });
    await identity.timeContext('voice', async () => undefined);
    let traceId: string | undefined;

    await new Promise<void>((resolve, reject) => {
      trace.getTracer('telemetry-otlp-delivery-test').startActiveSpan(
        'otlp-delivery-span',
        (span) => {
          try {
            span.setAttribute('gaia.test.name', 'telemetry-otlp-delivery');
            traceId = span.spanContext().traceId;
            logs.getLogger('telemetry-otlp-delivery-test').emit({ body: 'otlp-delivery-log' });
            metricsService.incrementCounter('runs_dispatched_total', 9, {
              dispatch_class: 'interactive',
              queue_name: 'telemetry-test',
            });
            span.end();
            resolve();
          } catch (error) {
            span.recordException(error as Error);
            span.end();
            reject(error);
          }
        },
      );
    });

    await shutdownGaiaTelemetry();

    const traceRequests = capturedRequests.filter(
      (request) => request.method === 'POST' && request.path === '/v1/traces',
    );

    expect(traceRequests.length).to.be.greaterThan(0);
    expect(traceRequests[0]!.body.length).to.be.greaterThan(0);
    expect(traceRequests.map(request => request.body.toString()).join()).to.include('otlp-delivery-span');

    const logBodies = capturedRequests
      .filter(request => request.method === 'POST' && request.path === '/v1/logs')
      .map(request => request.body.toString());
    expect(logBodies.join()).to.include('otlp-delivery-log');
    expect(traceId).to.match(/^[a-f0-9]{32}$/);
    expect(logBodies.join()).to.include(traceId!);

    const metricPayloads = capturedRequests
      .filter(request => request.method === 'POST' && request.path === '/v1/metrics')
      .map(request => JSON.parse(request.body.toString()) as {
        resourceMetrics: Array<{
          scopeMetrics: Array<{
            metrics: Array<{ name: string; sum?: { dataPoints: Array<{ asDouble?: number }> } }>;
          }>;
        }>;
      });
    const exportedMetrics = metricPayloads.flatMap(payload => payload.resourceMetrics.flatMap(
      resource => resource.scopeMetrics.flatMap(scope => scope.metrics),
    ));
    const dispatchedRuns = exportedMetrics.find(metric => metric.name === 'runs_dispatched_total');
    const database = exportedMetrics.find(metric => metric.name === 'db.client.operation.duration');
    expect(JSON.stringify(database)).to.include('SELECT').and.not.match(/private-database|private-pool/);
    expect(dispatchedRuns?.sum?.dataPoints[0]?.asDouble).to.equal(9);
    expect(exportedMetrics.find(metric => metric.name === 'adaptive_identity_model_reported_cost_micro_units_total')?.sum?.dataPoints[0]?.asDouble).to.equal(7);
    expect(exportedMetrics.some(metric => metric.name === 'adaptive_identity_context_duration_ms')).to.equal(true);
  });
});

describe('built telemetry consumer isolation', () => {
  it('does not load optional telemetry SDKs when a built consumer disables telemetry', async () => {
    const script = `
      import assert from 'node:assert/strict';
      import { registerHooks } from 'node:module';

      registerHooks({
        resolve(specifier, context, nextResolve) {
          assert(![
            '@opentelemetry/sdk-',
            '@opentelemetry/auto-instrumentations',
            '@opentelemetry/exporter-',
          ].some(prefix => specifier.startsWith(prefix)), 'Disabled telemetry loaded an optional SDK');

          return nextResolve(specifier, context);
        },
      });

      const { initializeGaiaTelemetry, shutdownGaiaTelemetry } = await import(${JSON.stringify(telemetryModuleUrl)});
      const disabledConfig = {
        getBoolean(name) {
          assert.equal(name, 'logging.providers.otel.enabled');
          return false;
        },
      };

      await initializeGaiaTelemetry(disabledConfig);
      await shutdownGaiaTelemetry();
    `;

    await runBuiltTelemetryConsumer(script);
  });

  it('coordinates concurrent lifecycle calls and recovers after initialization fails', async () => {
    const adapterUrl = new URL('./createGaiaTelemetrySdk.js', telemetryModuleUrl).href;
    const adapterSource = `
      export function createGaiaTelemetrySdk() {
        const state = globalThis.telemetryFixture;

        return {
          start() {
            state.starts++;

            if (state.failNext) {
              state.failNext = false;
              throw new Error('fixture startup failure');
            }
          },
          async shutdown() {
            state.stops++;
          },
        };
      }
    `;
    const script = `
      import assert from 'node:assert/strict';
      import { registerHooks } from 'node:module';

      globalThis.telemetryFixture = { starts: 0, stops: 0, failNext: false };
      registerHooks({
        load(url, context, nextLoad) {
          if (url === ${JSON.stringify(adapterUrl)}) {
            return { format: 'module', source: ${JSON.stringify(adapterSource)}, shortCircuit: true };
          }

          return nextLoad(url, context);
        },
      });

      const { initializeGaiaTelemetry, shutdownGaiaTelemetry } = await import(${JSON.stringify(telemetryModuleUrl)});
      const config = { getBoolean: () => true };
      const firstInitialization = initializeGaiaTelemetry(config);
      const secondInitialization = initializeGaiaTelemetry(config);
      const firstShutdown = shutdownGaiaTelemetry();
      const secondShutdown = shutdownGaiaTelemetry();

      await Promise.all([firstInitialization, secondInitialization, firstShutdown, secondShutdown]);

      assert.deepEqual(globalThis.telemetryFixture, { starts: 1, stops: 1, failNext: false });

      const initialization = initializeGaiaTelemetry(config);
      const shutdown = shutdownGaiaTelemetry();
      const restart = initializeGaiaTelemetry(config);

      await Promise.all([initialization, shutdown, restart]);
      await shutdownGaiaTelemetry();

      assert.deepEqual(globalThis.telemetryFixture, { starts: 3, stops: 3, failNext: false });

      globalThis.telemetryFixture.failNext = true;
      await assert.rejects(initializeGaiaTelemetry(config), /fixture startup failure/);
      await initializeGaiaTelemetry(config);
      await shutdownGaiaTelemetry();

      assert.deepEqual(globalThis.telemetryFixture, { starts: 5, stops: 5, failNext: false });
    `;

    await runBuiltTelemetryConsumer(script);
  });
});
