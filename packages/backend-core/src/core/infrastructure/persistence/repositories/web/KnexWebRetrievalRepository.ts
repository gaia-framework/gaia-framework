import { inject, injectable } from 'inversify';
import { createHash } from 'node:crypto';
import type { Knex } from 'knex';
import type { WebCapture, WebScope, WebSearchRequest } from '../../../../domain/models/web/WebCapture.js';
import type { WebEvidenceObservation, WebReservation, WebReservationInput, WebRetrievalRepository } from '../../../../domain/ports/repositories/web/WebRetrievalRepository.js';
import CoreTypes from '../../../di/types.js';
import { readCanonicalWebSearchRequest } from '../../../../domain/services/web/retrieval/WebSearchRequestPolicy.js';

interface OperationRow {
  toolInvocationId: string;
  runId: string;
  userId: string;
  conversationId: string;
  operation: string;
  requestHash: string;
  canonicalSearchRequest?: string | null;
  status: string;
  claimVersion: number;
  attemptOrdinal: number;
  fallbackEligible: boolean | number;
  result: string | null;
}

@injectable()
export class KnexWebRetrievalRepository implements WebRetrievalRepository {
  constructor(@inject(CoreTypes.KnexClient) private readonly db: Knex) {}

  async reserve(input: WebReservationInput): Promise<WebReservation> {
    this.validateBudget(input);

    const canonicalSearchRequest = encodeSearchRequest(input);

    return await this.db.transaction(async trx => {
      const run = await this.lockScope(trx, input.scope);

      if (!run || !this.isActive(run)) return { status: 'unavailable' };

      const existing: OperationRow | undefined = await trx('web_retrieval_operations')
        .where({ toolInvocationId: input.toolInvocationId }).first();

      if (existing && !this.canFallback(input, existing)) return this.replay(trx, input, existing);

      const invocation = await trx('tool_invocations').where({
        id: input.toolInvocationId, runId: input.scope.runId, conversationId: input.scope.conversationId,
      }).first();

      if (!invocation) return { status: 'unavailable' };

      if (await this.isOverBudget(trx, input)) return { status: 'budget_exceeded' };

      const claimVersion = existing ? existing.claimVersion + 1 : 1;
      const attemptOrdinal = input.attemptOrdinal ?? 1;

      if (!existing && attemptOrdinal !== 1) return { status: 'unavailable' };

      const record = {
        toolInvocationId: input.toolInvocationId, ...this.scopeIdentity(input.scope), operation: input.operation,
        requestHash: input.requestHash, status: 'reserved', claimVersion, attemptOrdinal,
        canonicalSearchRequest,
        fallbackEligible: false, updatedAt: new Date(),
      };

      if (existing) {
        await this.operationQuery(trx, input.scope, input.toolInvocationId, existing.claimVersion).update(record);
      } else {
        await trx('web_retrieval_operations').insert({ ...record, createdAt: new Date() });
      }

      await trx('web_retrieval_attempts').insert({
        toolInvocationId: input.toolInvocationId, attemptOrdinal, provider: input.provider ?? 'tavily',
        estimatedCostUsd: reservationCost(input.estimatedCostUsd), claimVersion, status: 'reserved',
      });

      return { status: 'reserved', claimVersion };
    });
  }

  async getAcceptedSearchRequest(scope: WebScope, toolInvocationId: string): Promise<WebSearchRequest | null> {
    return await this.db.transaction(async trx => {
      const run = await this.lockScope(trx, scope);

      if (!run || !this.isActive(run)) return null;

      const row = await this.observationQuery(trx, scope, [toolInvocationId], 'web_retrieval_operations')
        .where({ 'observations.runId': scope.runId, 'observations.userId': scope.userId,
          'observations.conversationId': scope.conversationId, 'observations.operation': 'web_search',
          'observations.status': 'accepted', 'invocations.functionName': 'web_search' })
        .first('observations.canonicalSearchRequest', 'observations.requestHash');

      return decodeSearchRequest(row) ?? null;
    });
  }

  async markDispatched(scope: WebScope, toolInvocationId: string, claimVersion: number): Promise<number | null> {
    return await this.db.transaction(async trx => {
      const run = await this.lockScope(trx, scope);

      if (!run || !this.isActive(run)) return null;

      const changed = await this.operationQuery(trx, scope, toolInvocationId, claimVersion)
        .andWhere({ status: 'reserved' }).update({ status: 'dispatched', claimVersion: claimVersion + 1, updatedAt: new Date() });

      if (!changed) return null;

      await trx('web_retrieval_attempts').where({ toolInvocationId, claimVersion })
        .update({ status: 'dispatched', claimVersion: claimVersion + 1, dispatchedAt: new Date() });

      return claimVersion + 1;
    });
  }

  async accept(scope: WebScope, toolInvocationId: string, claimVersion: number, captures: readonly WebCapture[], result: unknown): Promise<boolean> {
    return await this.db.transaction(async trx => {
      const run = await this.lockScope(trx, scope);

      if (!run || !this.isActive(run)) return false;

      const changed = await this.operationQuery(trx, scope, toolInvocationId, claimVersion)
        .andWhere({ status: 'dispatched' }).update({
          status: 'accepted', claimVersion: claimVersion + 1, result: JSON.stringify(result), updatedAt: new Date(),
        });

      if (!changed) return false;

      for (const capture of captures) {
        this.requireCaptureScope(capture, scope, toolInvocationId);
        await trx('web_captures').insert({
          id: capture.id, ...this.scopeIdentity(scope), toolInvocationId,
          capture: JSON.stringify({ ...capture, scope: this.scopeIdentity(capture.scope) }),
          expiresAt: capture.expiresAt ? new Date(capture.expiresAt) : null,
        });
      }

      await trx('web_retrieval_attempts').where({ toolInvocationId, claimVersion })
        .update({ status: 'accepted', claimVersion: claimVersion + 1, completedAt: new Date() });

      return true;
    });
  }

  async fail(scope: WebScope, toolInvocationId: string, claimVersion: number, status: 'failed' | 'outcome_unknown', fallbackEligible = false): Promise<boolean> {
    return await this.db.transaction(async trx => {
      if (!await this.lockScope(trx, scope)) return false;

      const changed = await this.operationQuery(trx, scope, toolInvocationId, claimVersion)
        .whereIn('status', ['reserved', 'dispatched']).update({
          status, fallbackEligible: status === 'failed' && fallbackEligible, claimVersion: claimVersion + 1, updatedAt: new Date(),
        });

      if (!changed) return false;

      await trx('web_retrieval_attempts').where({ toolInvocationId, claimVersion })
        .update({ status, claimVersion: claimVersion + 1, completedAt: new Date() });

      return true;
    });
  }

  async getCapture(scope: WebScope, id: string): Promise<WebCapture | null> {
    const row = await this.captureQuery(scope).where({ 'web_captures.id': id }).first('web_captures.capture');

    return row ? JSON.parse(row.capture) as WebCapture : null;
  }

  async listRunCaptures(scope: WebScope): Promise<WebCapture[]> {
    return this.readCaptures(this.captureQuery(scope).andWhere(builder => builder
      .where({ 'web_captures.runId': scope.runId }).orWhereExists(this.db('web_capture_reads').select(this.db.raw('1'))
        .where('captureId', this.db.ref('web_captures.id')).andWhere({ 'web_capture_reads.runId': scope.runId }))));
  }

  async hasAcceptedRetrieval(scope: WebScope): Promise<boolean> {
    const row = await this.db('web_retrieval_operations')
      .join('runs', 'runs.id', 'web_retrieval_operations.runId').join('conversations', 'conversations.id', 'runs.conversationId')
      .where({
        'web_retrieval_operations.userId': scope.userId, 'web_retrieval_operations.conversationId': scope.conversationId,
        'web_retrieval_operations.runId': scope.runId, 'web_retrieval_operations.status': 'accepted',
        'runs.userId': scope.userId, 'runs.conversationId': scope.conversationId, 'conversations.userId': scope.userId,
      }).first('web_retrieval_operations.toolInvocationId');

    return Boolean(row);
  }

  async recordCaptureRead(scope: WebScope, toolInvocationId: string, sourceRef: string, result?: unknown): Promise<boolean> {
    if (result !== undefined && (!result || typeof result !== 'object' || !('sourceRef' in result) || result.sourceRef !== sourceRef)) return false;

    return await this.db.transaction(async trx => {
      const run = await this.lockScope(trx, scope);

      if (!run || !this.isActive(run)) return false;

      const invocation = await trx('tool_invocations').where({ id: toolInvocationId, runId: scope.runId, conversationId: scope.conversationId }).first('id');

      if (!invocation) return false;

      let query = this.availableEvidence(trx('web_captures').where({ id: sourceRef, userId: scope.userId, conversationId: scope.conversationId }), trx);

      if (!this.isSqlite(trx)) query = query.forShare();

      if (!await query.first('id')) return false;

      const serialized = result === undefined ? null : JSON.stringify(result);
      const previous = await trx('web_capture_reads').where({ toolInvocationId }).whereNotNull('result').first('captureId', 'result');

      if (serialized !== null && previous && (previous.captureId !== sourceRef || previous.result !== serialized)) return false;

      await trx('web_capture_reads').insert({ captureId: sourceRef, toolInvocationId, runId: scope.runId, result: serialized })
        .onConflict(['captureId', 'toolInvocationId']).ignore();

      if (serialized !== null && !previous) {
        await trx('web_capture_reads').where({ captureId: sourceRef, toolInvocationId, runId: scope.runId })
          .whereNull('result').update({ result: serialized });
      }

      return true;
    });
  }

  async listEvidenceObservations(scope: WebScope, toolInvocationIds: readonly string[]): Promise<WebEvidenceObservation[]> {
    const ids = [...new Set(toolInvocationIds.slice(0, 256))].slice(0, 128);

    if (!ids.length) return [];

    return await this.db.transaction(async trx => {
      const run = await this.lockScope(trx, scope);

      if (!run || !this.isActive(run)) return [];

      const paid = await this.observationQuery(trx, scope, ids, 'web_retrieval_operations')
        .where({ 'observations.status': 'accepted', 'observations.userId': scope.userId,
          'observations.conversationId': scope.conversationId })
        .whereNotNull('observations.result').select('observations.toolInvocationId', 'observations.result',
          'observations.operation', 'observations.canonicalSearchRequest', 'observations.requestHash');
      const reads = await this.availableEvidence(this.observationQuery(trx, scope, ids, 'web_capture_reads')
        .join('web_captures', 'web_captures.id', 'observations.captureId')
        .where({ 'web_captures.userId': scope.userId, 'web_captures.conversationId': scope.conversationId })
        .whereNotNull('observations.result'), trx).select('observations.toolInvocationId', 'observations.result');
      const rows = new Map<string, WebEvidenceObservation>();

      for (const row of [...paid, ...reads]) {
        try {
          const canonicalSearchRequest = row.operation === 'web_search' ? decodeSearchRequest(row) : undefined;

          rows.set(row.toolInvocationId, { toolInvocationId: row.toolInvocationId, result: JSON.parse(row.result),
            ...(canonicalSearchRequest ? { canonicalSearchRequest } : {}) });
        } catch {
          // Malformed legacy evidence cannot establish a shown passage.
        }
      }

      return ids.flatMap(id => rows.has(id) ? [rows.get(id)!] : []);
    });
  }

  private observationQuery(trx: Knex.Transaction, scope: WebScope, ids: readonly string[], table: string): Knex.QueryBuilder {
    return trx(`${table} as observations`).join('tool_invocations as invocations', function () {
      this.on('invocations.id', '=', 'observations.toolInvocationId').andOn('invocations.runId', '=', 'observations.runId');
    }).join('runs as evidence_runs', 'evidence_runs.id', 'observations.runId')
      .whereIn('observations.toolInvocationId', ids).where({
        'invocations.status': 'completed', 'invocations.conversationId': scope.conversationId,
        'evidence_runs.userId': scope.userId, 'evidence_runs.conversationId': scope.conversationId,
      });
  }

  async listConversationCaptures(scope: WebScope): Promise<WebCapture[]> {
    return this.readCaptures(this.captureQuery(scope));
  }

  async pruneExpired(now: Date, limit: number): Promise<number> {
    if (limit <= 0) return 0;

    return await this.db.transaction(async trx => {
      let query = this.unreferencedEvidence(trx('web_captures').where('expiresAt', '<=', now), trx).orderBy('id').limit(limit);

      if (!this.isSqlite(trx)) query = query.forUpdate().skipLocked();

      const rows = await query.select('id');

      if (!rows.length) return 0;

      // Recheck after the lock: source attachment and recorded reads use the same capture lock.
      const deleted = await this.unreferencedEvidence(trx('web_captures')
        .whereIn('id', rows.map((row: { id: string }) => row.id)), trx).delete();

      return Number(deleted ?? 0);
    });
  }

  private async lockScope(trx: Knex.Transaction, scope: WebScope): Promise<{ status: string; cancelRequestedAt: unknown } | undefined> {
    // Match fenced Run mutations: lease first, then Run. Reversing this order
    // deadlocks a retrieval against a worker that holds the lease to update its Run.
    let leaseQuery = trx('run_processing_leases').where({ runId: scope.runId });

    if (!this.isSqlite(trx)) leaseQuery = leaseQuery.forShare();

    const lease = await leaseQuery.first('ownerId', 'expiresAt');

    if (scope.leaseOwnerId) {
      if (lease?.ownerId !== scope.leaseOwnerId || new Date(lease.expiresAt).getTime() <= Date.now()) return undefined;
    } else if (lease) return undefined;

    let query = trx('runs').where({ id: scope.runId, userId: scope.userId, conversationId: scope.conversationId });

    if (!this.isSqlite(trx)) query = query.forUpdate();

    const run = await query.first();

    if (!run) return undefined;

    const conversation = await trx('conversations').where({ id: scope.conversationId, userId: scope.userId }).first('id');

    return conversation ? run : undefined;
  }

  private isActive(run: { status: string; cancelRequestedAt: unknown }): boolean {
    return !run.cancelRequestedAt && run.status === 'running';
  }

  private async replay(trx: Knex.Transaction, input: WebReservationInput, row: OperationRow): Promise<WebReservation> {
    if (row.userId !== input.scope.userId || row.runId !== input.scope.runId
      || row.conversationId !== input.scope.conversationId || row.requestHash !== input.requestHash
      || row.operation !== input.operation) return { status: 'unavailable' };

    if (row.status === 'accepted') {
      const result: unknown = row.result === null ? undefined : JSON.parse(row.result);
      const ids = acceptedSourceRefs(result);

      if (ids.length) {
        let captures = this.availableEvidence(trx('web_captures').whereIn('id', ids)
          .andWhere({ ...this.scopeIdentity(input.scope), toolInvocationId: input.toolInvocationId }), trx);

        if (!this.isSqlite(trx)) captures = captures.forShare();

        if ((await captures.select('id')).length !== ids.length) return { status: 'unavailable' };
      }

      return { status: 'accepted', result };
    }

    if ((input.attemptOrdinal ?? 1) === 1 && row.status === 'failed' && row.attemptOrdinal === 1 && Boolean(row.fallbackEligible)) {
      return { status: 'fallback_ready' };
    }

    return { status: 'unavailable' };
  }

  private canFallback(input: WebReservationInput, row: OperationRow): boolean {
    return input.attemptOrdinal === 2 && input.provider === 'firecrawl'
      && row.attemptOrdinal === 1 && row.status === 'failed' && Boolean(row.fallbackEligible)
      && row.userId === input.scope.userId && row.runId === input.scope.runId
      && row.conversationId === input.scope.conversationId && row.requestHash === input.requestHash
      && row.operation === input.operation;
  }

  private operationQuery(trx: Knex.Transaction, scope: WebScope, toolInvocationId: string, claimVersion: number): Knex.QueryBuilder {
    return trx('web_retrieval_operations').where({ ...this.scopeIdentity(scope), toolInvocationId, claimVersion });
  }

  private scopeIdentity(scope: WebScope): Pick<WebScope, 'userId' | 'conversationId' | 'runId'> {
    return { userId: scope.userId, conversationId: scope.conversationId, runId: scope.runId };
  }

  private async isOverBudget(trx: Knex.Transaction, input: WebReservationInput): Promise<boolean> {
    const attempts: Array<{ estimatedCostUsd: string | number | null }> = await trx('web_retrieval_attempts').join('web_retrieval_operations',
      'web_retrieval_operations.toolInvocationId', 'web_retrieval_attempts.toolInvocationId')
      .where({ 'web_retrieval_operations.runId': input.scope.runId })
      .select('web_retrieval_attempts.estimatedCostUsd');

    if (input.maxProviderCalls !== undefined && attempts.length >= input.maxProviderCalls) return true;

    if (input.maxEstimatedCostUsd === undefined) return false;

    if (input.estimatedCostUsd === undefined || attempts.some(attempt => attempt.estimatedCostUsd === null)) return true;

    const spent = attempts.reduce((total, attempt) => total + costUnits(attempt.estimatedCostUsd!, true), 0n);

    return spent + costUnits(input.estimatedCostUsd, true) > costUnits(input.maxEstimatedCostUsd, false);
  }

  private validateBudget(input: WebReservationInput): void {
    for (const value of [input.estimatedCostUsd, input.maxProviderCalls, input.maxEstimatedCostUsd]) {
      if (value !== undefined && (!Number.isFinite(value) || value < 0)) throw new Error('Invalid web retrieval budget');
    }
  }

  private requireCaptureScope(capture: WebCapture, scope: WebScope, toolInvocationId: string): void {
    if (capture.scope.userId !== scope.userId || capture.scope.runId !== scope.runId
      || capture.scope.conversationId !== scope.conversationId || capture.toolInvocationId !== toolInvocationId) {
      throw new Error('Invalid web capture scope');
    }
  }

  private captureQuery(scope: WebScope): Knex.QueryBuilder {
    const query = this.db('web_captures').join('conversations', 'conversations.id', 'web_captures.conversationId')
      .where({ 'web_captures.userId': scope.userId, 'web_captures.conversationId': scope.conversationId, 'conversations.userId': scope.userId });

    return this.availableEvidence(query, this.db);
  }

  private availableEvidence(query: Knex.QueryBuilder, database: Knex | Knex.Transaction): Knex.QueryBuilder {
    return query.andWhere(builder => builder.whereNull('web_captures.expiresAt').orWhere('web_captures.expiresAt', '>', new Date())
      .orWhereExists(this.messagePins(database)).orWhereExists(this.activeOrigin(database)).orWhereExists(this.activeReaders(database)));
  }

  private unreferencedEvidence(query: Knex.QueryBuilder, database: Knex.Transaction): Knex.QueryBuilder {
    return query.whereNotExists(this.messagePins(database)).whereNotExists(this.activeOrigin(database)).whereNotExists(this.activeReaders(database));
  }

  private messagePins(database: Knex | Knex.Transaction): Knex.QueryBuilder {
    return database('web_capture_references').select(database.raw('1')).where('captureId', database.ref('web_captures.id'));
  }

  // Approval/checkpoint pauses can outlive retention; keep the authority needed to resume without another provider call.
  private activeOrigin(database: Knex | Knex.Transaction): Knex.QueryBuilder {
    return database('runs as capture_runs').select(database.raw('1')).where('capture_runs.id', database.ref('web_captures.runId'))
      .where('capture_runs.userId', database.ref('web_captures.userId'))
      .where('capture_runs.conversationId', database.ref('web_captures.conversationId')).whereIn('capture_runs.status', ['queued', 'running']);
  }

  private activeReaders(database: Knex | Knex.Transaction): Knex.QueryBuilder {
    return database('web_capture_reads as capture_reads').join('runs as reader_runs', 'reader_runs.id', 'capture_reads.runId')
      .select(database.raw('1')).where('capture_reads.captureId', database.ref('web_captures.id'))
      .where('reader_runs.userId', database.ref('web_captures.userId'))
      .where('reader_runs.conversationId', database.ref('web_captures.conversationId')).whereIn('reader_runs.status', ['queued', 'running']);
  }

  private async readCaptures(query: Knex.QueryBuilder): Promise<WebCapture[]> {
    const rows = await query.orderBy('web_captures.id').select('web_captures.capture');

    return rows.map((row: { capture: string }) => JSON.parse(row.capture) as WebCapture);
  }

  private isSqlite(trx: Knex.Transaction): boolean {
    return String(trx.client.config.client).includes('sqlite');
  }
}

const COST_SCALE = 100_000_000n;

function encodeSearchRequest(input: WebReservationInput): string | null {
  if (input.canonicalSearchRequest === undefined) return null;

  const request = readCanonicalWebSearchRequest(input.canonicalSearchRequest);

  if (input.operation !== 'web_search' || !request) throw new TypeError('Invalid canonical search request');

  const encoded = JSON.stringify(request);

  if (searchRequestHash(encoded) !== input.requestHash) throw new TypeError('Canonical search request fingerprint mismatch');

  return encoded;
}

function decodeSearchRequest(row: { canonicalSearchRequest?: unknown; requestHash?: unknown } | undefined): WebSearchRequest | undefined {
  const encoded = row?.canonicalSearchRequest;

  if (typeof encoded !== 'string' || encoded.length > 12_000 || searchRequestHash(encoded) !== row?.requestHash) return undefined;

  try { return readCanonicalWebSearchRequest(JSON.parse(encoded)); }
  catch { return undefined; }
}

function searchRequestHash(encoded: string): string {
  return createHash('sha256').update(encoded).digest('hex');
}

function acceptedSourceRefs(result: unknown): string[] {
  if (!result || typeof result !== 'object') return [];

  const value = result as { sourceRef?: unknown; results?: unknown };
  const entries: unknown[] = Array.isArray(value.results) ? [value, ...value.results] : [value];

  return [...new Set(entries.flatMap(entry => entry && typeof entry === 'object'
    && 'sourceRef' in entry && typeof entry.sourceRef === 'string' ? [entry.sourceRef] : []))];
}

function reservationCost(value: number | undefined): string | null {
  if (value === undefined) return null;

  const units = costUnits(value, true);

  return `${units / COST_SCALE}.${String(units % COST_SCALE).padStart(8, '0')}`;
}

/** Decimal parsing avoids both database rounding-down and binary floating-point sums. */
function costUnits(value: number | string, roundUp: boolean): bigint {
  const [mantissa, exponent = '0'] = String(value).toLowerCase().split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  const digits = BigInt(whole + fraction);
  const shift = 8 + Number(exponent) - fraction.length;

  if (shift >= 0) return digits * (10n ** BigInt(shift));

  const divisor = 10n ** BigInt(-shift);
  const units = digits / divisor;

  return roundUp && digits % divisor !== 0n ? units + 1n : units;
}
