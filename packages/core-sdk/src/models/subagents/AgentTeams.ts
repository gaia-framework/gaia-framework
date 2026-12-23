export type TeamStrategy = 'lead' | 'hybrid' | 'automatic' | 'supervised';

export interface TeamArtifact {
  key: string;
  version: number;
  title: string;
  text: string;
  mediaIds: string[];
  taskKey: string;
  childRunId: string;
  createdAt: string;
}

/** The bounded, flat subset of JSON Schema accepted by team verification. */
interface TeamResultSchema {
  type: 'object';
  properties: Record<string, { type: 'string' | 'number' | 'integer' | 'boolean' }>;
  required: string[];
}

export interface TeamRequirements {
  /** Maximum physical model requests across continuations of one attempt. */
  maxRequests?: number;
  resultSchema?: TeamResultSchema;
  expectedResult?: string;
  requiredFindings?: string[];
  requiredArtifacts?: string[];
  independentReview?: boolean;
  resources?: string[];
  readResources?: string[];
  maxAttempts?: number;
}

export type TeamNoteKind = 'info' | 'question' | 'answer' | 'blocker' | 'handoff' | 'review' | 'broadcast' | 'assistance';

export interface TeamRoleSpec {
  key: string;
  name: string;
  assistantId?: string;
  fallbackModels?: string[];
}

export interface TeamRole extends TeamRoleSpec {
  subagentId?: string;
  bindingRevision?: number;
}

export interface TeamPresetSpec {
  strategy?: TeamStrategy;
  tasks?: TeamTaskSpec[];
  strictRoles?: boolean;
  objective?: string;
  projectId?: string;
  shareKnowledge?: boolean;
  name: string;
  roles: TeamRoleSpec[];
}

export interface TeamPreset extends TeamPresetSpec {
  id: string;
  revision: number;
}

export interface AgentTeamsCapabilities {
  coordinationVersion?: number;
  enabled: boolean;
  messaging: boolean;
  limits?: TeamBoard['limits'];
  presets: TeamPreset[];
}

export interface TeamTaskSpec extends TeamRequirements {
  key: string;
  role: string;
  instructions: string;
  acceptance: string;
  dependsOn: string[];
  allowMessages?: boolean;
}

export interface TeamFinding {
  artifactKeys?: string[];
  artifactVersions?: { key: string; version: number }[];
  key: string;
  text: string;
  mediaIds?: string[];
}

/** A finding from the accepted revision of an upstream task. */
export interface TeamInput {
  taskKey: string;
  revision: number;
  findingKey: string;
}

export interface TeamAttempt {
  model?: string;
  fallbackReason?: string;
  role?: string;
  acceptance?: string;
  requirements?: TeamRequirements;
  resultRef?: string;
  resultTruncated?: boolean;
  attempt: number;
  subagentId: string;
  childRunId: string;
  status: string;
  /** Unix times in milliseconds, when recorded by the server. */
  admittedAt?: number;
  completedAt?: number;
  decidedAt?: number;
  revision?: number;
  instructions?: string;
  prerequisites?: { key: string; revision: number }[];
  decision?: string;
  reason?: string;
  result?: string;
  inputs: TeamInput[];
}

export interface TeamTask extends TeamTaskSpec {
  pendingFallback?: string;
  waitingSince?: number;
  readyAt?: number;
  revision: number;
  state: 'waiting' | 'ready' | 'assigned' | 'review' | 'blocked' | 'accepted' | 'abandoned' | 'cancelled';
  reason?: string;
  attempts: TeamAttempt[];
  findings?: TeamFinding[];
}

export interface TeamPlan {
  strategy?: TeamStrategy;
  objective: string;
  roles: TeamRole[];
  tasks: TeamTaskSpec[];
}

export interface TeamEdit {
  strategy?: TeamStrategy;
  expectedRevision: number;
  roles?: TeamRole[];
  tasks?: TeamTaskSpec[];
}

export interface TeamAssignment {
  expectedTaskRevision: number;
  expectedBindingRevision: number;
  inputs: TeamInput[];
}

export interface TeamAssignmentReceipt {
  key: string;
  revision: number;
  attempt: number;
  subagentId: string;
  childRunId: string;
}

export type TeamDecision = {
  expectedTaskRevision: number;
  decision: 'accept' | 'revise' | 'block' | 'abandon';
  reason: string;
  findings?: TeamFinding[];
  instructions?: string;
} & ({ attempt: number; childRunId: string } | { attempt?: never; childRunId?: never });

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
  senderRunId?: string;
  recipientRunId?: string;
}

export interface TeamSummary {
  objective: string;
  revision: number;
  status: 'active' | 'sealed' | 'partial' | 'complete' | 'failed' | 'cancelled';
}

export interface TeamKnowledge {
  rootRunId: string;
  taskKey: string;
  key: string;
  text: string;
  artifacts: Pick<TeamArtifact, 'key' | 'title' | 'version' | 'text'>[];
}

export interface TeamBoard extends TeamSummary {
  coordinationVersion?: number;
  knowledge?: TeamKnowledge[];
  strategy?: TeamStrategy;
  artifacts?: TeamArtifact[];
  strictRoles?: boolean;
  rootRunId: string;
  roles: TeamRole[];
  tasks: TeamTask[];
  /** High-water mark of board events, separate from Run event sequence. */
  sequence: number;
  notes: TeamNote[];
  limits?: {
    maxTasks: number;
    maxDependencies: number;
    maxAttempts: number;
    messaging: boolean;
    maxNotes: number;
    leadRequestReserve?: number;
  };
}

export interface TeamEvent {
  sequence: number;
  revision: number;
  kind: string;
  actor: string;
  taskKey?: string;
  childRunId?: string;
  attempt?: number;
  createdAt: string;
  reason?: string;
}

export interface TeamEventsPage {
  items: TeamEvent[];
  nextCursor?: number;
}
