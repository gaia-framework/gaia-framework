import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { metrics } from '@opentelemetry/api';
import { AggregationTemporality, InMemoryMetricExporter, MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { TelemetryMetricsService } from './TelemetryMetricsService.js';

describe('TelemetryMetricsService', () => {
  it('updates the same gauge when attribute keys arrive in a different order', async () => {
    const sandbox = sinon.createSandbox();
    const reader = new PeriodicExportingMetricReader({
      exporter: new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE),
    });
    const provider = new MeterProvider({ readers: [reader] });
    try {
      sandbox.stub(metrics, 'getMeter').returns(provider.getMeter('test'));
      const config = sandbox.createStubInstance(ConfigService);
      config.getBoolean.withArgs('logging.providers.otel.enabled').returns(true);
      const service = new TelemetryMetricsService(config);
      service.setGauge('connections', 1, { zone: 'east', Region: 'one' });
      service.setGauge('connections', 2, { Region: 'one', zone: 'east' });

      const { resourceMetrics } = await reader.collect();
      const gauge = resourceMetrics.scopeMetrics.flatMap(scope => scope.metrics)
        .find(metric => metric.descriptor.name === 'connections');
      assert.deepEqual(gauge?.dataPoints.map(point => point.value), [2]);
    } finally {
      sandbox.restore();
      await provider.shutdown();
    }
  });
});
