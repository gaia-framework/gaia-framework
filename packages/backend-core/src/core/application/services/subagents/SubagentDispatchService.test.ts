import 'reflect-metadata';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import type { SubagentRepository } from '../../../domain/ports/repositories/subagents/SubagentRepository.js';
import type { RunRepository } from '../../../domain/ports/repositories/runs/RunRepository.js';
import type { RunExecutionSnapshotRepository } from '../../../domain/ports/repositories/runs/RunExecutionSnapshotRepository.js';
import type { LoggerService } from '../../../domain/ports/services/LoggerService.js';
import type { SubagentAppService } from './SubagentAppService.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import { strict as assert } from 'node:assert';
import type { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';
import { SubagentDispatchService } from './SubagentDispatchService.js';
import { SubagentStateError } from '../../../domain/models/subagents/Subagent.js';
import { SubagentPolicyResolver } from '../../policies/subagents/SubagentPolicyResolver.js';
import { defaultSubagentScheduling } from '../../../domain/models/subagents/SubagentScheduling.js';
import type { StartRunInput } from '../../../domain/services/runs/RunEngine.js';

describe('Subagent preparation failure settlement', () => {
  it('dispatches and resumes even when telemetry throws and preserves the original resume error', async () => {
    const lease = { subagent: { parentRunId: 'parent' }, admission: { createdAt: new Date() } };
    const workers = {
      claimNextDispatch: sinon.stub().resolves(undefined).onFirstCall().resolves(lease),
      renewDispatch: sinon.stub().resolves(true),
      prepareReadyForDispatch: sinon.stub().resolves(true),
      markRunning: sinon.stub().resolves(),
      listReadyWaits: sinon.stub().resolves(['early', 'ready'].map(parentRunId => ({ userId: 'owner', parentRunId }))),
    };
    const runs = { getById: sinon.stub().callsFake(async id => ({
      id, userId: 'owner', status: 'running', statusDetail: id === 'ready' ? 'waiting_for_subagents' : undefined,
    })) };
    const snapshots = { getByRunId: sinon.stub().resolves({ input: { runId: 'parent' } }) };
    const admission = {
      prepare: sinon.stub().resolves({ runId: 'child' }), dispatch: sinon.stub().resolves(),
      cancel: sinon.stub(), reject: sinon.stub(),
    };
    const metrics = { incrementCounter: sinon.stub().throws(), recordHistogram: sinon.stub().throws() };
    const policy = sinon.createStubInstance(SubagentPolicyResolver);
    policy.resolveScheduling.returns(defaultSubagentScheduling);
    const dispatcher = new SubagentDispatchService(workers as unknown as SubagentRepository,
      runs as unknown as RunRepository, snapshots as unknown as RunExecutionSnapshotRepository,
      admission, null!, null!, null!, policy, undefined, undefined, metrics as unknown as MetricsService);
    await dispatcher.dispatchAvailable();
    sinon.assert.calledOnce(metrics.recordHistogram);
    sinon.assert.neverCalledWith(metrics.recordHistogram, 'gaia.subagents.parent_wakeup');
    sinon.assert.calledOnce(workers.markRunning);
    sinon.assert.calledTwice(admission.dispatch);
    const original = new Error('queue unavailable');
    admission.dispatch.rejects(original);
    await assert.rejects(dispatcher.dispatchAvailable(), error => error === original);
    sinon.assert.calledWith(metrics.incrementCounter, 'gaia.subagents.resume_failures');
  });

  for (const kind of ['permanent', 'transient', 'parent_cancelled'])
    it(`settles ${kind} preparation according to canonical authority and retry policy`, async () => {
      const lease = {
        subagent: { id: 'worker', userId: 'owner', parentRunId: 'parent' },
        admission: { runId: 'child' }, token: 'lease', expiresAt: new Date(Date.now() + 60_000),
      };
      const workers = {
        reconcileTerminalAdmissions: sinon.stub().resolves(), listAdmissionsForClosedParents: sinon.stub().resolves([]),
        listReadyWaits: sinon.stub().resolves([]),
        claimNextDispatch: sinon.stub().onFirstCall().resolves(lease).onSecondCall().resolves(undefined),
        settleRun: sinon.stub().resolves(), releaseDispatch: sinon.stub().resolves(),
      };
      const error = kind === 'permanent' ? new AppError(422, 'Selected model is unavailable', { code: 'run_model_unavailable' })
        : kind === 'parent_cancelled' ? new SubagentStateError('parent_closed') : new Error('Database disconnected');
      const admission = { prepare: sinon.stub().rejects(error), dispatch: sinon.stub(), cancel: sinon.stub(), reject: sinon.stub().resolves() };
      const config = sinon.createStubInstance(ConfigService);
      config.getOptionalString.returns('bullmq');
      const policy = sinon.createStubInstance(SubagentPolicyResolver);
      policy.resolveScheduling.returns(defaultSubagentScheduling);
      const dispatcher = new SubagentDispatchService(
        workers as unknown as SubagentRepository,
        { getById: sinon.stub().callsFake(async id => id === 'child'
          ? { id, status: 'cancelled' } : { id, status: 'running' }) } as unknown as RunRepository,
        {} as RunExecutionSnapshotRepository, admission, { warn: sinon.stub() } as unknown as LoggerService,
        config, {} as SubagentAppService, policy,
      );
      await dispatcher.dispatchPending();
      sinon.assert.notCalled(admission.dispatch);
      if (kind === 'parent_cancelled') {
        sinon.assert.calledOnceWithExactly(admission.cancel, 'child', 'owner');
        sinon.assert.calledOnce(workers.settleRun);
        sinon.assert.notCalled(admission.reject);
        sinon.assert.notCalled(workers.releaseDispatch);
      } else if (kind === 'permanent') {
        sinon.assert.calledOnceWithExactly(admission.reject, 'child', error);
        sinon.assert.calledOnce(workers.settleRun);
        sinon.assert.notCalled(workers.releaseDispatch);
      } else {
        sinon.assert.notCalled(admission.reject);
        sinon.assert.notCalled(workers.settleRun);
        sinon.assert.calledOnce(workers.releaseDispatch);
      }
      sinon.restore();
    });
});

describe('Standalone delegated Run recovery eligibility', () => {
  const states = ['waiting_for_subagents', 'waiting_for_approval', 'waiting_for_voice_context',
    'waiting_for_recovery', 'waiting_for_budget', 'waiting_for_workspace', 'queued_subagent', undefined] as const;
  const policies = ['legacy', 'unlimited', 'future', 'expired', 'non_durable_expired', 'invalid', 'cancelled'] as const;

  for (const state of states)
    for (const policy of policies)
      it(`${state ?? 'running'} with ${policy} execution respects admission and parked recovery`, async () => {
        const input: StartRunInput = {
          runId: 'run',
          userId: 'owner',
          conversationId: 'conversation',
          triggerMessageId: 'input',
          model: 'fixture',
          instructions: '',
          trimmedMessageHistory: [],
          subagentCoordination: true
        };

        if (policy !== 'legacy') input.execution = {
          durable: policy !== 'non_durable_expired',
          maxToolCallRounds: null,
          ...(policy === 'future' ? { deadlineAt: new Date(Date.now() + 60_000).toISOString() }
            : policy === 'expired' || policy === 'non_durable_expired' ? { deadlineAt: new Date(Date.now() - 60_000).toISOString() }
              : policy === 'invalid' ? { deadlineAt: 'invalid' } : {})
        };

        const run = {
          id: 'run',
          status: 'running',
          statusDetail: state,
          ...(policy === 'cancelled' ? { cancelRequestedAt: new Date() } : {})
        };
        const workers = {
          reconcileTerminalAdmissions: sinon.stub().resolves(),
          listAdmissionsForClosedParents: sinon.stub().resolves([]),
          listReadyWaits: sinon.stub().resolves([]),
          claimNextDispatch: sinon.stub().resolves(undefined)
        };
        const snapshots = { listRecoverableRuns: sinon.stub().resolves([{ run, input }]) };
        const admission = {
          prepare: sinon.stub(),
          dispatch: sinon.stub().resolves(),
          cancel: sinon.stub(),
          reject: sinon.stub()
        };
        const config = sinon.createStubInstance(ConfigService);

        config.getOptionalString.returns('in_memory');
        const scheduling = sinon.createStubInstance(SubagentPolicyResolver);

        scheduling.resolveScheduling.returns(defaultSubagentScheduling);
        const dispatcher = new SubagentDispatchService(workers as unknown as SubagentRepository,
          { getById: sinon.stub().resolves(run) } as unknown as RunRepository,
          snapshots as unknown as RunExecutionSnapshotRepository, admission,
          { warn: sinon.stub() } as unknown as LoggerService, config, {} as SubagentAppService, scheduling);

        await dispatcher.dispatchPending();

        const parked = state !== undefined && state !== 'waiting_for_workspace' && state !== 'queued_subagent';
        const shouldDispatch = state !== 'queued_subagent' && (state !== 'waiting_for_budget' || policy === 'cancelled')
          && (!parked || policy === 'expired' || policy === 'cancelled');

        if (shouldDispatch) sinon.assert.calledOnceWithExactly(admission.dispatch, input);
        else sinon.assert.notCalled(admission.dispatch);

        sinon.assert.calledOnceWithExactly(snapshots.listRecoverableRuns, sinon.match.date, 100, undefined, 'delegated');
        sinon.restore();
      });
});
