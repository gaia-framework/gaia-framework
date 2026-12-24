export type TeamStrategy = 'lead' | 'hybrid' | 'automatic' | 'supervised';

interface ArtifactContent {
  key: string;
  title: string;
  text: string;
  mediaIds: string[];
}

export interface TeamArtifact extends ArtifactContent {
  version: number;
  taskKey: string;
  childRunId: string;
  createdAt: string;
}

export interface TeamRequirements {
  maxRequests?: number;
  resultSchema?: {
    type: 'object';
    properties: Record<string, { type: 'string' | 'number' | 'integer' | 'boolean' }>;
    required: string[];
  };
  expectedResult?: string;
  requiredFindings?: string[];
  requiredArtifacts?: string[];
  independentReview?: boolean;
  resources?: string[];
  readResources?: string[];
  maxAttempts?: number;
}

export type TeamNoteKind = 'info' | 'question' | 'answer' | 'blocker' | 'handoff' | 'review' | 'broadcast' | 'assistance';

export interface TeamRole {
  key: string;
  name: string;
  assistantId?: string;
  fallbackModels?: string[];
  subagentId?: string;
  bindingRevision?: number;
}

export interface TeamPreset {
  strategy?: TeamStrategy;
  tasks?: TeamTaskSpec[];
  strictRoles?: boolean;
  objective?: string;
  projectId?: string;
  shareKnowledge?: boolean;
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
  leadRequestReserve?: number;
}

export interface TeamFinding {
  artifactKeys?: string[];
  artifactVersions?: { key: string; version: number }[];
  key: string;
  text: string;
  mediaIds?: string[];
}

export interface TeamInput {
  taskKey: string;
  revision: number;
  findingKey: string;
}

export interface TeamAttempt extends Partial<Pick<TeamTaskSpec, 'role' | 'acceptance'>> {
  model?: string;
  fallbackReason?: string;
  requirements?: TeamRequirements;
  resultRef?: string;
  resultTruncated?: boolean;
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

export interface TeamTaskSpec extends TeamRequirements {
  key: string;
  role: string;
  instructions: string;
  acceptance: string;
  dependsOn: string[];
  allowMessages?: boolean;
}

export interface TeamTask extends TeamTaskSpec {
  pendingFallback?: string;
  state: 'waiting' | 'ready' | 'assigned' | 'review' | 'blocked' | 'accepted' | 'abandoned' | 'cancelled';
  revision: number;
  attempts: TeamAttempt[];
  waitingSince?: number;
  readyAt?: number;
  reason?: string;
  findings?: TeamFinding[];
}

export interface TeamNote {
  kind?: TeamNoteKind;
  replyTo?: string;
  acknowledgedAt?: string;
  id: string;
  from: string;
  to: string;
  text: string;
  createdAt: string;
  deliveredAt?: string;
  senderRunId: string;
  recipientRunId: string;
}

export interface TeamKnowledge {
  rootRunId: string;
  taskKey: string;
  key: string;
  text: string;
  artifacts: Pick<TeamArtifact, 'key' | 'title' | 'version' | 'text'>[];
}

export interface AgentTeam {
  coordinationVersion?: number;
  knowledge?: TeamKnowledge[];
  strategy?: TeamStrategy;
  artifacts?: TeamArtifact[];
  strictRoles?: boolean;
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
  | { kind: 'plan'; strictRoles?: boolean; strategy?: TeamStrategy; objective: string; roles: TeamRole[]; tasks: TeamTaskSpec[]; limits: TeamLimits }
  | { kind: 'edit'; strategy?: TeamStrategy; expectedRevision: number; roles?: TeamRole[]; tasks?: TeamTaskSpec[] }
  | { kind: 'decide'; key: string; decision: TeamDecision }
  | { kind: 'assign'; key: string; assignment: TeamAssignment }
  | { kind: 'send'; noteKind?: TeamNoteKind; replyTo?: string; runId: string; to: string; text: string }
  | { kind: 'ack'; runId: string; noteId: string }
  | (ArtifactContent & { kind: 'publish'; runId: string; expectedVersion: number })
  | { kind: 'inbox'; runId: string; includeUnacknowledged?: boolean };

export interface TeamOperation {
  /** Resolved by the service from the authenticated Run, never from a tool. */
  knowledgeScope?: { presetId: string; projectId: string; revision: number };
  assignmentPolicy?: { model?: string; reason?: string; claimCount: number };
  userId: string;
  rootRunId: string;
  actor: 'owner' | 'lead' | 'worker' | 'scheduler';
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
