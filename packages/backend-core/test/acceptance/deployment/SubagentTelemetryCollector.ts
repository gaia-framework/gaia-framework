import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);

/** Real OTLP receiver and file exporter, isolated from the user's observability stack. */
export async function startSubagentTelemetryCollector(directory: string, azureMonitorConnectionString?: string) {
  const name = `gaia-subagent-otel-${randomBytes(6).toString('hex')}`;
  const output = join(directory, 'collector');
  const config = join(directory, 'collector.yaml');
  const environmentPath = join(directory, 'collector-private.env');
  const docker = async (args: string[]) => (await execute('docker', args, { windowsHide: true, timeout: 60_000 })).stdout.trim();
  const close = async () => {
    assert(/^gaia-subagent-otel-[a-f0-9]{12}$/.test(name));
    try { await docker(['rm', '--force', name]); }
    finally { await rm(environmentPath, { force: true }); }
  };
  try {
    await mkdir(output);
    if (azureMonitorConnectionString) {
      assert(/^InstrumentationKey=[a-f0-9-]+;/i.test(azureMonitorConnectionString) && !/[\r\n]/.test(azureMonitorConnectionString));
      await writeFile(environmentPath, `APPLICATIONINSIGHTS_CONNECTION_STRING=${azureMonitorConnectionString}\n`, { mode: 0o600 });
    }
    await writeFile(config, `receivers:
  otlp:
    protocols:
      http:
        endpoint: 0.0.0.0:4318
processors:
  filter/qualification:
    error_mode: propagate
    metrics:
      metric:
        - 'name != "gaia.subagents.execution_attempts" and name != "gaia.subagents.execution_duration"'
exporters:
${azureMonitorConnectionString ? '  azuremonitor:\n    connection_string: "${env:APPLICATIONINSIGHTS_CONNECTION_STRING}"\n' : ''}
  file/traces:
    path: /output/traces.jsonl
  file/metrics:
    path: /output/metrics.jsonl
  file/logs:
    path: /output/logs.jsonl
service:
  telemetry:
    logs:
      level: error
  pipelines:
    traces:
      receivers: [otlp]
      exporters: [file/traces${azureMonitorConnectionString ? ', azuremonitor' : ''}]
    metrics:
      receivers: [otlp]
      processors: [filter/qualification]
      exporters: [file/metrics${azureMonitorConnectionString ? ', azuremonitor' : ''}]
    logs:
      receivers: [otlp]
      exporters: [file/logs]
`);
    await docker(['run', '--rm', '--detach', '--name', name, '--publish', '127.0.0.1::4318',
      ...(azureMonitorConnectionString ? ['--env-file', environmentPath] : []),
      '--mount', `type=bind,source=${config},target=/etc/otelcol-contrib/config.yaml,readonly`,
      '--mount', `type=bind,source=${output},target=/output`, 'otel/opentelemetry-collector-contrib:0.157.0']);
    const port = (await docker(['port', name, '4318/tcp'])).split(':').at(-1)!;
    assert(/^\d+$/.test(port));
    await writeFile(join(directory, 'collector-ownership.json'), JSON.stringify({ container: name, publishedPort: Number(port) }));
    return { endpoint: `http://127.0.0.1:${port}`, output, close };
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
}

export async function verifySubagentTelemetry(output: string, expected?: {
  runIds: ReadonlySet<string>; metricsAfterMs: number;
}): Promise<Record<string, number>> {
  const files = await readdir(output);
  assert(files.includes('traces.jsonl') && files.includes('metrics.jsonl'), 'Real collector must export both signals');
  const traces = parseExportLines(await readFile(join(output, 'traces.jsonl'), 'utf8'));
  const spans = traces.flatMap(batch => objects(batch.resourceSpans).flatMap(resource => objects(resource.scopeSpans)
    .flatMap(scope => objects(scope.spans)))).filter(span => span.name === 'gaia.run.execute');
  assert(spans.length > 100, 'Collector must observe child execution and parent wait/resume attempts');
  const ids = new Set(spans.map(span => `${span.traceId}:${span.spanId}`));
  const linked = spans.filter(span => objects(span.links ?? []).some(link => ids.has(`${link.traceId}:${link.spanId}`)));
  assert(linked.length > 0, 'Exported durable execution links must resolve to real exported spans');
  const roles = new Set<string>();
  for (const span of spans) {
    const attributes = objects(span.attributes);
    assert(attributes.every(attribute => ['gaia.run.id', 'gaia.run.role', 'gaia.run.outcome'].includes(String(attribute.key))),
      'Run spans may contain only safe bounded identity/role/outcome attributes');
    for (const attribute of attributes) if (attribute.key === 'gaia.run.role') roles.add(String((attribute.value as Record<string, unknown>).stringValue));
  }
  assert(roles.has('child') && roles.has('parent'));
  if (expected) {
    const observed = new Set(spans.flatMap(span => objects(span.attributes)
      .filter(attribute => attribute.key === 'gaia.run.id').map(attribute => String((attribute.value as Record<string, unknown>).stringValue))));
    assert([...expected.runIds].every(id => observed.has(id)), 'Collector must observe every current-cohort Run');
  }
  const metricText = await readFile(join(output, 'metrics.jsonl'), 'utf8');
  const metrics = parseExportLines(metricText)
    .flatMap(batch => objects(batch.resourceMetrics).flatMap(resource => objects(resource.scopeMetrics).flatMap(scope => objects(scope.metrics))));
  for (const name of ['gaia.subagents.execution_attempts', 'gaia.subagents.execution_duration']) {
    assert(metrics.some(metric => metric.name === name), `Real collector must export ${name}`);
    if (expected) {
      const points = metrics.filter(metric => metric.name === name)
        .flatMap(metric => objects(((metric.sum ?? metric.histogram) as Record<string, unknown>).dataPoints));
      assert(points.some(point => BigInt(String(point.timeUnixNano)) >= BigInt(expected.metricsAfterMs) * 1_000_000n),
        'Collector must export fresh metrics for the current cohort');
    }
  }
  return { executionSpans: spans.length, resolvedSpanLinks: linked.length, metricExports: metrics.length };
}

function objects(value: unknown): Array<Record<string, unknown>> {
  assert(Array.isArray(value));
  return value as Array<Record<string, unknown>>;
}

function parseExportLines(contents: string): Array<Record<string, unknown>> {
  // The collector can be flushing its final record while a periodic observation reads the file.
  const lines = contents.split('\n');
  return lines.flatMap((line, index) => {
    if (!line) return [];
    try { return [JSON.parse(line) as Record<string, unknown>]; }
    catch (error) {
      if (error instanceof SyntaxError && index === lines.length - 1) return [];
      throw error;
    }
  });
}
