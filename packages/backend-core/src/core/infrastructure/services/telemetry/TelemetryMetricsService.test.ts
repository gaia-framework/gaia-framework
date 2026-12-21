import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { metrics } from '@opentelemetry/api';
import { AggregationTemporality, InMemoryMetricExporter, MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { TelemetryMetricsService } from './TelemetryMetricsService.js';
import { voiceConnectionObserver } from '../../../application/services/voice/session/VoiceConnectionDiagnostics.js';

describe('TelemetryMetricsService', () => {
  for (const enabled of [false, true]) {
    it(`respects the existing OpenTelemetry export setting for voice health (enabled=${enabled})`, async () => {
      const sandbox = sinon.createSandbox();
      const reader = new PeriodicExportingMetricReader({
        exporter: new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE),
      });
      const provider = new MeterProvider({ readers: [reader] });
      try {
        sandbox.stub(metrics, 'getMeter').returns(provider.getMeter('test'));
        const config = sandbox.createStubInstance(ConfigService);
        config.getBoolean.withArgs('logging.providers.otel.enabled').returns(enabled);
        const observe = voiceConnectionObserver(undefined, { sessionId: 'private-session', epoch: 1 },
          new TelemetryMetricsService(config));
        assert(observe);
        observe('voice.connection.ready', { elapsedMs: 365, recovered: false });
        observe('voice.provider.rtc.sample', { packetsReceived: 15, jitterMs: 7, available: true });
        observe('voice.provider.rtc.sample', { packetsReceived: 21, jitterMs: 4, available: true });
        observe('voice.provider.rtc.state', { status: 'disconnected' });
        const { resourceMetrics } = await reader.collect();
        const voice = resourceMetrics.scopeMetrics.flatMap(scope => scope.metrics)
          .filter(metric => metric.descriptor.name.startsWith('voice_'));
        if (!enabled) {
          assert.equal(voice.length, 0);
          return;
        }
        assert.equal(voice.find(metric => metric.descriptor.name === 'voice_rtc_packets_total')?.dataPoints[0].value, 21);
        assert.equal(voice.find(metric => metric.descriptor.name === 'voice_rtc_jitter_ms')?.descriptor.unit, 'ms');
        const events = voice.find(metric => metric.descriptor.name === 'voice_connection_events_total');
        assert(events?.dataPoints.some(point => point.attributes.status === 'disconnected'));
        assert.doesNotMatch(JSON.stringify(voice), /private-session|sessionHash|sessionId/);
      } finally {
        sandbox.restore();
        await provider.shutdown();
      }
    });
  }

  it('resolves slow Runs and subsecond HTTP requests without overflowing the final bucket', async () => {
    const sandbox = sinon.createSandbox();
    const reader = new PeriodicExportingMetricReader({
      exporter: new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE),
    });
    const provider = new MeterProvider({ readers: [reader] });

    try {
      sandbox.stub(metrics, 'getMeter').returns(provider.getMeter('test'));
      const config = sandbox.createStubInstance(ConfigService);
      config.getBoolean.returns(true);
      const service = new TelemetryMetricsService(config);

      service.recordRequestDuration(0.08, '/test', 'GET', 200);
      service.recordResponseSize('/test', 'GET', 1048576);
      service.recordHistogram('run_queue_wait_ms', 30000);
      service.recordHistogram('run_context_input_tokens', 128000);
      service.recordHistogram('run_execution_duration_ms', 300000);

      const { resourceMetrics } = await reader.collect();
      const histograms = resourceMetrics.scopeMetrics.flatMap(scope => scope.metrics);

      assert.equal(histograms.length, 5);
      for (const metric of histograms) {
        const value = metric.dataPoints[0].value;
        assert(typeof value === 'object' && 'buckets' in value);
        const index = value.buckets.counts.indexOf(1);
        assert(index > 0 && index < value.buckets.boundaries.length, metric.descriptor.name);
        if (metric.descriptor.name === 'run_queue_wait_ms') assert(value.buckets.boundaries.includes(10000));
      }
    } finally {
      sandbox.restore();
      await provider.shutdown();
    }
  });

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
