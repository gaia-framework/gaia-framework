export interface ActivityDestination {
  projectId?: string;
  assistantId?: string;
}
export type AssignmentAlerts = 'inbox' | 'important' | 'all';
export interface OngoingObjective {
  id: string;
  title: string;
  milestones: string[];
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
export interface ActivityContinuity {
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
  learning: boolean;
  goals: OngoingObjective[];
  routines: { id: string; title: string; steps: string[]; uses: number }[];
  lessons: { id: string; title: string; detail: string; assignmentId: string; createdAt: string }[];
  suggestions: { title: string; detail: string; assignmentId: string }[];
  plan?: ActivityPlan;
  proposalId?: string;
}
export type ActivityAction =
  | { action: 'seen'; asOf: string }
  | { action: 'settings'; alerts: AssignmentAlerts; learning: boolean }
  | { action: 'objective'; title: string; milestones: string[]; targetAt?: string }
  | { action: 'pause' | 'resume' | 'finish' | 'advance' | 'deleteGoal'; goalId: string }
  | { action: 'routine'; assignmentId: string; assignmentRevision: number; title: string }
  | { action: 'deleteRoutine'; routineId: string }
  | { action: 'forget'; lessonId: string }
  | { action: 'plan'; objective: string; milestones?: string[] }
  | { action: 'plan'; goalId: string }
  | { action: 'plan'; routineId: string }
  | { action: 'plan'; assignmentId: string; assignmentRevision: number }
  | { action: 'discard'; planId: string }
  | { action: 'propose'; planId: string; steps: string[]; title: string };
export type ActivityContinuityChange = ActivityDestination & { revision: number } & ActivityAction;
