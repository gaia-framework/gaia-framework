import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, NodeTracerProvider, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-node';
import type { RunEngine, StartRunInput } from '../../../domain/services/runs/RunEngine.js';
import type { RunRepository } from '../../../domain/ports/repositories/runs/RunRepository.js';
import type { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';
import { TracedRunEngine } from './TracedRunEngine.js';

describe('TracedRunEngine', () => {
  afterEach(() => sinon.restore());

  it('exports a linked child attempt without prompts or high-cardinality metric attributes', async () => {
    const exporter = new InMemorySpanExporter();
    const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
    sinon.stub(trace, 'getTracer').returns(provider.getTracer('test'));
    const engine = { startRun: sinon.stub().resolves(), cancelRun: sinon.stub() } as unknown as RunEngine;
    const runs = { getById: async () => ({ status: 'completed' }) } as unknown as RunRepository;
    const metrics = { incrementCounter: sinon.spy(), recordHistogram: sinon.spy() };
    const traceContext = { traceId: '1'.repeat(32), spanId: '2'.repeat(16), traceFlags: 1 };
    const input = { runId: 'child-run', subagentBudget: true, traceContext, instructions: 'private instructions' } as StartRunInput;

    try {
      await new TracedRunEngine(engine, runs, metrics as unknown as MetricsService).startRun(input);
      await provider.forceFlush();

      const [span] = exporter.getFinishedSpans();
      assert.equal(span.name, 'gaia.run.execute');
      assert.equal(span.links[0].context.traceId, traceContext.traceId);
      assert.equal(span.attributes['gaia.run.outcome'], 'completed');
      assert(!JSON.stringify(span.attributes).includes('private'));
      assert.deepEqual(metrics.incrementCounter.firstCall.args[2], { role: 'child', outcome: 'completed' });
      assert.deepEqual(metrics.recordHistogram.firstCall.args[2], { role: 'child', outcome: 'completed' });
    } finally {
      await provider.shutdown();
    }
  });

  it('preserves ordinary execution and cancellation without adding delegation telemetry', async () => {
    const engine = { startRun: sinon.stub().resolves(), cancelRun: sinon.stub().resolves({ status: 'cancelling' }) };
    const getTracer = sinon.spy(trace, 'getTracer');
    const wrapped = new TracedRunEngine(engine as unknown as RunEngine, {} as RunRepository, {} as MetricsService);
    const input = { runId: 'ordinary' } as StartRunInput;

    await wrapped.startRun(input);
    await wrapped.cancelRun('ordinary');

    sinon.assert.calledOnceWithExactly(engine.startRun, input);
    sinon.assert.calledOnceWithExactly(engine.cancelRun, 'ordinary');
    sinon.assert.notCalled(getTracer);
  });
});
