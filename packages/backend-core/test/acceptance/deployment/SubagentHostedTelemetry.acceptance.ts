import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { startSubagentTelemetryCollector, verifySubagentTelemetry } from './SubagentTelemetryCollector.ts';

const execute = promisify(execFile);
const enabled = process.env.GAIA_RUN_SUBAGENT_HOSTED_TELEMETRY_ACCEPTANCE === 'true';

(enabled ? describe : describe.skip)('Existing Azure development telemetry ingestion (sanitized recorded execution)', function () {
  this.timeout(900_000);

  it('exports a bounded actual execution cohort and queries its spans and metrics from the existing resource', async () => {
    const source = process.env.GAIA_SUBAGENT_HOSTED_EXPORT_DIRECTORY;
    const resourceId = process.env.GAIA_SUBAGENT_AZURE_INSIGHTS_RESOURCE_ID;
    assert(source && resourceId && /\/providers\/microsoft.insights\/components\/[a-z0-9-]*dev[a-z0-9-]*$/i.test(resourceId),
      'Explicit previously recorded collector output and an existing development Application Insights resource are required');
    const localEvidence = await verifySubagentTelemetry(source);
    const directory = await mkdtemp(join(tmpdir(), 'gaia-subagent-hosted-telemetry-'));
    const service = `gaia-subagent-deployment-acceptance-${randomBytes(8).toString('hex')}`;
    // Capture the credential privately. No CLI stdout, connection string or user configuration is logged.
    const show = await azure(['resource', 'show', '--ids', resourceId, '--query', 'properties.ConnectionString', '--output', 'tsv']);
    const connection = show.trim();
    assert(connection.startsWith('InstrumentationKey='), 'Existing development ingestion configuration must be available');
    const collector = await startSubagentTelemetryCollector(directory, connection);
    let exportedSpans = 0;
    let metricBatches = 0;
    try {
      await delay(1000);
      const traceLines = (await readFile(join(source, 'traces.jsonl'), 'utf8')).trim().split('\n');
      const traceBatches = traceLines.map(line => JSON.parse(line) as Record<string, unknown>);
      const latestEnd = traceBatches.flatMap(batch => objects(batch.resourceSpans).flatMap(resource => objects(resource.scopeSpans)
        .flatMap(scope => objects(scope.spans)))).reduce((latest, span) => {
        const ended = BigInt(String(span.endTimeUnixNano));
        return ended > latest ? ended : latest;
      }, 0n);
      const observationOffset = BigInt(Date.now()) * 1_000_000n - latestEnd;
      for (const batch of traceBatches) {
        for (const resource of objects(batch.resourceSpans)) {
          resource.resource = { attributes: [{ key: 'service.name', value: { stringValue: service } }] };
          for (const scope of objects(resource.scopeSpans)) {
            scope.spans = objects(scope.spans).filter(span => span.name === 'gaia.run.execute');
            for (const span of objects(scope.spans)) {
              assert(objects(span.attributes).every(attribute => ['gaia.run.id', 'gaia.run.role', 'gaia.run.outcome'].includes(String(attribute.key))));
              // A common offset preserves real durations and cross-span ordering in the bounded replay.
              span.startTimeUnixNano = String(BigInt(String(span.startTimeUnixNano)) + observationOffset);
              span.endTimeUnixNano = String(BigInt(String(span.endTimeUnixNano)) + observationOffset);
              exportedSpans++;
            }
          }
        }
        assert(exportedSpans <= 1000, 'Hosted qualification has a hard one-thousand-span budget');
        await post('/v1/traces', batch);
      }
      const metricLines = (await readFile(join(source, 'metrics.jsonl'), 'utf8')).trim().split('\n');
      // One completed export per process is sufficient and bounds ingestion independently of soak duration.
      for (const line of metricLines.slice(-4)) {
        const batch = JSON.parse(line) as Record<string, unknown>;
        for (const resource of objects(batch.resourceMetrics)) {
          resource.resource = { attributes: [{ key: 'service.name', value: { stringValue: service } }] };
          for (const scope of objects(resource.scopeMetrics)) {
            scope.metrics = objects(scope.metrics).filter(metric => ['gaia.subagents.execution_attempts', 'gaia.subagents.execution_duration'].includes(String(metric.name)));
            for (const metric of objects(scope.metrics)) {
              const signal = (metric.sum ?? metric.histogram) as Record<string, unknown>;
              for (const point of objects(signal.dataPoints)) {
                assert(objects(point.attributes ?? []).every(attribute => ['role', 'outcome'].includes(String(attribute.key))));
                if (point.startTimeUnixNano && unixNanoseconds(point.startTimeUnixNano) !== 0n)
                  point.startTimeUnixNano = String(unixNanoseconds(point.startTimeUnixNano) + observationOffset);
                point.timeUnixNano = String(unixNanoseconds(point.timeUnixNano) + observationOffset);
              }
            }
          }
        }
        await post('/v1/metrics', batch);
        metricBatches++;
      }
      assert(exportedSpans > 100 && metricBatches > 0);
      const deadline = Date.now() + 600_000;
      let observed: unknown;
      while (Date.now() < deadline) {
        const result = JSON.parse(await azure(['monitor', 'app-insights', 'query', '--ids', resourceId,
          '--analytics-query', `union (dependencies | where cloud_RoleName == '${service}' | summarize count=count(), operations=dcount(operation_Id) | extend signal='spans' | project signal,count,operations), (customMetrics | where cloud_RoleName == '${service}' and name in ('gaia.subagents.execution_attempts','gaia.subagents.execution_duration') | summarize count=count(), operations=dcount(name) | extend signal='metrics' | project signal,count,operations)`,
          '--offset', '1h', '--output', 'json'])) as { tables?: Array<{ rows: unknown[][] }> };
        observed = result.tables?.flatMap(table => table.rows) ?? [];
        const rows = observed as unknown[][];
        if (rows.some(row => row[0] === 'spans' && Number(row[1]) > 100)
          && rows.some(row => row[0] === 'metrics' && Number(row[2]) === 2)) break;
        await delay(30_000);
      }
      const rows = observed as unknown[][];
      assert(rows.some(row => row[0] === 'spans' && Number(row[1]) > 100), 'Existing Azure resource must return actual test execution spans');
      assert(rows.some(row => row[0] === 'metrics' && Number(row[2]) === 2), 'Existing Azure resource must return both exact execution metric instruments');
      const relationshipQuery = `let observed=dependencies | where cloud_RoleName == '${service}'; observed | extend links=parse_json(tostring(customDimensions['_MS.links'])) | mv-expand link=links | extend targetOperation=tostring(link.operation_Id), targetSpan=tostring(link.id) | join kind=inner (observed | project targetOperation=operation_Id, targetSpan=id) on targetOperation,targetSpan | summarize resolvedLinks=count()`;
      const relationship = JSON.parse(await azure(['monitor', 'app-insights', 'query', '--ids', resourceId,
        '--analytics-query', relationshipQuery, '--offset', '1h', '--output', 'json'])) as { tables: Array<{ rows: number[][] }> };
      const hostedResolvedLinks = relationship.tables[0].rows[0][0];
      assert(hostedResolvedLinks > 0, 'Azure-exported durable span links must resolve to actual Azure-exported target spans');
      const evidence = { service, resourceName: resourceId.split('/').at(-1), exportedSpans, metricBatches,
        localEvidence, observed: rows, hostedResolvedLinks, result: 'passed', replayedSanitizedExecution: true,
        observationTimeShiftNs: String(observationOffset), timingPreserved: true };
      await writeFile(join(directory, 'hosted-evidence.json'), JSON.stringify(evidence, null, 2));
      console.info('Existing Azure development telemetry evidence:', JSON.stringify(evidence));
    } finally {
      await collector.close();
    }

    async function post(route: string, batch: Record<string, unknown>) {
      const response = await fetch(`${collector.endpoint}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(batch), signal: AbortSignal.timeout(30_000) });
      assert.equal(response.status, 200, 'The actual local receiver must accept the bounded signal');
    }
  });
});

async function azure(args: string[]): Promise<string> {
  const installed = (await execute('where.exe', ['az'], { windowsHide: true })).stdout.trim().split(/\r?\n/)
    .find(path => path.endsWith('.cmd'));
  assert(installed, 'Installed Azure CLI MSI launcher is required');
  const python = resolve(dirname(installed), '..', 'python.exe');
  const result = await execute(python, ['-IBm', 'azure.cli', ...args],
    { windowsHide: true, timeout: 60_000, maxBuffer: 1_000_000 });
  return result.stdout;
}

function objects(value: unknown): Array<Record<string, unknown>> {
  assert(Array.isArray(value));
  return value as Array<Record<string, unknown>>;
}

function unixNanoseconds(value: unknown): bigint {
  assert(typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint',
    'Telemetry timestamps must be scalar integers');
  return BigInt(String(value));
}
