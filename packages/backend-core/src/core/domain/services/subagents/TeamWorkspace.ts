import {
  type AgentTeam, type TeamCommand, type TeamArtifact, type TeamFinding, TeamError, teamConflict, teamInvalid,
} from '../../models/subagents/AgentTeam.js';

export function publishArtifact(board: AgentTeam, command: Extract<TeamCommand, { kind: 'publish' }>, now: Date) {
  const task = board.tasks.find(item => item.state === 'assigned' && item.attempts.at(-1)?.childRunId === command.runId);
  if (!task) teamConflict('The assignment has ended.');
  const files = board.artifacts ??= [];
  const latest = files.slice().reverse().find(item => item.key === command.key);
  if (latest && latest.taskKey !== task.key) teamConflict('This artifact belongs to another task.');
  if ((latest?.version ?? 0) !== command.expectedVersion) teamConflict('Read the latest artifact before updating.');
  if (files.length >= Math.min(128, board.limits.maxTasks * 8)) teamInvalid('Workspace version limit reached.');
  const artifact: TeamArtifact = {
    key: command.key, title: command.title, text: command.text, mediaIds: [...new Set(command.mediaIds)],
    version: command.expectedVersion + 1, taskKey: task.key, childRunId: command.runId, createdAt: now.toISOString(),
  };
  files.push(artifact);
  return artifact;
}

export function selectedArtifacts(board: AgentTeam, findings: TeamFinding[]) {
  return findings.flatMap(item => item.artifactVersions ?? []).map(ref => {
    const item = board.artifacts?.find(row => row.key === ref.key && row.version === ref.version);
    if (!item) throw new TeamError('team_evidence_missing', 'The selected artifact version is missing.');
    return item;
  });
}

export function visibleArtifacts(board: AgentTeam, runId: string) {
  const task = board.tasks.find(row => row.state === 'assigned' && row.attempts.at(-1)?.childRunId === runId);
  if (!task) teamConflict('This assignment is no longer active.');
  const inputs = task.attempts.at(-1)!.inputs;
  const selected = inputs.flatMap(source => board.tasks.find(row =>
    row.key === source.taskKey && row.revision === source.revision
  )?.findings?.filter(item => item.key === source.findingKey) ?? []);
  return [...(board.artifacts ?? []).filter(row => row.childRunId === runId), ...selectedArtifacts(board, selected)];
}
