import type { AgentActivity, AgentIntegration } from '@gaia-framework/code-preview-client';

export function active(agent: AgentActivity) {
  return agent.status === 'running' || agent.status === 'queued';
}

export function agentCounts(agents: AgentActivity[]) {
  const counts = { active: 0, completed: 0, failed: 0, stopped: 0 };

  for (const { status } of agents) {
    if (status === 'running' || status === 'queued') counts.active++;
    else counts[status]++;
  }

  return Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([label, count]) => count + ' ' + label)
    .join(' · ');
}

export const editLabels: Record<AgentIntegration, string> = {
  pending: 'Awaiting review',
  conflict: 'Conflict',
  applied: 'Applied',
  discarded: 'Discarded',
};

// Worker completion and the outcome of applying its edits are independent.
export function editOutcome({ changes, integration }: Pick<AgentActivity, 'changes' | 'integration'>) {
  const states = new Set(changes?.map(file => file.state ?? integration));

  if (states.has('conflict')) return editLabels.conflict;
  if (states.has('pending')) return editLabels.pending;
  if (states.has('applied') && states.has('discarded')) return 'Partially applied';

  const state = states.size === 1 ? states.values().next().value : integration;
  return state && editLabels[state];
}

// Keep lists of revisions and tool details in the full conversation.
export function agentPreview({ task, summary }: Pick<AgentActivity, 'task' | 'summary'>) {
  const text = summary?.trim() || task.trim();
  const firstLine = text.split(/\r?\n/, 1)[0].replace(/^(?:#{1,6}|[-*])\s+/, '');
  return firstLine || text;
}
