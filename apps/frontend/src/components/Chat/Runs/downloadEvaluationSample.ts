import type { RunEvaluationSample } from '@gaia-framework/browser-sdk';

const toolNames = new Set([
  'generate_image', 'edit_image', 'layerize_image', 'generate_video', 'generate_music', 'get_video_models',
  'team_plan', 'team_edit', 'team_read', 'team_assign', 'team_decide', 'team_send', 'team_inbox',
  'subagent_wait', 'subagent_inspect', 'subagent_spawn', 'subagent_message', 'subagent_list',
]);
const statuses = new Set([
  'started', 'requires_approval', 'approved', 'denied', 'executing', 'rejected', 'cancelled', 'completed',
  'failed', 'expired', 'pending', 'queued', 'running',
]);

function status(value: string) {
  return statuses.has(value) ? value : 'unknown';
}

function count(value?: number) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function usage(sample: RunEvaluationSample | NonNullable<RunEvaluationSample['team']>['tree']) {
  return {
    partial: sample.partial !== false,
    inputTokens: count(sample.inputTokens),
    outputTokens: count(sample.outputTokens),
    reportedCostMicroUnits: count(sample.reportedCostMicroUnits),
  };
}

// Export reviewed fields only, even if a newer server includes additional evidence.
export function evaluationSample(sample: RunEvaluationSample) {
  if (sample.version !== 1) throw new Error('Unsupported evaluation sample');
  const { team } = sample;
  return {
    version: 1,
    status: status(sample.status),
    ...usage(sample),
    durationMs: count(sample.durationMs),
    compactions: count(sample.compactions),
    tools: sample.tools.map(item => ({
      tool: toolNames.has(item.tool) || /^custom_[1-9]\d{0,8}$/.test(item.tool) ? item.tool : 'unknown',
      status: status(item.status),
    })),
    approvals: sample.approvals.map(status),
    children: sample.children.map(status),
    team: team && {
      status: ['active', 'sealed', 'complete', 'partial', 'failed', 'cancelled'].includes(team.status)
        ? team.status : 'unknown',
      tasks: count(team.tasks),
      accepted: count(team.accepted),
      abandoned: count(team.abandoned),
      attempts: count(team.attempts),
      retries: count(team.retries),
      dependencies: count(team.dependencies),
      messages: count(team.messages),
      delivered: count(team.delivered),
      tree: usage(team.tree),
    },
  };
}

export function downloadEvaluationSample(sample: RunEvaluationSample) {
  const blob = new Blob([JSON.stringify(evaluationSample(sample), null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'gaia-evaluation-sample.json';
    anchor.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
