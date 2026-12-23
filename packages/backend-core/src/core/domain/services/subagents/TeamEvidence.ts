import {
  type AgentTeam, type TeamFinding, type TeamTask, type TeamRequirements,
  teamConflict, teamInvalid, TeamError,
} from '../../models/subagents/AgentTeam.js';

export function requirementsFor(task: TeamTask): TeamRequirements {
  const { requiredFindings, requiredArtifacts, resources, maxAttempts, independentReview } = task;
  return structuredClone({ readResources: task.readResources, maxRequests: task.maxRequests, resultSchema: task.resultSchema, expectedResult: task.expectedResult, requiredFindings, requiredArtifacts, resources, maxAttempts, independentReview });
}

export function exhausted(board: AgentTeam, task: TeamTask) {
  return task.attempts.length >= Math.min(task.maxAttempts ?? board.limits.maxAttempts, board.limits.maxAttempts);
}

export function checkRequirements(board: AgentTeam, task: TeamTask) {
  if (task.resultSchema) {
    const { properties, required } = task.resultSchema;
    const keys = Object.keys(properties);
    if (task.expectedResult || !keys.length || keys.length > 12 || keys.some(key => ['constructor', 'prototype', '__proto__'].includes(key)) ||
        required.some(key => !Object.hasOwn(properties, key)) || new Set(required).size !== required.length)
      teamInvalid('Define 1–12 distinct result fields and choose those that are required, or use an exact answer.');
  }
  if (task.maxAttempts && task.maxAttempts > board.limits.maxAttempts)
    teamInvalid('Task attempt limit exceeds the deployment limit.');
  for (const list of [task.requiredFindings, task.requiredArtifacts, [...task.resources ?? [], ...task.readResources ?? []]]) {
    if (list && list.length !== new Set(list).size) teamInvalid('Duplicate requirement or resource.');
  }
  if (task.independentReview && !task.dependsOn.length) teamInvalid('An independent review needs a prerequisite.');
  if (task.independentReview && board.tasks.some(item => task.dependsOn.includes(item.key) && item.role === task.role))
    teamInvalid('Use a different role for independent review.');
}

export function assertAvailable(board: AgentTeam, task: TeamTask, worker?: string) {
  for (const other of board.tasks) {
    if (task.independentReview && task.dependsOn.includes(other.key) && worker &&
        other.attempts.some(attempt => attempt.subagentId === worker))
      teamConflict('Use an independent worker for this review.');
    if (other.state !== 'assigned') continue;
    const shared = task.resources?.find(key => other.resources?.includes(key) || other.readResources?.includes(key))
      ?? task.readResources?.find(key => other.resources?.includes(key));
    if (shared) throw new TeamError('team_resource_busy', shared + ' is reserved by ' + other.key + '. Wait for settlement.');
  }
}

export function pinEvidence(board: AgentTeam, task: TeamTask, findings?: TeamFinding[]) {
  for (const key of task.requiredFindings ?? []) {
    if (!findings?.some(item => item.key === key && item.text.trim()))
      throw new TeamError('team_evidence_missing', 'Missing required finding: ' + key);
  }
  const attempt = task.attempts.at(-1) ?? teamConflict();
  const pinned = findings?.map(finding => {
    const { artifactVersions: _versions, ...item } = finding;
    if (!item.artifactKeys?.length) return item;
    const artifactVersions = item.artifactKeys.map(key => {
      const source = board.artifacts?.slice().reverse().find(row => row.key === key && row.childRunId === attempt.childRunId);
      if (!source) throw new TeamError('team_evidence_missing', 'Missing artifact from this attempt: ' + key);
      return { key, version: source.version };
    });
    return { ...item, artifactVersions };
  });
  for (const key of task.requiredArtifacts ?? []) {
    if (!pinned?.some(item => item.artifactKeys?.includes(key)))
      throw new TeamError('team_evidence_missing', 'Missing required artifact: ' + key);
  }
  return pinned;
}

/** Only bounded, flat JSON Schema objects. No evaluation of user programs or remote schema references. */
export function matchesContract(task: TeamRequirements, text: string): boolean {
  if (!task.resultSchema) return text.trim() === task.expectedResult;
  if (text.length > 64000) return false;
  const { required, properties } = task.resultSchema;
  try {
    const data: unknown = JSON.parse(text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
    if (!required.every(key => Object.hasOwn(data, key))) return false;
    return Object.entries(properties).every(([key, { type }]) => {
      if (!Object.hasOwn(data, key)) return true;
      const value: unknown = (data as Record<string, unknown>)[key];
      if (type === 'integer') return Number.isSafeInteger(value);
      if (type === 'number') return Number.isFinite(value);
      return typeof value === type;
    });
  } catch {
    return false;
  }
}
