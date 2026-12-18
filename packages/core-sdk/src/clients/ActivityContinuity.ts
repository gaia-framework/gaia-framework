export interface ActivityDestination {
  projectId?: string;
  assistantId?: string;
}
export type AssignmentAlerts = 'inbox' | 'important' | 'all';
export interface OngoingObjective {
  id: string;
  title: string;
  milestones: string[];
  insightGoalId?: string;
  completed: number;
  targetAt?: string;
  status: 'active' | 'paused' | 'completed';
  assignmentIds: string[];
  next?: string;
}
export interface ActivityPlan {
  id: string;
  title: string;
  steps: string[];
  explanation: string[];
  preserved: string[];
  removed: string[];
  permission: 'review' | 'prepare' | 'track';
  goalId?: string;
  sourceId?: string;
  revision?: number;
  changeLimit?: number;
}
export interface ActivityPlanning {
  suggestPlans: boolean;
  autoReplan: boolean;
  suggestRoutines: boolean;
  maxReplans: number;
}
export interface ActivityRoutine {
  id: string;
  title: string;
  steps: string[];
  uses: number;
  version?: number;
  enabled?: boolean;
  parameters?: { key: string; label: string; kind: string; value?: string }[];
  history?: {
    version: number;
    title: string;
    enabled?: boolean;
    parameters?: ActivityRoutine['parameters'];
  }[];
  executions?: {
    assignmentId: string;
    version: number;
    title: string;
    status: string;
    updatedAt: string;
  }[];
}
export interface ActivityContinuity {
  planning?: ActivityPlanning & { limit: number };
  reliability?: {
    verified: number;
    confirmed: number;
    uncertain: number;
    failed: number;
    corrected: number;
    reversed: number;
  };
  linkableGoals?: { id: string; title: string }[];
  recommendations?: { assignmentId: string; assignmentRevision: number; title: string; reason: string }[];
  revision: number;
  asOf: string;
  since?: string;
  partial: string[];
  total: number;
  items: {
    id: string;
    source: string;
    sourceId: string;
    title: string;
    detail: string;
    status: string;
    updatedAt: string;
    needsYou: boolean;
    reason: string;
    conversationId?: string;
  }[];
  alerts: AssignmentAlerts;
  contextualAdvice?: boolean;
  learning: boolean;
  goals: OngoingObjective[];
  routines: ActivityRoutine[];
  lessons: { id: string; title: string; detail: string; assignmentId: string; createdAt: string }[];
  suggestions: { title: string; detail: string; assignmentId: string }[];
  plan?: ActivityPlan;
  proposalId?: string;
}
export type ActivityAction =
  | ({ action: 'planning' } & ActivityPlanning)
  | {
      action: 'editRoutine';
      routineId: string;
      version: number;
      title: string;
      defaults: Record<string, string>;
      enabled: boolean;
    }
  | { action: 'restoreRoutine'; routineId: string; version: number; restoreVersion: number }
  | { action: 'seen'; asOf: string }
  | { action: 'settings'; alerts: AssignmentAlerts; learning: boolean }
  | { action: 'objective'; title: string; milestones: string[]; insightGoalId?: string; targetAt?: string }
  | { action: 'pause' | 'resume' | 'finish' | 'advance' | 'deleteGoal'; goalId: string }
  | { action: 'routine'; assignmentId: string; assignmentRevision: number; title: string }
  | { action: 'deleteRoutine'; routineId: string }
  | { action: 'dismissAdvice'; adviceId: string }
  | { action: 'forget'; lessonId: string }
  | { action: 'plan'; objective: string; milestones?: string[] }
  | { action: 'plan'; goalId: string }
  | { action: 'plan'; routineId: string; inputs?: Record<string, string> }
  | { action: 'plan'; assignmentId: string; assignmentRevision: number }
  | { action: 'discard'; planId: string }
  | { action: 'propose'; planId: string; steps: string[]; title: string };
export type ActivityContinuityChange = ActivityDestination & { revision: number } & ActivityAction;

export type AdviceRequest = ActivityDestination & { revision: number } & (
  | { assignmentId: string }
  | { routineId: string }
  | { steps: string[]; planId?: string }
);

export interface OutcomeAdvice {
  revision: number;
  advice?: {
    title: string;
    detail: string;
    examples: { assignmentId: string; title: string }[];
    id: string;
    check?: string;
  };
}
