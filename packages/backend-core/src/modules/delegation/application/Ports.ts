import type { Assignment, Scope, Step } from '../domain/Assignment.js';
export interface OwnerSettings {
  ownerDailyLimit?: number | null;
  contextAllowed?: boolean;
}
export interface Delivery {
  id: string;
  userId: string;
  revision: number;
}
export interface Outbox {
  due(now: number): Promise<Delivery[]>;
  claim(row: Delivery, token: string, now: number): Promise<boolean>;
  retry(row: Delivery, token: string, now: number): Promise<void>;
  delivered(row: Delivery, token: string): Promise<void>;
}
export interface Metrics {
  pendingNotifications: number;
  oldestPendingSeconds: number;
  retries: number;
  duplicateChangesBlocked: number;
  completed: number;
  failed: number;
  uncertain: number;
}
export interface Store {
  planning?(
    owner: string,
    scope: Scope,
  ): Promise<import('./continuity/Repository.js').RecordState['planning']>;
  readonly outbox?: Outbox;
  metrics?(owner: string, now: number): Promise<Metrics>;
  policy(
    owner: string,
  ): Promise<OwnerSettings & { revision: number; frozen: boolean; day?: string; used?: number }>;
  setPolicy(owner: string, revision: number, frozen: boolean, settings?: OwnerSettings): Promise<boolean>;
  create(owner: string, a: Assignment): Promise<void>;
  load(owner: string, id: string): Promise<Assignment | undefined>;
  replace(owner: string, prior: Assignment, next: Assignment): Promise<boolean>;
  list(owner: string, limit?: number): Promise<Assignment[]>;
  scan?(owner: string, batchSize: number, incomplete?: () => void): AsyncIterable<Assignment[]>;
  admit(
    owner: string,
    a: Assignment,
    policyRevision: number,
    day: string,
    limit: number,
  ): Promise<'ok' | 'stale' | 'limited' | 'duplicate' | 'conflict' | 'exhausted'>;
  save(owner: string, a: Assignment, lease?: string): Promise<boolean>;
  due(now: number): Promise<{ userId: string; id: string; revision: number }[]>;
  renew?(owner: string, id: string, revision: number, lease: string, now: number): Promise<boolean>;
  lock(owner: string, id: string, revision: number, lease: string, now: number): Promise<boolean>;
  share(owner: string, id: string, digest: string, expires: number): Promise<void>;
  consume(owner: string, digest: string, now: number): Promise<string | undefined>;
}
export interface Appointment {
  source: string;
  key: string;
  title: string;
  startsAt: string;
}
export interface Evidence {
  delivery?(owner: string, a: Assignment, step: Step): Promise<string | undefined>;
  appointments?(owner: string): Promise<{ items: Appointment[]; incomplete: boolean }>;
  repositories?(owner: string, a: Assignment, repositories: string[]): Promise<string[]>;
  visible?(owner: string, a: Assignment): Promise<boolean>;
  valid(owner: string, scope: Scope): Promise<boolean>;
  goalDigest?(owner: string, scope: Scope): Promise<string | undefined>;
  goal(owner: string, scope: Scope): Promise<string[] | undefined>;
  observe(
    owner: string,
    a: Assignment,
    steps: string[],
  ): Promise<Map<string, { done: boolean; detail: string; patch?: string }>>;
  inherit?(owner: string, a: Assignment, id: string): Promise<void>;
  linkedDraft?(owner: string, scope: Scope, label: string, step: Step): Promise<string>;
  releaseBlocker?(owner: string, a: Assignment, s: Step): Promise<string | undefined>;
  releasePreview?(owner: string, scope: Scope, label: string): Promise<{ detail: string; patch?: string }>;
  preview?(owner: string, scope: Scope, kind: Step['kind'], label: string): Promise<string>;
  workflow(owner: string, scope: Scope, id: string): Promise<{ version: number; name: string }>;
  dispatch(owner: string, a: Assignment, s: Step): Promise<string>;
  receipt?(owner: string, a: Assignment, s: Step): Promise<string | undefined>;
  inspect(owner: string, id: string, s: Step, a: Assignment): Promise<string>;
  cancel(owner: string, id: string, s: Step): Promise<void>;
}
export interface Capabilities {
  planning?: { enabled: boolean; maxReplans: number; shadow: boolean };
  releases?: boolean;
  releaseActions?: string[];
  resolverAvailable?: boolean;
  drafts?: boolean;
  selectedReminders?: boolean;
  reminders?: boolean;
  workflows?: boolean;
  enabled: boolean;
  mode: 'off' | 'observe' | 'prepare' | 'execute';
  context: boolean;
  maxSteps: number;
}
