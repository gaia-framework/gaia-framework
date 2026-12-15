import assert from 'node:assert/strict';
import knex, { type Knex } from 'knex';
import { InsightService } from '../../../../src/modules/proactive-intelligence/application/InsightService.js';
import { InsightWorker } from '../../../../src/modules/proactive-intelligence/application/InsightWorker.js';
import type { Sources } from '../../../../src/modules/proactive-intelligence/application/Ports.js';
import type { PushStage } from '../../../../src/modules/proactive-intelligence/application/reliability/Alerts.js';
import {
  categories,
  day,
  defaults,
  iso,
  personal,
  sameDestination,
  type Candidate,
  type Preferences,
  type Scope,
} from '../../../../src/modules/proactive-intelligence/domain/Insight.js';
import {
  memoryRules,
  type Statement,
} from '../../../../src/modules/proactive-intelligence/domain/MemoryRules.js';
import {
  defaultPolicy,
  type Policy,
} from '../../../../src/modules/proactive-intelligence/domain/reliability/Policy.js';
import { KnexInsightRepository } from '../../../../src/modules/proactive-intelligence/infrastructure/persistence/KnexInsightRepository.js';
import { up as insights } from '../../../../src/modules/proactive-intelligence/infrastructure/persistence/db/knex/migrations/insights/20261213000100_create_insights.js';
import { up as actions } from '../../../../src/modules/proactive-intelligence/infrastructure/persistence/db/knex/migrations/insights/20261213000200_initiative.js';
import { up as operations } from '../../../../src/modules/proactive-intelligence/infrastructure/persistence/db/knex/migrations/insights/20261213000300_insight_operations.js';
import { up as reviews } from '../../../../src/modules/proactive-intelligence/infrastructure/persistence/db/knex/migrations/insights/20261213000500_insight_reviews.js';
import { up as controls } from '../../../../src/modules/proactive-intelligence/infrastructure/persistence/db/knex/migrations/insights/20261214000100_insight_controls.js';
import { up as continuity } from '../../../../src/modules/proactive-intelligence/infrastructure/persistence/db/knex/migrations/insights/20261214000300_insight_continuity.js';
import { up as alerts } from '../../../../src/modules/proactive-intelligence/infrastructure/persistence/db/knex/migrations/insights/20261214000400_insight_alerts.js';

export const start = Date.parse('2028-01-11T13:00:00Z');
export const minute = 60_000;
export const owner = 'replay-owner';
export const project = (name: string): Scope => ({ ...personal, projectId: name });
export const east = project('east');
export const west = project('west');
export const privateProject = project('private');
export const destinations = [personal, east, west, privateProject];

export interface Conditions {
  rules?: Partial<Policy>;
  preferences?: Partial<Omit<Preferences, 'reliability'>>;
  scopes?: Scope[];
}

interface Attempt {
  id: string;
  itemId: string;
  at: number;
  stage: PushStage | 'interrupted';
}

export class Engine {
  now = start;
  busy = false;
  offline = false;
  failedSources = new Set<string>();
  transport: Attempt['stage'] = 'accepted';
  attempts: Attempt[] = [];
  records: Candidate[] = [];
  statements: Array<{ scope: Scope; statement: Statement }> = [];
  readonly store: KnexInsightRepository;
  readonly api: InsightService;
  private readonly worker: InsightWorker;

  constructor(db: Knex, scopes: Scope[]) {
    const config = {
      enabled: true,
      shadow: false,
      actionsEnabled: false,
      model: '',
      dailyModelLimit: 0,
      dailyNotificationLimit: 10,
      reconcileIntervalMs: minute,
      personalizationEnabled: true,
      interruptionCategories: categories,
      memoryEnabled: true,
    };
    const sources: Sources = {
      catalog: async () => [],
      valid: async (_, scope) => scopes.some((s) => sameDestination(s, scope)),
      destinations: async () => scopes,
      collect: async (_, scope) => this.collect(scope),
      busy: async () => this.busy,
      voiceAllowed: async () => false,
      channels: async () => ({ toast: !this.offline, push: !this.offline }),
      notify: async (user, id, itemId, canPush, report) => {
        assert.equal(user, owner);
        assert(itemId, 'Unexpected grouped notification');
        this.attempts.push({ id, itemId, at: this.now, stage: this.transport });
        if (this.transport === 'interrupted') throw new Error('Synthetic notification store outage');
        report?.((await canPush()) ? this.transport : 'suppressed');
      },
      rank: async () => assert.fail('Unexpected model ranking'),
      investigate: async () => assert.fail('Unexpected investigation'),
    };
    this.store = new KnexInsightRepository(db);
    this.worker = new InsightWorker(this.store, sources, config, () => this.now);
    this.api = new InsightService(this.store, sources, config, () => this.now);
  }

  private collect(scope: Scope) {
    if (this.failedSources.has(scope.projectId ?? 'personal')) throw new Error('Synthetic read outage');
    const memory = this.statements.filter((s) => sameDestination(s.scope, scope)).map((s) => s.statement);
    return [
      ...this.records.filter((c) => sameDestination(c, scope)),
      ...memoryRules(memory, scope, this.now, 'UTC'),
    ];
  }

  event(kind: Candidate['kind'], title: string, scope = personal, source = 'activity'): Candidate {
    return {
      ...scope,
      key: title,
      kind,
      urgent: false,
      classification: 'verified',
      title,
      summary: title,
      why: 'Synthetic source update',
      actions: [],
      verifiedAt: iso(this.now),
      expiresAt: iso(this.now + 4 * 60 * minute),
      evidence: [{ source, observedAt: iso(this.now), label: 'Update', excerpt: title }],
    };
  }

  promise(id: string, quote: string, scope = personal) {
    this.statements = this.statements.filter(
      (row) => row.statement.id !== id || !sameDestination(row.scope, scope),
    );
    this.statements.push({ scope, statement: { id, quote, observed: this.now, basis: 'prospective' } });
  }

  async scan(at = this.now) {
    assert(at >= this.now, 'Clock must advance monotonically');
    this.now = at;
    const before = this.attempts.length;
    await this.worker.sweep();
    const added = this.attempts.slice(before);
    const subjects = new Set(added.map((attempt) => attempt.itemId));
    assert.equal(subjects.size, added.length, 'One sweep interrupted twice for the same item');
    return added;
  }

  // A failed write can retry its reserved ID. Once a notice exists, its ID
  // must never be published twice, even after reconnect or worker recovery.
  get duplicateNotices() {
    const written = this.attempts.filter((attempt) => attempt.stage !== 'interrupted');
    return written.length - new Set(written.map((attempt) => attempt.id)).size;
  }

  async inbox(scope = personal) {
    return (
      await this.api.list(owner, {
        ...(scope.projectId && { projectId: scope.projectId }),
        ...(scope.assistantId && { assistantId: scope.assistantId }),
      })
    ).items;
  }
}

// Only the owner, clock, source material and external transport are simulated.
// Leases, policy, candidate selection, reactions and notification IDs are real.
export async function replay<T>(conditions: Conditions, exercise: (engine: Engine) => Promise<T>) {
  const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
  try {
    await db.raw('PRAGMA foreign_keys=ON');
    await db.schema.createTable('users', (table) => table.string('id').primary());
    await db('users').insert({ id: owner });
    for (const up of [insights, operations, reviews, actions, controls, continuity, alerts]) await up(db);
    const scopes = conditions.scopes ?? [personal];
    const projects = scopes.flatMap((s) => (s.projectId ? ['project:' + s.projectId] : []));
    const engine = new Engine(db, scopes);
    const settings: Preferences = {
      ...defaults(),
      revision: 1,
      enabled: true,
      toast: true,
      push: true,
      level: 'proactive',
      sources: ['memory', 'learned', 'activity', 'calendar:work', 'github:team', ...projects],
      respectAvailability: true,
      personalize: true,
      ...conditions.preferences,
      reliability: { ...defaultPolicy(), ...conditions.rules },
    };
    assert(await engine.store.save(await engine.store.account(owner), settings, start - day));
    const result = await exercise(engine);
    assert.equal(engine.duplicateNotices, 0, 'Duplicate notification after persistence');
    return result;
  } finally {
    await db.destroy();
  }
}
