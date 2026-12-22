export interface ScheduleMailBriefing {
  provider: 'google' | 'microsoft';
  providerAccountId: string;
  timeZone: string;
  localTime: string;
  lookbackHours: 12 | 24;
  weekdaysOnly: boolean;
}

export interface MailBriefing extends ScheduleMailBriefing {
  id: string;
  status: 'scheduled' | 'available' | 'unavailable';
  checkedAt?: string;
  /** At most 100 unread Inbox messages. When partial is true this is a lower bound. */
  unread?: number;
  partial?: boolean;
}

export interface FollowMailRequest {
  provider: 'google' | 'microsoft';
  providerAccountId: string;
  messageId: string;
  version: string;
  expectedEmail: string;
  dueAt: string;
  timeZone: string;
}

export interface MailFollowUp extends Omit<FollowMailRequest, 'version'> {
  id: string;
  status: 'waiting' | 'due' | 'reply' | 'check' | 'unavailable' | 'expired';
  checkedAt?: string;
}

export const InsightCategories = [
  'commitment',
  'dependency',
  'meeting',
  'follow_up',
  'failure',
  'trend',
  'automation',
  'conflict',
  'device',
  'recommendation',
] as const;

export type InsightCategory = (typeof InsightCategories)[number];
export const InsightActions = [
  'draft',
  'investigate',
  'delegate_checklist',
  'allow_checklist_refresh',
  'review_checklist',
  'revoke_checklist_refresh',
  'allow_report_refresh',
  'review_report',
  'revoke_report_refresh',
  'create_reminder',
  'create_watcher',
  'create_workflow_draft',
] as const;
export type InsightAction = (typeof InsightActions)[number];
export type InsightClassification = 'verified' | 'supported' | 'suggestion';
export interface InsightReliability {
  priorities: string[];
  reserve: number;
  bypassCooldown: boolean;
  allowBusy: boolean;
  criticalQuiet: boolean;
  criticalCategories: InsightCategory[];
  criticalSources: string[];
  alertProjects: string[];
  autoReminders: boolean;
  leadMinutes: number;
  retryMinutes: number;
  retryLimit: number;
  planning: boolean;
  effortMinutes: number;
  travelMinutes: number;
  discoverDependencies: boolean;
  learnOutcomes: boolean;
  learnBehavior?: boolean;
  predictiveAlerts?: boolean;
}
export type InsightOutcome =
  | 'useful'
  | 'bad_timing'
  | 'prefer_push'
  | 'prefer_voice'
  | 'accurate'
  | 'incorrect'
  | 'already_done'
  | 'missed';
export type InsightReaction = { revision: number } & (
  | { action: 'received'; notificationId: string }
  | { action: 'acknowledge' | 'protect' | 'unprotect' | 'clear_outcome' | InsightOutcome }
);
export interface InsightPreferences {
  reliability?: InsightReliability;
  revision: number;
  enabled: boolean;
  paused: boolean;
  shadow?: boolean;
  respectAvailability?: boolean;
  focusUntil?: string | null;
  reflectOnFeedback?: boolean;
  level: 'minimal' | 'balanced' | 'proactive' | 'custom';
  categories: InsightCategory[];
  sources: string[];
  timeZone: string;
  quietStart: string;
  quietEnd: string;
  dailyLimit: number;
  /** Optional owner cap. Zero disables Insights model requests, including semantic investigation. */
  dailyModelLimit?: number;
  briefingTime: string | null;
  voice: boolean;
  personalize: boolean;
  model: boolean;
  investigate: boolean;
  semantic?: boolean;
  /** Ask for a missing day within an eligible conversation or call. Omitted by older servers. */
  clarifyDates?: boolean;
  toast: boolean;
  push: boolean;
}
export interface InsightSource {
  id: string;
  label: string;
  kind: string;
  description: string;
}
export interface InsightScope {
  projectId: string | null;
  assistantId: string | null;
}
export interface InsightEvidence {
  label: string;
  excerpt: string;
  observedAt: string;
  source: string;
  conversationId?: string;
  messageId?: string;
  url?: string;
}
export interface InsightCandidate extends InsightScope {
  key: string;
  historical?: boolean;
  kind: InsightCategory;
  title: string;
  summary: string;
  why: string;
  classification: InsightClassification;
  urgent: boolean;
  verifiedAt: string;
  expiresAt: string;
  confirmedDueAt?: string;
  investigation?: string;
  evidence: InsightEvidence[];
  actions: InsightAction[];
}
export type InsightState = 'active' | 'snoozed' | 'resolved' | 'dismissed' | 'expired' | 'withdrawn';
export interface Insight extends Omit<InsightCandidate, 'key'> {
  priority?: 'informational' | 'normal' | 'important' | 'urgent' | 'critical';
  planningNote?: string;
  delivery?: {
    stage: string;
    attempts: number;
    acknowledged: boolean;
    protected: boolean;
    canProtect: boolean;
    notificationId?: string;
    outcome?: InsightOutcome;
    events: { stage: string; at: string; detail: string }[];
  };
  revisions?: { revision: number; at: string; reason: string }[];
  activity?: { action: string; status: string; at: string; conversationId?: string; runId?: string }[];
  id: string;
  revision: number;
  state: InsightState;
  read: boolean;
  createdAt: string;
  snoozedUntil: string | null;
}
export const InsightFeedbackActions = [
  'read',
  'snooze',
  'dismiss',
  'resolve',
  'inaccurate',
  'wrong_timing',
  'fewer',
  'undo',
  'mute',
] as const;
export type InsightFeedback = {
  revision: number;
  action: (typeof InsightFeedbackActions)[number];
  until?: string;
};

export interface InsightStatus {
  reliabilityEnabled?: boolean;
  automaticRemindersEnabled?: boolean;
  continuityEnabled?: boolean;
  available: boolean;
  shadow: boolean;
  running: boolean;
  oldestDueSeconds: number | null;
  modelEnabled: boolean;
  /** Absent on servers that do not implement per-owner model limits. */
  modelRequestCeiling?: number;
  notificationCeiling?: number;
  serverShadow?: boolean;
  timedReminders?: boolean;
  actionsEnabled: boolean;
  notificationsEnabled?: boolean;
  voiceEnabled?: boolean;
  reviewEnabled?: boolean;
  serverTime: string;
}
export type InsightFilter = {
  projectId?: string;
  assistantId?: string;
  limit?: number;
  after?: string;
  history?: boolean;
};
export interface InsightPage {
  items: Insight[];
  nextCursor: string | null;
}
export type ReminderTiming = 'deadline' | 'before_15m' | 'before_1h' | 'morning' | 'custom' | 'in_1h';
export interface InsightPreview {
  id: string;
  title: string;
  description: string;
  expiresAt: string;
  requiresApproval: boolean;
}
export interface InsightResult {
  status: string;
  summary: string;
  conversationId?: string;
  runId?: string;
}
export type InsightHistoryQuery = Pick<InsightFilter, 'projectId' | 'assistantId'> & { revision: number };
export interface InsightHistoryPreview {
  previewId: string;
  expiresAt: string;
  items: { id: string; title: string; summary: string; source: string; observedAt: string }[];
}
export interface InsightDiagnostics {
  lastSweepAt: string | null;
  pending: number;
  staleLease: boolean;
  modelRequests: number;
  interruptions: number;
  sources: { source: string; status: string; checkedAt: string; retryAt: string | null }[];
}
export type InsightDestination = Pick<InsightFilter, 'projectId' | 'assistantId'>;
export interface InsightLearning {
  rememberFeedback: boolean;
  smartCatchUp: boolean;
  backgroundInvestigations: boolean;
  reviewBehavior: boolean;
}
export interface InsightMilestone {
  minutes?: number | null;
  label: string;
  done: boolean;
}
export type InsightGoalState = 'active' | 'paused' | 'completed';
export interface InsightGoal {
  targetAt?: string;
  id: string;
  title: string;
  state: InsightGoalState;
  steps: (InsightMilestone & { detail: string })[];
  matches: string[];
}
export type InsightRelationship = 'verified' | 'confirmed' | 'suggested' | 'excluded' | 'available';
export type InsightRelation =
  'relatesTo' | 'dependsOn' | 'blocks' | 'supports' | 'verifies' | 'supersedes' | 'fulfills';
export interface InsightSituation {
  outlook?: {
    status: 'on_track' | 'at_risk' | 'behind' | 'uncertain';
    summary: string;
    targetAt?: string;
    startBy?: string;
    milestones: { label: string; minutes: number; startAt?: string; finishAt?: string }[];
    facts: string[];
    risks: string[];
    next: string;
    evidenceIds: string[];
  };
  id: string;
  title: string;
  summary: string;
  updatedAt: string;
  linkReview?: {
    verified: number;
    confirmed: number;
    suggested: number;
    needsReview: number;
    excluded: number;
  };
  links: {
    itemId: string;
    title: string;
    reason: string;
    relationship: InsightRelationship;
    relation?: InsightRelation;
    itemRevision?: number;
    needsReview?: boolean;
  }[];
  history: { at: string; detail: string }[];
  plan?: string;
  investigation?: string;
}
/** Local working hours in the account's Insights zone. Monday = 1, Sunday = 7. */
export interface InsightWorkShift {
  day: number;
  start: string;
  end: string;
}

export interface InsightContinuity extends InsightLearning {
  contextualPlanning?: boolean;
  /** The account zone. Its presence permits editing the zone and working hours together. */
  timeZone?: string;
  workSchedule?: InsightWorkShift[];
  spokenBriefings?: boolean;
  briefingLength?: 'brief' | 'detailed';
  evaluation?: {
    days: number;
    helpful: number;
    inaccurate: number;
    mistimed: number;
    missed: number;
    dismissed: number;
    previousHelpful: number;
    previousRated: number;
    rated: number;
    summary: string;
    advice: string;
  };
  situations?: InsightSituation[];
  investigationLimit?: number;
  suggestions?: {
    id: string;
    text: string;
    question?: boolean;
    evidence?: string;
    undo?: boolean;
    effect?: 'channels' | 'briefing';
  }[];
  revision: number;
  goals: InsightGoal[];
  signals: { id: string; kind: string; reason: string; expiresAt: string }[];
  groups: { title: string; summary: string; itemIds: string[]; urgent: boolean }[];
  reflections: string[];
}
export type InsightContinuityChange =
  | { action: 'accept_suggestion' | 'dismiss_suggestion'; id: string }
  | ({
      action: 'settings';
      /** Named IANA time zone, UTC or GMT. Applies across destinations. */
      timeZone?: string;
      workSchedule?: InsightWorkShift[];
      investigationLimit?: number;
      spokenBriefings?: boolean;
      briefingLength?: 'brief' | 'detailed';
    } & Partial<InsightLearning>)
  | {
      action: 'situation_link';
      id: string;
      itemId: string;
      decision: 'confirm' | 'exclude' | 'restore';
      relation?: InsightRelation;
      itemRevision?: number;
    }
  | {
      action: 'save_goal';
      targetAt?: string | null;
      id?: string;
      title: string;
      state: InsightGoalState;
      steps: InsightMilestone[];
    }
  | { action: 'delete_goal'; id: string }
  | { action: 'reset'; id?: string };
export interface InsightCatchUp {
  items: Insight[];
  remaining: number;
  lastVisitAt: string | null;
  asOf: string;
  checkpoint: string | null;
}
export type InsightSimulation = Partial<
  Pick<InsightPreferences, 'level' | 'quietStart' | 'quietEnd' | 'dailyLimit' | 'toast' | 'push' | 'voice'>
>;
export interface InsightQuietDecision {
  eligible: number;
  reasons: { code: string; label: string; count: number }[];
}
export interface InsightQuiet extends InsightQuietDecision {
  asOf: string;
  preview: InsightQuietDecision | null;
}

export type PlanScenario =
  | { type: 'target'; targetAt: string }
  | { type: 'delay_start'; startAt: string }
  | { type: 'busy'; startAt: string; endAt: string }
  | { type: 'dependency'; availableAt: string }
  | { type: 'effort'; step: number; minutes: number }
  | { type: 'prioritize'; beforeGoalId: string };

export interface NextAction {
  revision: number;
  asOf: string;
  availableMinutes: number;
  limitations: string[];
  status: 'recommended' | 'no_fit' | 'uncertain';
  recommendation?: {
    goalId?: string;
    itemId?: string;
    title: string;
    step?: string;
    estimatedMinutes: number;
    estimateSource: 'owner' | 'history' | 'default';
    reason: string;
  };
}

export interface ForecastComparison {
  revision: number;
  asOf: string;
  limitations: string[];
  assumption: string;
  current?: InsightSituation['outlook'];
  proposed?: InsightSituation['outlook'];
  affected: { goalId: string; title: string; before: string; after: string }[];
}
