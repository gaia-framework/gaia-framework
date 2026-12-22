import type { HttpOperationExamples } from '../../../../../shared/http/openapi/contractExamples.js';

const run = {
  id: 'execution-example',
  type: 'webhook.process',
  status: 'succeeded',
  attempts: 1,
  triggerKind: 'webhook_delivery',
  triggerId: 'delivery-example',
  createdAt: '2026-10-23T12:00:00.000Z',
  updatedAt: '2026-10-23T12:00:05.000Z',
  startedAt: '2026-10-23T12:00:01.000Z',
  finishedAt: '2026-10-23T12:00:05.000Z',
};
export const executionRunExamples: Record<string, HttpOperationExamples> = {
  executionsGetRun: {
    response: { run },
    responses: { 403: { error: 'Forbidden' }, 404: { error: 'Execution run not found' } },
  },
  executionsListRunsByTrigger: {
    response: { runs: [run] },
    responses: { 400: { error: 'Missing triggerKind or triggerId' }, 403: { error: 'Forbidden' } },
  },
};
