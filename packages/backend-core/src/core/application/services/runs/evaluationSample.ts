import type { RunInspection } from '../../dtos/runs/RunInspectionDto.js';

import type { AgentTeam } from '../../../domain/models/subagents/AgentTeam.js';

function requiresEvidence(task: AgentTeam['tasks'][number]) {
  return !!(task.expectedResult || task.resultSchema || task.requiredFindings?.length || task.requiredArtifacts?.length);
}

// Team exports only contain aggregate, bounded counts. Never copy worker or task data.
function teamEvidence(run: RunInspection, board: AgentTeam) {
  const attempts = board.tasks.flatMap(task => task.attempts);
  const nodes = new Set(run.tree?.nodes.map(node => node.runId));
  const partial = !run.tree || run.tree.partial || run.gaps.length > 0
    || attempts.some(attempt => !nodes.has(attempt.childRunId))
    || board.status === 'active' || board.status === 'sealed';
  const usage = run.tree?.usage;
  const complete = !partial && usage && usage.reservations > 0;
  const tokens = complete && usage.missingTokenReports === 0;
  return {
    status: board.status,
    tasks: board.tasks.length,
    accepted: board.tasks.filter(task => task.state === 'accepted').length,
    abandoned: board.tasks.filter(task => task.state === 'abandoned').length,
    attempts: attempts.length,
    retries: attempts.filter(attempt => attempt.attempt > 1).length,
    dependencies: board.tasks.reduce((count, task) => count + task.dependsOn.length, 0),
    messages: board.notes.length,
    delivered: board.notes.filter(note => !!note.deliveredAt).length,
    acknowledged: board.notes.filter(note => !!note.acknowledgedAt).length,
    artifactVersions: board.artifacts?.length ?? 0,
    evidenceTasks: board.tasks.filter(requiresEvidence).length,
    evidenceAccepted: board.tasks.filter(task => task.state === 'accepted' && requiresEvidence(task)).length,
    reviewsAccepted: board.tasks.filter(task => task.independentReview && task.state === 'accepted').length,
    revisionRequests: attempts.filter(attempt => attempt.decision === 'revise').length,
    tree: {
      partial,
      inputTokens: tokens ? usage.inputTokens : undefined,
      outputTokens: tokens ? usage.outputTokens : undefined,
      reportedCostMicroUnits: complete && usage.unpriced === 0 && usage.estimatedCostMicroUnits === undefined
        ? usage.reportedCostMicroUnits : undefined,
    },
  };
}

const toolNames = new Set([
  'generate_image', 'edit_image', 'layerize_image', 'generate_video', 'generate_music', 'get_video_models',
  'team_plan', 'team_edit', 'team_read', 'team_assign', 'team_decide', 'team_send', 'team_inbox', 'team_ack',
  'team_artifact_publish', 'team_artifact_update', 'team_artifact_list', 'team_artifact_read', 'team_artifact_compare',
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
export function evaluationSample(run: RunInspection, board?: AgentTeam) {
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
    ...(board && { team: teamEvidence(run, board) }),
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
