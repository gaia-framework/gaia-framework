import assert from 'node:assert/strict';
import sinon from 'sinon';
import { metrics } from '@opentelemetry/api';
import { AggregationTemporality, InMemoryMetricExporter, MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { generatedDownload, mediaStage } from './MediaStages.js';

describe('Media stage metrics', () => {
  it('separates caller cancellation from timeouts and storage failures in the alert histogram', async () => {
    const sandbox = sinon.createSandbox();
    const reader = new PeriodicExportingMetricReader({
      exporter: new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE),
    });
    const provider = new MeterProvider({ readers: [reader] });
    try {
      sandbox.stub(metrics, 'getMeterProvider').returns(provider);
      const cancelled = new AbortController();
      const deadline = new AbortController();
      const storageFailure = new Error('private storage message');
      await assert.rejects(mediaStage('video', 'save', () => generatedDownload(async () => {
        cancelled.abort('private cancellation reason');
        throw storageFailure;
      }), cancelled.signal), error => error === storageFailure);
      await assert.rejects(mediaStage('video', 'save', async () => {
        deadline.abort(new DOMException('private timeout', 'TimeoutError'));
        throw storageFailure;
      }, deadline.signal), error => error === storageFailure);
      await assert.rejects(mediaStage('video', 'save', async () => { throw storageFailure; }),
        error => error === storageFailure);
      const { resourceMetrics } = await reader.collect();
      const histogram = resourceMetrics.scopeMetrics.flatMap(scope => scope.metrics)
        .find(metric => metric.descriptor.name === 'gaia.media.stage.duration');
      assert(histogram);
      assert.equal(histogram.descriptor.unit, 's');
      const counts = new Map(histogram.dataPoints.map(({ attributes, value }) => {
        assert(typeof value === 'object' && 'count' in value);
        assert.equal(attributes.medium, 'video');
        return [attributes.stage + '/' + attributes.status, value.count] as const;
      }));
      assert.deepEqual(counts, new Map([['download/cancelled', 1], ['save/cancelled', 1], ['save/failed', 2]]));
      assert.doesNotMatch(JSON.stringify(histogram), /private/);
    } finally {
      sandbox.restore();
      await provider.shutdown();
    }
  });
});
