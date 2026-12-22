import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { context, logs, trace } from '@opentelemetry/api';
import { StackContextManager, InMemorySpanExporter, TracerProvider, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';
import type { RunEngine, StartRunInput } from '../../../domain/services/runs/RunEngine.js';
import type { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';
import { OpenTelemetryRunTraceContext, TracedRunEngine } from './TracedRunEngine.js';

describe('TracedRunEngine', () => {
  afterEach(() => sinon.restore());

  it('exports a linked child attempt without prompts or high-cardinality metric attributes', async () => {
    const exporter = new InMemorySpanExporter();
    const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
    sinon.stub(trace, 'getTracer').returns(provider.getTracer('test'));
    const observer = new OpenTelemetryRunTraceContext();
    const engine = {
      startRun: async () => observer.observeRun({ id: 'child-run', status: 'completed' }),
      cancelRun: sinon.stub(),
    };
    const manager = new StackContextManager().enable();
    sinon.stub(context, 'with').callsFake(manager.with.bind(manager));
    sinon.stub(context, 'active').callsFake(manager.active.bind(manager));
    const metrics = { incrementCounter: sinon.spy(), recordHistogram: sinon.spy() };
    const traceContext = { traceId: '1'.repeat(32), spanId: '2'.repeat(16), traceFlags: 1 };
    const input = { runId: 'child-run', subagentBudget: true, traceContext, instructions: 'private instructions' } as StartRunInput;

    try {
      await new TracedRunEngine(engine, metrics as unknown as MetricsService).startRun(input);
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

  it('distinguishes a terminal redelivery and retains the engine error when a meter fails', async () => {
    const provider = new TracerProvider();
    const manager = new StackContextManager().enable();
    sinon.stub(trace, 'getTracer').returns(provider.getTracer('test'));
    sinon.stub(context, 'with').callsFake(manager.with.bind(manager));
    sinon.stub(context, 'active').callsFake(manager.active.bind(manager));

    const observer = new OpenTelemetryRunTraceContext();
    const failure = new Error('engine error');
    const engine = { startRun: sinon.stub(), cancelRun: sinon.stub() };
    const metrics = { incrementCounter: sinon.stub().throws(new Error('metric error')) };
    const wrapped = new TracedRunEngine(engine, metrics as unknown as MetricsService);
    const input = { runId: 'redelivery' } as StartRunInput;

    engine.startRun.onFirstCall().callsFake(async () => observer.observeSkippedAttempt(input.runId, 'already_terminal'));
    engine.startRun.onSecondCall().rejects(failure);

    try {
      await wrapped.startRun(input);
      sinon.assert.calledOnceWithExactly(metrics.incrementCounter, 'run_attempts_total', 1,
        { role: 'ordinary', outcome: 'already_terminal' });
      await assert.rejects(wrapped.startRun(input), error => error === failure);
      sinon.assert.calledTwice(engine.startRun);
    } finally {
      await provider.shutdown();
    }
  });

  it('keeps worker results and measurements intact when log emission fails', async () => {
    const logger = sinon.stub(logs, 'getLogger').throws(new Error('log export failed'));
    const engine = { startRun: sinon.stub().resolves(), cancelRun: sinon.stub() };
    const metrics = { incrementCounter: sinon.spy(), recordHistogram: sinon.spy() };
    const wrapped = new TracedRunEngine(engine, metrics as unknown as MetricsService);

    await wrapped.startRun({ runId: 'success' } as StartRunInput);

    const error = new Error('worker failure');
    engine.startRun.rejects(error);
    await assert.rejects(wrapped.startRun({ runId: 'failure' } as StartRunInput), cause => cause === error);

    sinon.assert.calledTwice(logger);
    sinon.assert.calledTwice(engine.startRun);
    sinon.assert.calledTwice(metrics.recordHistogram.withArgs('run_attempt_duration_ms'));
    sinon.assert.calledTwice(metrics.recordHistogram.withArgs('run_release_attempt_ms'));
    sinon.assert.calledWith(metrics.recordHistogram, 'run_release_attempt_ms', sinon.match.number,
      sinon.match({ result: 'error', release: sinon.match.string }));
    sinon.assert.calledWithExactly(metrics.incrementCounter, 'run_attempts_total', 1, { role: 'ordinary', outcome: 'error' });
  });

  it('retains skipped and failed attempt outcomes without an active telemetry provider', async () => {
    const observer = new OpenTelemetryRunTraceContext();
    const statuses: string[] = [];
    const engine = { startRun: sinon.stub(), cancelRun: sinon.stub() };
    const wrapped = new TracedRunEngine(engine, { isEnabled: () => false } as MetricsService, {
      enabled: true,
      voice: sinon.stub(),
      retry: sinon.stub(),
      submit: (_, batch) => statuses.push(batch.operations[0].status),
    });
    const input = { runId: 'a' } as StartRunInput;
    engine.startRun.onFirstCall().callsFake(async () => {
      observer.observeSkippedAttempt('a', 'lease_lost');
      observer.observeRun({ id: 'a', status: 'completed' });
    });
    engine.startRun.onSecondCall().callsFake(async () => {
      observer.observeRun({ id: 'a', status: 'failed' });
      observer.observeSkippedAttempt('b', 'already_terminal');
    });

    await wrapped.startRun(input);
    await wrapped.startRun(input);
    assert.deepEqual(statuses, ['lease_lost', 'failed']);
  });

  it('preserves ordinary execution and cancellation without adding delegation telemetry', async () => {
    const engine = { startRun: sinon.stub().resolves(), cancelRun: sinon.stub().resolves({ status: 'cancelling' }) };
    const getTracer = sinon.spy(trace, 'getTracer');
    const wrapped = new TracedRunEngine(engine as unknown as RunEngine, { isEnabled: () => false } as MetricsService);
    const input = { runId: 'ordinary' } as StartRunInput;

    await wrapped.startRun(input);
    await wrapped.cancelRun('ordinary');

    sinon.assert.calledOnceWithExactly(engine.startRun, input);
    sinon.assert.calledOnceWithExactly(engine.cancelRun, 'ordinary');
    sinon.assert.notCalled(getTracer);
  });
});
