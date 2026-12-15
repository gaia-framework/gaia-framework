import { v5 } from 'uuid';
import type { TaskDefinition } from '../../../core/domain/models/tasks/TaskDefinition.js';
import type { Watcher } from '../../watchers/domain/Watcher.js';
import type { Candidate } from './Insight.js';

function normalize(text: string) {
  return text.normalize('NFC').toLowerCase().trim().replace(/\s+/g, ' ').replace(/[.!]$/, '');
}

// A revision inherits its predecessor's action link. Only the original
// statement can own the automatic task, even when its date changes.
export const reminderId = (owner: string, c: Pick<Candidate, 'key'>) =>
  v5(JSON.stringify(['gaia:commitment', owner, c.key]), v5.URL);

// Suppression is conservative. A matching topic alone must never silence an alert.
// These transient references are collected only under the activity grant.
export class CommitmentCoverage {
  private readonly reserved = new Map<string, { key: string; status: 'active' | 'completed'; at: number }>();
  private readonly tasks = new Map<string, number[]>();
  private readonly watchers = new Map<string, number[]>();

  constructor(
    private readonly now: number,
    private readonly since: number,
    private readonly owner?: string,
  ) {}

  private add(index: Map<string, number[]>, key: string, at: number) {
    if (key && at >= this.now) index.set(key, [...(index.get(key) ?? []), at]);
  }

  reminder(
    t: Pick<TaskDefinition, 'status' | 'payload' | 'createdAt' | 'nextTriggerAt'> &
      Partial<Pick<TaskDefinition, 'id' | 'lastTriggeredAt'>>,
  ) {
    if (
      (t.status !== 'active' && t.status !== 'completed') ||
      t.payload.kind !== 'message' ||
      !(Number(t.createdAt) >= this.since)
    )
      return;
    if (t.payload.content.length !== 1) return;
    const part = t.payload.content[0];
    if (part.type !== 'text') return;
    const key = normalize(part.text).replace(/^review this commitment\. /, '');
    if (t.id && this.owner) {
      const at = Number(t.status === 'completed' ? t.lastTriggeredAt : t.nextTriggerAt);
      if (Number.isFinite(at)) this.reserved.set(t.id, { key, status: t.status, at });
    }
    if (t.status === 'active') this.add(this.tasks, key, Number(t.nextTriggerAt));
  }

  reservation(c: Candidate) {
    if (!this.owner || !c.confirmedDueAt || !this.reserved.size) return;
    const task = this.reserved.get(reminderId(this.owner, c));
    if (!task || task.key !== normalize(c.summary) || task.at > Date.parse(c.confirmedDueAt)) return;
    return { status: task.status, at: task.at };
  }

  watcher(w: Pick<Watcher, 'status' | 'createdAt' | 'nextCheckAt' | 'observe' | 'contextScope'>) {
    if (w.status !== 'active' || w.contextScope?.fresh || !(Date.parse(w.createdAt) >= this.since)) return;
    if (w.observe.kind !== 'tool' || w.observe.function !== 'read_linked_commitment' || !w.nextCheckAt)
      return;
    const { memoryId, after } = w.observe.arguments;
    if (typeof memoryId !== 'string' || typeof after !== 'string') return;
    this.add(this.watchers, 'memory:' + memoryId, Math.max(Date.parse(after), Date.parse(w.nextCheckAt)));
  }

  covers(c: Candidate) {
    if (c.kind !== 'commitment') return false;
    const expires = Date.parse(c.expiresAt);
    const matches = (at: number) => at <= expires;
    return (
      this.tasks.get(normalize(c.summary))?.some(matches) || this.watchers.get(c.key)?.some(matches) || false
    );
  }
}
