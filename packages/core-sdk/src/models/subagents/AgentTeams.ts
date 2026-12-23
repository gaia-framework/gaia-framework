export interface TeamRoleSpec {
  key: string;
  name: string;
  assistantId?: string;
}

export interface TeamRole extends TeamRoleSpec {
  subagentId?: string;
  bindingRevision?: number;
}

export interface TeamPresetSpec {
  name: string;
  roles: TeamRoleSpec[];
}

export interface TeamPreset extends TeamPresetSpec {
  id: string;
  revision: number;
}

export interface AgentTeamsCapabilities {
  enabled: boolean;
  messaging: boolean;
  limits?: TeamBoard['limits'];
  presets: TeamPreset[];
}

export interface TeamTaskSpec {
  key: string;
  role: string;
  instructions: string;
  acceptance: string;
  dependsOn: string[];
  allowMessages?: boolean;
}

export interface TeamFinding {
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
  attempt: number;
  subagentId: string;
  childRunId: string;
  status: string;
  revision?: number;
  instructions?: string;
  prerequisites?: { key: string; revision: number }[];
  decision?: string;
  reason?: string;
  result?: string;
  inputs: TeamInput[];
}

export interface TeamTask extends TeamTaskSpec {
  revision: number;
  state: 'waiting' | 'ready' | 'assigned' | 'review' | 'blocked' | 'accepted' | 'abandoned' | 'cancelled';
  reason?: string;
  attempts: TeamAttempt[];
  findings?: TeamFinding[];
}

export interface TeamPlan {
  objective: string;
  roles: TeamRole[];
  tasks: TeamTaskSpec[];
}

export interface TeamEdit {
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

export interface TeamBoard extends TeamSummary {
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
