export interface TeamRole {
  key: string;
  name: string;
  assistantId?: string;
  subagentId?: string;
  bindingRevision?: number;
}

export interface TeamPreset {
  id: string;
  name: string;
  roles: TeamRole[];
  revision: number;
}

export interface TeamLimits {
  maxTasks: number;
  maxDependencies: number;
  maxAttempts: number;
  messaging: boolean;
  maxNotes: number;
}

export interface TeamFinding {
  key: string;
  text: string;
  mediaIds?: string[];
}

export interface TeamInput {
  taskKey: string;
  revision: number;
  findingKey: string;
}

export interface TeamAttempt {
  attempt: number;
  subagentId: string;
  childRunId: string;
  status: string;
  inputs: TeamInput[];
  revision: number;
  instructions: string;
  prerequisites: { key: string; revision: number }[];
  admittedAt?: number;
  completedAt?: number;
  decidedAt?: number;
  result?: string;
  decision?: string;
  reason?: string;
}

export interface TeamTaskSpec {
  key: string;
  role: string;
  instructions: string;
  acceptance: string;
  dependsOn: string[];
  allowMessages?: boolean;
}

export interface TeamTask extends TeamTaskSpec {
  state: 'waiting' | 'ready' | 'assigned' | 'review' | 'blocked' | 'accepted' | 'abandoned' | 'cancelled';
  revision: number;
  attempts: TeamAttempt[];
  waitingSince?: number;
  readyAt?: number;
  reason?: string;
  findings?: TeamFinding[];
}

export interface TeamNote {
  id: string;
  from: string;
  to: string;
  text: string;
  createdAt: string;
  deliveredAt?: string;
  senderRunId: string;
  recipientRunId: string;
}

export interface AgentTeam {
  rootRunId: string;
  objective: string;
  revision: number;
  sequence: number;
  status: 'active' | 'sealed' | 'complete' | 'partial' | 'failed' | 'cancelled';
  roles: TeamRole[];
  tasks: TeamTask[];
  notes: TeamNote[];
  limits: TeamLimits;
}

export interface TeamAssignment {
  expectedTaskRevision: number;
  expectedBindingRevision: number;
  inputs: TeamInput[];
}

export interface TeamDecision {
  expectedTaskRevision: number;
  attempt?: number;
  childRunId?: string;
  decision: 'accept' | 'revise' | 'block' | 'abandon';
  reason: string;
  findings?: TeamFinding[];
  instructions?: string;
}

export type TeamCommand =
  | { kind: 'plan'; objective: string; roles: TeamRole[]; tasks: TeamTaskSpec[]; limits: TeamLimits }
  | { kind: 'edit'; expectedRevision: number; roles?: TeamRole[]; tasks?: TeamTaskSpec[] }
  | { kind: 'decide'; key: string; decision: TeamDecision }
  | { kind: 'assign'; key: string; assignment: TeamAssignment }
  | { kind: 'send'; runId: string; to: string; text: string }
  | { kind: 'inbox'; runId: string };

export interface TeamOperation {
  userId: string;
  rootRunId: string;
  actor: 'owner' | 'lead' | 'worker';
  idempotencyKey: string;
  hash: string;
  command: TeamCommand;
}

export class TeamError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) {
    super(message);
  }
}

export function teamConflict(reason = 'The plan changed. Reload it before trying again.'): never {
  throw new TeamError('team_revision_conflict', reason);
}

export function teamInvalid(reason: string): never {
  throw new TeamError('invalid_team_request', reason, 400);
}

export function teamMissing(): never {
  throw new TeamError('team_not_found', 'Team or task not found.', 404);
}
