import assert from 'node:assert/strict';
import { defaultPayloadConverter, type Client } from '@temporalio/client';
import { describe, it } from 'mocha';
import { TemporalAdmission } from './TemporalAdmission.js';

describe('Temporal admission recovery', () => {
  const receipt = { executionId: 'execution', attemptedAt: new Date(0).toISOString(), admissionNonce: 'receipt' };
  const initial = {
    originalExecutionRunId: 'first',
    firstExecutionRunId: 'first',
    workflowType: { name: 'gaiaWorkflowV1' },
    taskQueue: { name: 'workflow-queue' },
    input: { payloads: [defaultPayloadConverter.toPayload('execution')] },
    memo: { fields: { gaiaAdmissionNonce: defaultPayloadConverter.toPayload('receipt') } },
  };

  function fixture(start = initial) {
    const client = {
      options: { namespace: 'test' },
      workflow: { getHandle: () => ({ describe: async () => ({ runId: 'first' }) }) },
      workflowService: {
        getWorkflowExecutionHistory: async () => ({
          history: { events: [{ workflowExecutionStartedEventAttributes: start }] },
        }),
      },
    };
    return new TemporalAdmission(client as unknown as Client, 'workflow-queue');
  }

  it('accepts the original, receipted execution after the start retry window', async () => {
    assert.equal(await fixture().start(receipt), 'first');
  });

  it('requires the immutable admission memo and original run identity', async () => {
    assert.equal(await fixture().start({ ...receipt, admissionNonce: null }), null);
    assert.equal(await fixture().start({ ...receipt, admissionNonce: 'different' }), null);
    assert.equal(await fixture({ ...initial, originalExecutionRunId: 'different' }).start(receipt), null);
  });

  it('requires the configured task queue, workflow type and GAIA execution input', async () => {
    assert.equal(await fixture({ ...initial, taskQueue: { name: 'other' } }).start(receipt), null);
    assert.equal(await fixture({ ...initial, workflowType: { name: 'other' } }).start(receipt), null);
    assert.equal(await fixture().start({ ...receipt, executionId: 'different' }), null);
  });
});
