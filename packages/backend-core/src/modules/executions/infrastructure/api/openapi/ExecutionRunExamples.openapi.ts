import type { HttpOperationExamples } from '../../../../../shared/http/openapi/contractExamples.js';

const run = {
  id: 'execution-example',
  type: 'scheduled_task',
  status: 'succeeded',
  attempts: 1,
  triggerKind: 'scheduled_task',
  triggerId: 'task-example',
  queueProvider: 'bullmq',
  queueName: 'scheduled-tasks',
  queueJobId: 'job-example',
  createdAt: '2026-10-23T12:00:00.000Z',
  updatedAt: '2026-10-23T12:00:05.000Z',
  startedAt: '2026-10-23T12:00:01.000Z',
  finishedAt: '2026-10-23T12:00:05.000Z',
};
export const executionRunExamples: Record<string, HttpOperationExamples> = {
  executionsGetRun: { response: { run } },
  executionsListRunsByTrigger: { response: { runs: [run] } },
};
