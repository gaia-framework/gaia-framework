import type { RunExecutionStatusDto } from '../../../../../../application/dtos/runs/RunExecutionStatusDto.js';
import type { RunToolCallExecutionResult } from '../../../../../../domain/models/runs/RunApproval.js';

export const durableRunRequestExample = {
  conversationId: 'conversation-1',
  content: [{ type: 'text', text: 'Investigate the workspace and report the findings.' }],
  execution: {
    maxToolCallRounds: null,
    maxDurationMs: null,
    context: { mode: 'auto', unsupportedContent: 'preserve' },
  },
  workspaceIds: ['workspace-1'],
};

export const runExecutionStatusExample = {
  runId: 'run-1',
  settings: {
    version: 1,
    durable: true,
    maxToolCallRounds: null,
    maxDurationMs: 3600000,
    deadlineAt: '2026-10-23T13:00:00.000Z',
    context: { mode: 'auto', contextWindowTokens: 200000, triggerRatio: 0.75, targetRatio: 0.5 },
  },
  consumedToolRounds: 12,
  compactions: 1,
  contextCountingSkips: 0,
  recoveryRequired: true,
  budgetRequired: false,
  policyRevision: 0,
  uncertainToolCallIds: ['call-1'],
} satisfies RunExecutionStatusDto;

export const runToolResultExample = {
  providerCallId: 'call-1',
  executionStatus: 'succeeded',
  output: { exitCode: 0, stdout: 'Investigation complete.', stderr: '' },
} satisfies RunToolCallExecutionResult;

export const runRecoveryRequiredEventExample = {
  runId: 'run-1',
  code: 'run_recovery_required',
  error: 'This Run paused because its saved execution state needs review before it can safely continue. Recorded work has been retained. Verify any unresolved action outcomes before resuming.',
  retryable: false,
};

export const runResumeConflictExamples = {
  notWaiting: { value: { code: 'run_recovery_not_pending', message: 'This Run is not waiting for recovery.' } },
  missingContinuation: { value: { code: 'run_continuation_unavailable', message: 'A durable continuation is required to resume.' } },
  unresolvedActions: { value: { code: 'run_recovery_unresolved', message: 'Resolve uncertain actions and pending approvals before resuming.' } },
  deadlineElapsed: { value: { code: 'run_execution_deadline_exceeded', message: 'The original execution deadline has elapsed.' } },
  stateChanged: { value: { code: 'run_recovery_conflict', message: 'Run state changed; refresh before resuming.' } },
};

export const recoveryStreamExample =
  `retry: 3000\n\nid: 13\nevent: run.recovery_required\ndata: ${JSON.stringify(runRecoveryRequiredEventExample)}\n\n: keep-alive 1792756800000\n\n`;

export const runBudgetRequiredEventExample = {
  runId: 'run-1', code: 'tool_round_limit_exceeded',
  error: 'This task reached its configured tool round limit. Extend its budget before resuming.',
  retryable: false,
};
export const budgetPauseStreamExample =
  `retry: 3000\n\nid: 14\nevent: run.waiting_for_budget\ndata: ${JSON.stringify(runBudgetRequiredEventExample)}\n\n`;
