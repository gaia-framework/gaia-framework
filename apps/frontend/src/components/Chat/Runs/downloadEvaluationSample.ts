import type { RunInspection } from '@gaia-framework/browser-sdk';

const toolNames = new Set([
  'generate_image', 'edit_image', 'layerize_image', 'generate_video', 'generate_music', 'get_video_models',
  'subagent_wait', 'subagent_inspect', 'subagent_spawn', 'subagent_message', 'subagent_list',
]);
const statuses = new Set([
  'started', 'requires_approval', 'approved', 'denied', 'executing', 'rejected', 'cancelled', 'completed',
  'failed', 'expired', 'pending', 'queued', 'running',
]);

function status(value: string) {
  return statuses.has(value) ? value : 'unknown';
}

// Construct an allowlisted document. New inspector fields must never become exportable implicitly.
export function evaluationSample(run: RunInspection) {
  const aliases = new Map<string, string>();
  const tools: Array<{ tool: string; status: string }> = [];
  const approvals: string[] = [];
  const children: string[] = [];

  for (const item of run.timeline) {
    if (item.kind === 'tool') {
      if (!toolNames.has(item.name) && !aliases.has(item.name)) aliases.set(item.name, 'custom_' + (aliases.size + 1));

      tools.push({ tool: aliases.get(item.name) ?? item.name, status: status(item.status) });
    }
    if (item.kind === 'approval') approvals.push(status(item.status));
    if (item.kind === 'subagent') children.push(status(item.status));
  }

  const { usage } = run;
  const complete = usage.reservations > 0 && usage.missingTokenReports === 0;
  const duration = run.completedAt ? Date.parse(run.completedAt) - Date.parse(run.createdAt) : undefined;

  return {
    version: 1,
    status: status(run.status),
    partial: run.gaps.length !== 0,
    durationMs: duration !== undefined && duration >= 0 ? duration : undefined,
    inputTokens: complete ? usage.inputTokens : undefined,
    outputTokens: complete ? usage.outputTokens : undefined,
    reportedCostMicroUnits: usage.unpriced === 0 && usage.estimatedCostMicroUnits === undefined
      ? usage.reportedCostMicroUnits : undefined,
    compactions: run.context.compactions,
    tools,
    approvals,
    children,
  };
}

export function downloadEvaluationSample(run: RunInspection) {
  const blob = new Blob([JSON.stringify(evaluationSample(run), null, 2)], { type: 'application/json' });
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
