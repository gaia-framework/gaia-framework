export const categories = [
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

export type Category = (typeof categories)[number];
export type Classification = 'verified' | 'supported' | 'suggestion';
export interface Preferences {
  reliability?: import('./reliability/Policy.js').Policy;
  revision: number;
  enabled: boolean;
  paused: boolean;
  shadow?: boolean;
  respectAvailability?: boolean;
  focusUntil?: string | null;
  reflectOnFeedback?: boolean;
  level: 'minimal' | 'balanced' | 'proactive' | 'custom';
  categories: Category[];
  sources: string[];
  timeZone: string;
  quietStart: string;
  quietEnd: string;
  dailyLimit: number;
  dailyModelLimit?: number;
  briefingTime: string | null;
  voice: boolean;
  personalize: boolean;
  model: boolean;
  investigate: boolean;
  semantic?: boolean;
  clarifyDates?: boolean;
  toast: boolean;
  push: boolean;
}
export function modelBudget(settings: Preferences, ceiling: number) {
  return Math.min(settings.dailyModelLimit ?? ceiling, ceiling);
}

export const defaults = (): Preferences => ({
  revision: 0,
  enabled: false,
  paused: false,
  shadow: false,
  respectAvailability: false,
  focusUntil: null,
  reflectOnFeedback: false,
  level: 'balanced',
  categories: [...categories],
  sources: [],
  timeZone: 'UTC',
  quietStart: '22:00',
  quietEnd: '08:00',
  dailyLimit: 3,
  dailyModelLimit: 10,
  briefingTime: null,
  voice: false,
  personalize: false,
  model: false,
  investigate: false,
  semantic: false,
  clarifyDates: false,
  toast: false,
  push: false,
});
export interface Source {
  id: string;
  label: string;
  kind: string;
  description: string;
}
export interface Scope {
  projectId: string | null;
  assistantId: string | null;
}
export interface Evidence {
  label: string;
  excerpt: string;
  observedAt: string;
  source: string;
  conversationId?: string;
  messageId?: string;
  url?: string;
}
export interface Candidate extends Scope {
  planStart?: number;
  originatingCommitment?: string;
  proposedDeadline?: { date: string; receivedAt: number };
  planningNote?: string;
  effortHistory?: { minutes: number; samples: number };
  meetingEnd?: string;
  reservedTask?: { status: 'active' | 'completed'; at: number };
  investigation?: string;
  covered?: true | 'unknown';
  historical?: boolean;
  key: string;
  kind: Category;
  title: string;
  summary: string;
  why: string;
  classification: Classification;
  urgent: boolean;
  verifiedAt: string;
  expiresAt: string;
  confirmedDueAt?: string;
  evidence: Evidence[];
  actions: string[];
}
export type State = 'active' | 'snoozed' | 'resolved' | 'dismissed' | 'expired' | 'withdrawn';
export interface Insight extends Omit<Candidate, 'key'> {
  id: string;
  revision: number;
  state: State;
  read: boolean;
  createdAt: string;
  snoozedUntil: string | null;
}
export const feedbackActions = [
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
export type Feedback = { revision: number; action: (typeof feedbackActions)[number]; until?: string };
export interface InsightSettings {
  visibleCategories?: readonly Category[];
  interruptionCategories?: readonly Category[];
  memoryEnabled?: boolean;
  deliveryEnabled?: boolean;
  notificationsEnabled?: boolean;
  voiceEnabled?: boolean;
  personalizationEnabled?: boolean;
  enabled: boolean;
  shadow: boolean;
  model: string;
  actionsEnabled: boolean;
  automaticRemindersEnabled?: boolean;
  dailyModelLimit: number;
  dailyNotificationLimit: number;
  reconcileIntervalMs: number;
}
export const iso = (time: number) => new Date(time).toISOString();
export const day = 86400000;
export const personal: Scope = { projectId: null, assistantId: null };
export const sameDestination = (a: Scope, b: Scope) =>
  a.projectId === b.projectId && a.assistantId === b.assistantId;
