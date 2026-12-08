import { githubStreamKey } from '../../../webhooks/domain/models/GitHubPullRequestObservation.js';
import type { GitHubSourceAccess } from './GitHubWorkflowSource.js';
import { createHash, randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import type { WorkflowService } from '../../application/WorkflowService.js';
import type { BindingInput, WorkflowBinding } from '../../domain/WorkflowBinding.js';
import { WorkflowError } from '../../domain/Workflow.js';
import { canonicalJson } from '../../domain/WorkflowInterpreter.js';
import { checkSource, eligibleFacts, requireContiguous } from './WorkflowSourceAdmission.js';
import { highWater, nextFact, nextSchedule, type SourceFact } from './WorkflowBindingSources.js';
import type { WorkflowProfiles } from '../runtime/WorkflowProfiles.js';

type Row = Omit<WorkflowBinding, 'source' | 'mapping' | 'cursor'> & {
  source: string;
  mapping: string;
  cursor: string | number;
  kind: string;
  creationKey: string | null;
  creationHash: string | null;
};
const table = 'workflow_bindings';
const decode = ({ creationKey: _key, creationHash: _hash, kind: _kind, ...r }: Row): WorkflowBinding => ({
  ...r,
  source: JSON.parse(r.source),
  mapping: JSON.parse(r.mapping),
  cursor: Number(r.cursor),
});
const notFound = () => new WorkflowError(404, 'workflow_binding_not_found', 'Workflow binding not found');

export class WorkflowBindingService {
  constructor(
    private readonly db: Knex,
    private readonly workflows: WorkflowService,
    private readonly profiles: WorkflowProfiles,
    private readonly options: { authorizeGitHub?: GitHubSourceAccess; now?: () => Date } = {},
  ) {}

  private now() {
    return this.options.now?.() ?? new Date();
  }

  private async authorizeProvider(owner: string, source: BindingInput['source']) {
    if (source.kind !== 'github_webhook') return;
    if (!this.options.authorizeGitHub)
      throw new WorkflowError(503, 'workflow_github_unavailable', 'GitHub source verification is unavailable');
    await this.options.authorizeGitHub(owner, source);
  }

  async list(userId: string, workflowId: string) {
    await this.workflows.get(userId, workflowId);
    const rows = await this.db<Row>(table)
      .where({ userId, workflowId })
      .whereNot({ status: 'retired' })
      .orderBy('createdAt');
    return rows.map(decode);
  }

  async get(userId: string, workflowId: string, id: string) {
    await this.workflows.get(userId, workflowId);
    const row = await this.db<Row>(table).where({ id, userId, workflowId }).first();
    if (!row) throw notFound();
    return decode(row);
  }

  private assertAccepting(profile: string) {
    if (this.profiles.draining?.includes(profile))
      throw new WorkflowError(503, 'workflow_profile_draining', 'The workflow runtime is draining');
  }

  async create(userId: string, workflowId: string, input: BindingInput, creationKey?: string) {
    const workflow = await this.workflows.get(userId, workflowId);
    if (workflow.status !== 'active') throw new WorkflowError(409, 'workflow_archived', 'Workflow is archived');
    await this.workflows.version(userId, workflowId, input.version);
    const runtimeProfile = input.runtimeProfile ?? this.profiles.defaultProfile;
    this.assertAccepting(runtimeProfile);
    if (!this.profiles.profiles[runtimeProfile])
      throw new WorkflowError(422, 'workflow_profile_unavailable', 'Runtime profile unavailable');
    const { source, mapping = {} } = input;
    const creationHash = createHash('sha256').update(canonicalJson(input)).digest('hex');
    await this.authorizeProvider(userId, source);
    const now = this.now();
    const id = await this.db.transaction(async (trx) => {
      if (
        !(await trx('workflows')
          .where({ id: workflowId, userId, status: 'active' })
          .update({ revision: trx.ref('revision') }))
      )
        throw new WorkflowError(409, 'workflow_archived', 'The workflow is no longer active');
      if (creationKey) {
        const prior = await trx(table).where({ userId, workflowId, creationKey }).first('id', 'creationHash');
        if (prior?.creationHash === creationHash) return prior.id as string;
        if (prior)
          throw new WorkflowError(409, 'workflow_key_reused', 'This key already identifies another binding request');
      }
      const cursor = await highWater(trx, userId, source);
      await checkSource(trx, userId, workflow.projectId, source);
      const id = randomUUID();
      await trx(table).insert({
        id,
        userId,
        workflowId,
        version: input.version,
        runtimeProfile,
        generation: 1,
        status: 'active',
        creationKey: creationKey ?? null,
        creationHash,
        kind: source.kind,
        source: JSON.stringify(source),
        mapping: JSON.stringify(mapping),
        cursor,
        readyAt: source.kind === 'webhook' ? null : (nextSchedule(source, now) ?? now.toISOString()),
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      });
      await trackGitHubSubscription(trx, userId, id, source, true);
      return id;
    });
    return this.get(userId, workflowId, id);
  }

  async setState(userId: string, workflowId: string, id: string, status: 'active' | 'paused' | 'retired') {
    const binding = await this.get(userId, workflowId, id);
    if (binding.status === 'retired') throw notFound();
    if (binding.status === status) return binding;
    const workflow = await this.workflows.get(userId, workflowId);
    if (status === 'active' && workflow.status !== 'active')
      throw new WorkflowError(409, 'workflow_archived', 'Workflow is archived');
    if (status === 'active') {
      this.assertAccepting(binding.runtimeProfile);
      await this.authorizeProvider(userId, binding.source);
    }
    await this.db.transaction(async (trx) => {
      const now = this.now();
      const active = status === 'active';
      if (active) {
        const live = await trx('workflows')
          .where({ id: workflowId, userId, status: 'active' })
          .update({ revision: trx.ref('revision') });
        if (!live) throw new WorkflowError(409, 'workflow_archived', 'Workflow is archived');
      }
      const cursor = active ? await highWater(trx, userId, binding.source) : binding.cursor;
      if (active) await checkSource(trx, userId, workflow.projectId, binding.source);
      const readyAt =
        active && binding.source.kind !== 'webhook' ? (nextSchedule(binding.source, now) ?? now.toISOString()) : null;
      const count = await trx(table)
        .where({ id, userId, workflowId, generation: binding.generation, status: binding.status })
        .update({
          status,
          readyAt,
          cursor,
          generation: binding.generation + 1,
          updatedAt: now.toISOString(),
          lastError: null,
        });
      if (!count) throw new WorkflowError(409, 'workflow_binding_changed', 'Workflow binding changed concurrently');
      await trackGitHubSubscription(trx, userId, id, binding.source, active);
    });
    return this.get(userId, workflowId, id);
  }

  async ingest(userId: string, workflowId: string, id: string, eventId: string, payload: unknown) {
    const binding = await this.get(userId, workflowId, id);
    if (binding.status !== 'active' || binding.source.kind !== 'webhook')
      throw new WorkflowError(409, 'workflow_binding_inactive', 'Webhook binding is inactive');
    const { request, key } = this.admission(binding, { id: eventId, payload, matches: true, sequence: 0 });
    return this.workflows.start(userId, workflowId, request, key);
  }

  async sweep() {
    const now = this.now();
    const rows = await this.db<Row>(table)
      .where({ status: 'active' })
      .where('readyAt', '<=', now.toISOString())
      .orderBy('readyAt')
      .limit(32);
    for (const row of rows) await this.consume(decode(row), now);
  }

  async pruneProviderEvidence(cutoff: string) {
    const batch = this.db('github_webhook_facts')
      .select('sourceKey', 'sequence')
      .where('receivedAt', '<', cutoff)
      .whereNotNull('payload')
      .orderBy('receivedAt')
      .limit(100);
    return this.db('github_webhook_facts').whereIn(['sourceKey', 'sequence'], batch).update({ payload: null });
  }

  private async consume(binding: WorkflowBinding, now: Date) {
    const guarded = (connection: Knex | Knex.Transaction = this.db) =>
      connection(table).where({
        id: binding.id,
        generation: binding.generation,
        cursor: binding.cursor,
        status: 'active',
      });
    try {
      const fact = await nextFact(this.db, binding, now);
      await requireContiguous(this.db, binding.userId, binding.source, binding.cursor, fact);
      const requests =
        fact?.matches && (!fact.expiresAt || fact.expiresAt > now.toISOString())
          ? await this.prepareDelivery(binding, fact)
          : [];
      const next =
        fact?.nextReadyAt ??
        nextSchedule(binding.source, now) ??
        new Date(now.getTime() + (fact ? 0 : 2000)).toISOString();
      await this.workflows.startBindingBatch(
        {
          id: binding.id,
          userId: binding.userId,
          workflowId: binding.workflowId,
          generation: binding.generation,
          cursor: binding.cursor,
          nextCursor: fact?.sequence ?? binding.cursor,
          readyAt: next,
        },
        requests,
      );
    } catch (error) {
      const permanent = error instanceof WorkflowError && ![429, 503].includes(error.status);
      await this.db.transaction(async (trx) => {
        const changed = await guarded(trx).update({
          status: permanent ? 'needs_attention' : 'active',
          lastError: error instanceof WorkflowError ? error.code : 'workflow_delivery_retry',
          readyAt: permanent ? null : new Date(now.getTime() + 5000).toISOString(),
        });
        if (permanent && changed) await trackGitHubSubscription(trx, binding.userId, binding.id, binding.source, false);
      });
    }
  }

  private async prepareDelivery(binding: WorkflowBinding, fact: SourceFact) {
    const workflow = await this.workflows.get(binding.userId, binding.workflowId);
    await checkSource(this.db, binding.userId, workflow.projectId, binding.source);
    await this.authorizeProvider(binding.userId, binding.source);
    return eligibleFacts(binding.source, fact).map((item) => this.admission(binding, item));
  }

  private admission(binding: WorkflowBinding, fact: SourceFact) {
    const mappings = Object.entries(binding.mapping ?? {});
    const input = mappings.length
      ? Object.fromEntries(mappings.map(([key, path]) => [key, readPath(fact.payload, path)]))
      : fact.payload;
    const provenance = {
      id: binding.id,
      generation: binding.generation,
      sourceId: sourceIdentity(binding),
      eventId: fact.id,
    };
    const key = 'binding-' + createHash('sha256').update(JSON.stringify(provenance)).digest('hex');
    return {
      request: {
        version: binding.version,
        input,
        runtimeProfile: binding.runtimeProfile,
        binding: provenance,
        ...(fact.watcherCheckId ? { watcherCheckId: fact.watcherCheckId } : {}),
        ...(fact.contextScope ? { sourceContextScope: fact.contextScope } : {}),
      },
      key,
    };
  }
}

async function trackGitHubSubscription(
  trx: Knex.Transaction,
  userId: string,
  id: string,
  source: BindingInput['source'],
  active: boolean,
) {
  if (source.kind !== 'github_webhook') return;
  if (active) {
    await trx('github_webhook_subscriptions')
      .insert({ bindingId: id, userId, sourceKey: githubStreamKey(source) })
      .onConflict('bindingId')
      .ignore();
  } else {
    await trx('github_webhook_subscriptions').where({ bindingId: id }).del();
  }
}

function sourceIdentity(binding: WorkflowBinding) {
  const source = binding.source;
  if (source.kind === 'github_webhook') return githubStreamKey(source);
  return 'id' in source ? source.id : binding.id;
}

function readPath(value: unknown, path: string[]): unknown {
  let result = value;
  for (const field of path) {
    if (typeof result !== 'object' || result === null || !Object.hasOwn(result, field))
      throw new WorkflowError(422, 'workflow_mapping_missing', 'Source evidence does not contain a required input');
    result = (result as Record<string, unknown>)[field];
  }
  return result;
}
