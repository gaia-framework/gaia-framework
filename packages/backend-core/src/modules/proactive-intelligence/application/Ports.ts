import type { ImportGrant, OperationsStore } from './Operations.js';
import type { Continuity, ContinuityUpdate, Signal, Goal } from '../domain/continuity/Continuity.js';
import type { Checks } from '../domain/continuity/Tracking.js';
import type { ChangeReason, ReviewStore } from './Review.js';
import type { ToolExecutionContext } from '../../../core/domain/models/tools/ToolExecutionContext.js';
import type { ZonePeriod } from '../domain/CommitmentDate.js';
import type { Candidate, Preferences, Scope, Source, State } from '../domain/Insight.js';

export interface SourceDiagnostic {
  source: string;
  status: 'ok' | 'unavailable' | 'blocked' | 'rate_limited' | 'incomplete' | 'timeout';
  checkedAt: number;
  retryAt?: number;
}
export interface Account {
  continuity?: Continuity;
  signals?: Signal[];
  userId: string;
  settings: Preferences;
  since: number;
  revision: number;
  due: number;
  imports?: ImportGrant[];
  zoneHistory?: ZonePeriod[];
  grantedAt?: Record<string, number>;
}
export interface Item extends Scope {
  alert?: import('../domain/reliability/Policy.js').Alert;
  id: string;
  userId: string;
  fingerprint: string;
  reviewedDigest?: string | null;
  digest: string;
  revision: number;
  state: State;
  seen: boolean;
  createdAt: number;
  updatedAt: number;
  snooze: number | null;
  expires: number;
  response: string | null;
  notified: number | null;
}
export interface Preview {
  remindAt?: string | null;
  id: string;
  userId: string;
  itemId: string;
  revision: number;
  epoch: number;
  action: string;
  expires: number;
  used: boolean;
}

/** Reserve every effect for one operation together, or leave the budget unchanged. */
export type ReservationKeys = string | readonly [string, ...string[]];

export type ChannelChanges = Partial<Pick<Preferences, 'toast' | 'push'>>;

export interface Repository {
  alerts: import('./reliability/Alerts.js').AlertStore;
  review: ReviewStore;
  changed?(userId: string, reason: ChangeReason): Promise<void>;
  operations?: OperationsStore;
  account(userId: string): Promise<Account>;
  save(
    account: Account,
    prefs: Preferences,
    now: number,
    channels?: ChannelChanges,
    continuity?: ContinuityUpdate,
  ): Promise<boolean>;
  request(userId: string, now: number): Promise<void>;
  due(now: number): Promise<string[]>;
  claim(userId: string, token: string, now: number): Promise<boolean>;
  mailLease(account: Account, token: string, now: number): Promise<Pick<Account, 'settings' | 'continuity'> | undefined>;
  release(userId: string, token: string, next: number, started: number, failed: boolean): Promise<void>;
  heartbeat(now: number): Promise<void>;
  health(userId: string): Promise<{ heartbeat: number | null; due: number | null; failed?: boolean }>;
  item(userId: string, id: string): Promise<Item | undefined>;
  items(userId: string, scope: Scope): Promise<Item[]>;
  clearedDigests?(userId: string, digests: string[]): Promise<Set<string>>;
  sync(
    account: Account,
    scope: Scope,
    rows: Item[],
    now: number,
    token: string,
    inputs?: Map<string, Candidate>,
  ): Promise<boolean>;
  feedback(
    row: Item,
    previousRevision: number,
    context?: import('./FeedbackReflection.js').FeedbackContext,
  ): Promise<boolean>;
  clear(userId: string, now?: number): Promise<number>;
  investigated?(account: Account, row: Item, candidate: Candidate, now: number): Promise<void>;
  preview(input: Preview): Promise<void>;
  intent(userId: string, id: string): Promise<Preview | undefined>;
  consume(input: Preview, now: number): Promise<boolean>;
  acceptBriefing?(input: Preview, batch: { row: Item; urgent: boolean }[], now: number): Promise<boolean>;
  reserve(
    userId: string,
    epoch: number,
    key: ReservationKeys,
    bucket: string,
    limit: number,
    now: number,
    gap: number,
    routineLimit?: number,
  ): Promise<boolean>;
  delivery(
    account: Account,
    item: Item,
    briefing: boolean,
    date: string,
    id: string,
    limit: number,
    now: number,
    plan?: import('./reliability/Alerts.js').Dispatch,
  ): Promise<string | undefined>;
  notify(item: Item, now: number, receipt?: import('./reliability/Alerts.js').Receipt): Promise<boolean>;
  cleanup(now: number): Promise<void>;
}
export interface Initiative {
  automationAvailable(userId: string, conversationId: string): Promise<boolean>;
  prepared(a: Account, c: Candidate, intent: Preview): Promise<unknown>;
  dispatch(
    a: Account,
    c: Candidate,
    intent: Preview,
    input: unknown,
    ctx: ToolExecutionContext,
  ): Promise<unknown>;
  actions(a: Account, c: Candidate): Promise<string[]>;
  describe(a: Account, c: Candidate, action: string, id: string): Promise<string>;
  execute(
    a: Account,
    c: Candidate,
    intent: Preview,
  ): Promise<{ status: string; summary: string; runId?: string; conversationId?: string }>;
  activity(
    a: Account,
    item: Item,
  ): Promise<Array<{ action: string; status: string; at: string; runId?: string; conversationId?: string }>>;
  applyStanding(a: Account, c: Candidate, item: Item, now: number): Promise<void>;
}
export interface Sources {
  followedMail?: import('./mail/MailFollowUps.js').FollowProvider;
  scheduleReminder?(a: Account, c: Candidate, id: string, dueAt: string): Promise<void>;
  checkSteps?(account: Account, scope: Scope, goals: Goal[]): Promise<Checks>;
  reviewSources?(account: Account, scope: Scope, ids: string[]): Promise<string[]>;
  busy?(owner: Account, now: number, exceptSession?: string): Promise<boolean>;
  history?(a: Account, scope: Scope, now: number): Promise<Candidate[]>;
  initiative?: Initiative;
  catalog(userId: string, discover?: boolean): Promise<Source[]>;
  destinations(account: Account): Promise<Scope[]>;
  valid(userId: string, scope: Scope): Promise<boolean>;
  collect(
    account: Account,
    scope: Scope,
    now: number,
    report?: (event: SourceDiagnostic) => void,
    estimates?: Map<string, { minutes: number; samples: number }>,
    onIncomplete?: () => void,
  ): Promise<Candidate[]>;
  appointments?(account: Account, now: number): Promise<{
    items: { source: string; key: string; title: string; startsAt: string }[];
    incomplete: boolean;
  }>;
  calendarWindow?(
    a: Account,
    now: number,
    until: number,
  ): Promise<import('../domain/reliability/WorkCalendar.js').Availability>;
  voiceAllowed(userId: string, conversationId: string, sessionId: string): Promise<boolean>;
  hasPushEndpoint?(userId: string): Promise<boolean>;
  channels(userId: string): Promise<{ toast: boolean; push: boolean }>;
  notify(
    userId: string,
    id: string,
    itemId: string | null,
    canPush: () => Promise<boolean>,
    report?: (status: import('./reliability/Alerts.js').PushStage) => void,
  ): Promise<void>;
  investigate(account: Account, scope: Scope, candidate: Candidate): Promise<string>;
  rank(userId: string, candidates: Candidate[], model: string): Promise<number[]>;
}
