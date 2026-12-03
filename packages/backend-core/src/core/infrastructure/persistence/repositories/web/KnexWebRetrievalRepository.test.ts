import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import createKnex, { type Knex } from 'knex';
import { KnexWebRetrievalRepository } from './KnexWebRetrievalRepository.js';
import { KnexWebCaptureReferenceRecorder } from './KnexWebCaptureReferenceRecorder.js';
import { KnexMessageDao } from '../../dao/knex/KnexMessageDao.js';
import { up as messages } from '../../db/knex/migrations/messages/20250623010752_create_messages_table.js';
import { up, down } from '../../db/knex/migrations/web/20261020000100_add_managed_web_retrieval.js';
import { up as readEvidence, down as rollbackReadEvidence } from '../../db/knex/migrations/web/20261021000100_add_web_read_evidence.js';
import { up as canonicalSearch, down as rollbackCanonicalSearch } from '../../db/knex/migrations/web/20261023000100_add_canonical_search_request.js';
import { parseWebSearchInput } from '../../../../domain/services/web/retrieval/WebSearchRequestPolicy.js';
import type { WebCapture, WebScope } from '../../../../domain/models/web/WebCapture.js';
import type { Message } from '../../../../domain/models/messages/Message.js';
import type { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import type { MediaReferenceRecorder } from '../media/KnexMediaReferenceRecorder.js';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { WebRetrievalService } from '../../../../application/services/web/WebRetrievalService.js';
import { RunExecutionSnapshotRepositoryImpl } from '../runs/RunExecutionSnapshotRepositoryImpl.js';
import { ToolInvocationRepositoryImpl } from '../tools/ToolInvocationRepositoryImpl.js';

describe('Managed web persistence (SQLite; optional isolated PostgreSQL schema)', function () {
  this.timeout(30_000);

  let db: Knex;
  let admin: Knex | undefined;
  let schema: string;
  let repository: KnexWebRetrievalRepository;
  const scope: WebScope = { userId: 'owner', conversationId: 'conversation', runId: '11111111-1111-4111-8111-111111111111' };
  const input = (toolInvocationId = 'invocation') => ({ scope, toolInvocationId, operation: 'web_open', requestHash: 'a'.repeat(64) });
  const capture = (id = 'capture'): WebCapture => ({
    id, scope, toolInvocationId: 'invocation', provider: 'tavily', kind: 'extracted_page',
    url: 'https://example.com/page', title: 'Observed title', observedAt: '2026-10-20T12:00:00.000Z',
    content: 'Immutable evidence', links: [], expiresAt: '2099-01-01T00:00:00.000Z',
  });

  beforeEach(async () => {
    if (process.env.GAIA_WEB_POSTGRES === 'true') {
      const connection = {
        host: process.env.POSTGRES_DATABASE_HOST ?? process.env.POSTGRES_DATABASE_URL ?? 'localhost',
        port: Number(process.env.POSTGRES_PORT ?? 5432), database: process.env.POSTGRES_DATABASE_NAME ?? 'gaia',
        user: process.env.POSTGRES_USER, password: process.env.POSTGRES_PASSWORD,
        ssl: process.env.POSTGRES_DATABASE_SSL_ENABLED === 'true'
          ? { rejectUnauthorized: process.env.POSTGRES_DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false' } : undefined,
      };

      admin = createKnex({ client: 'pg', connection, pool: { min: 0, max: 2 } });
      schema = `web_test_${randomUUID().replaceAll('-', '')}`;
      await admin.raw('CREATE SCHEMA ??', [schema]);
      db = createKnex({ client: 'pg', connection, searchPath: [schema], pool: { min: 0, max: 4 } });
    } else {
      db = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
      await db.raw('PRAGMA foreign_keys = ON');
    }

    await db.schema.createTable('conversations', table => {
      table.string('id').primary();
      table.string('userId');
    });
    await db.schema.createTable('runs', table => {
      table.uuid('id').primary();
      table.string('userId');
      table.string('conversationId');
      table.string('status');
      table.timestamp('cancelRequestedAt').nullable();
    });
    await db.schema.createTable('tool_invocations', table => {
      table.string('id').primary();
      table.uuid('runId').references('id').inTable('runs').onDelete('CASCADE');
      table.string('conversationId');
      table.string('status');
      table.string('functionName');
    });
    await db.schema.createTable('run_processing_leases', table => {
      table.uuid('runId').primary();
      table.string('ownerId');
      table.timestamp('expiresAt');
    });
    await messages(db);
    await db('messages').insert({ id: randomUUID(), role: 'assistant', content: '[]', conversationId: 'legacy' });
    await up(db);
    await readEvidence(db);
    await canonicalSearch(db);
    await db('conversations').insert({ id: scope.conversationId, userId: scope.userId });
    await db('runs').insert({ id: scope.runId, userId: scope.userId, conversationId: scope.conversationId, status: 'running' });
    await db('tool_invocations').insert(['invocation', 'second'].map(id => ({ id, runId: scope.runId, conversationId: scope.conversationId })));
    repository = new KnexWebRetrievalRepository(db);
  });

  afterEach(async () => {
    await db?.destroy();

    if (admin) {
      assert(/^web_test_[a-f0-9]{32}$/.test(schema));
      await admin.raw('DROP SCHEMA ?? CASCADE', [schema]);
      await admin.destroy();
      admin = undefined;
    }
  });

  async function acceptEvidence(value = capture()): Promise<void> {
    const reserved = await repository.reserve(input());

    assert.equal(reserved.status, 'reserved');

    const version = await repository.markDispatched(scope, 'invocation', reserved.claimVersion!);

    assert.equal(await repository.accept(scope, 'invocation', version!, [value], { sourceRef: value.id }), true);
  }

  function message(value = capture()): Message {
    return {
      id: randomUUID(), role: 'assistant', conversationId: scope.conversationId, content: [{ type: 'text', text: '[source](https://example.com/page)' }],
      webSources: { version: 1, entries: [{
          sourceRef: value.id, toolInvocationId: value.toolInvocationId, url: value.url, title: value.title,
          ...(value.faviconUrl ? { faviconUrl: value.faviconUrl } : {}),
          observedKind: value.kind, observedAt: value.observedAt, citedInAnswer: true,
        }] },
    };
  }

  it('persists immutable normalized search inputs and authorizes an explicit parent only after acceptance and completion', async () => {
    const request = parseWebSearchInput({ query: 'MDN Array map neues Array', language: 'de', filterByLanguage: true,
      includeDomains: ['developer.mozilla.org'], excludeDomains: [], maxResults: 3, filterByPublishedDate: false });

    assert(!('basedOnInvocationId' in request));

    const fingerprint = createHash('sha256').update(JSON.stringify(request)).digest('hex');

    await db('tool_invocations').where({ id: 'invocation' }).update({ functionName: 'web_search', status: 'running' });

    const reservation = await repository.reserve({ ...input(), operation: 'web_search', canonicalSearchRequest: request, requestHash: fingerprint });

    assert.equal(await repository.getAcceptedSearchRequest(scope, 'invocation'), null);

    const dispatched = await repository.markDispatched(scope, 'invocation', reservation.claimVersion!);

    assert.equal(await repository.accept(scope, 'invocation', dispatched!, [],
      { results: [], searchConstraints: { language: 'en', filterByLanguage: false } }), true);
    assert.equal(await repository.getAcceptedSearchRequest(scope, 'invocation'), null);
    await db('tool_invocations').where({ id: 'invocation' }).update({ status: 'completed' });

    assert.deepEqual(await repository.getAcceptedSearchRequest(scope, 'invocation'), request);

    const first = await repository.getAcceptedSearchRequest(scope, 'invocation');

    (first!.includeDomains as string[]).push('untrusted.example');

    assert.deepEqual(await repository.getAcceptedSearchRequest(scope, 'invocation'), request);
    assert.deepEqual((await repository.listEvidenceObservations(scope, ['invocation']))[0].canonicalSearchRequest, request);
    await db('web_retrieval_operations').where({ toolInvocationId: 'invocation' }).update({ requestHash: 'f'.repeat(64) });

    assert.equal(await repository.getAcceptedSearchRequest(scope, 'invocation'), null);
    assert.equal((await repository.listEvidenceObservations(scope, ['invocation']))[0].canonicalSearchRequest, undefined);
    await db('web_retrieval_operations').where({ toolInvocationId: 'invocation' }).update({ requestHash: fingerprint });
    await db('tool_invocations').where({ id: 'invocation' }).update({ functionName: 'web_open' });

    assert.equal(await repository.getAcceptedSearchRequest(scope, 'invocation'), null);
    await db('tool_invocations').where({ id: 'invocation' }).update({ functionName: 'web_search' });

    for (const other of [{ ...scope, userId: 'other' }, { ...scope, conversationId: 'other' },
    { ...scope, runId: randomUUID() }, { ...scope, leaseOwnerId: 'missing-lease' }]) {
      assert.equal(await repository.getAcceptedSearchRequest(other, 'invocation'), null);
    }

    await db('runs').where({ id: scope.runId }).update({ cancelRequestedAt: new Date() });

    assert.equal(await repository.getAcceptedSearchRequest(scope, 'invocation'), null);
  });

  it('binds canonical serialization to admission before writing and rejects malformed or oversized stored parents', async () => {
    const request = parseWebSearchInput({ maxResults: 3, filterByLanguage: true, language: 'de', query: 'terms' });

    assert(!('basedOnInvocationId' in request));
    await assert.rejects(repository.reserve({ ...input(), operation: 'web_search', canonicalSearchRequest: request }), /fingerprint mismatch/);
    assert.equal(Number((await db('web_retrieval_operations').count({ count: '*' }).first())?.count), 0);

    const requestHash = createHash('sha256').update(JSON.stringify(request)).digest('hex');

    await db('tool_invocations').where({ id: 'invocation' }).update({ functionName: 'web_search', status: 'completed' });

    const reservation = await repository.reserve({ ...input(), operation: 'web_search', requestHash, canonicalSearchRequest: request });
    const dispatched = await repository.markDispatched(scope, 'invocation', reservation.claimVersion!);

    await repository.accept(scope, 'invocation', dispatched!, [], { results: [] });

    assert.deepEqual(await repository.getAcceptedSearchRequest(scope, 'invocation'), request);

    for (const encoded of ['{', JSON.stringify({ query: 'missing required effective settings' }), ' '.repeat(12_001)]) {
      await db('web_retrieval_operations').where({ toolInvocationId: 'invocation' }).update({ canonicalSearchRequest: encoded,
        requestHash: createHash('sha256').update(encoded).digest('hex') });
      assert.equal(await repository.getAcceptedSearchRequest(scope, 'invocation'), null);
    }
  });

  it('preserves nullable legacy operations across additive migration and never trusts returned constraints as parent authority', async () => {
    await db('tool_invocations').where({ id: 'invocation' }).update({ functionName: 'web_search', status: 'completed' });

    const reservation = await repository.reserve({ ...input(), operation: 'web_search' });
    const dispatched = await repository.markDispatched(scope, 'invocation', reservation.claimVersion!);

    await repository.accept(scope, 'invocation', dispatched!, [], { results: [], searchConstraints: { language: 'de', filterByLanguage: true } });
    await canonicalSearch(db);
    await rollbackCanonicalSearch(db);

    assert.equal(await repository.getAcceptedSearchRequest(scope, 'invocation'), null);
    assert.equal((await repository.listEvidenceObservations(scope, ['invocation'])).length, 1);
    assert.equal(await db.schema.hasColumn('web_retrieval_operations', 'canonicalSearchRequest'), true);
    await db('web_retrieval_operations').where({ toolInvocationId: 'invocation' }).update({ canonicalSearchRequest: '{"query":"forged"}' });

    assert.equal(await repository.getAcceptedSearchRequest(scope, 'invocation'), null);
  });

  it('rejects an accepted parent from another active Run even for the same owner and conversation', async () => {
    const other = { ...scope, runId: randomUUID() };

    await db('runs').insert({ id: other.runId, userId: other.userId, conversationId: other.conversationId, status: 'running' });
    await db('tool_invocations').insert({ id: 'foreign-search', runId: other.runId, conversationId: other.conversationId,
      status: 'completed', functionName: 'web_search' });

    const request = parseWebSearchInput({ query: 'foreign terms', language: 'de', filterByLanguage: true });

    assert(!('basedOnInvocationId' in request));

    const reservation = await repository.reserve({ scope: other, toolInvocationId: 'foreign-search', operation: 'web_search',
      canonicalSearchRequest: request, requestHash: createHash('sha256').update(JSON.stringify(request)).digest('hex') });
    const dispatched = await repository.markDispatched(other, 'foreign-search', reservation.claimVersion!);

    await repository.accept(other, 'foreign-search', dispatched!, [], { results: [] });

    assert.deepEqual(await repository.getAcceptedSearchRequest(other, 'foreign-search'), request);
    assert.equal(await repository.getAcceptedSearchRequest(scope, 'foreign-search'), null);
    await db('run_processing_leases').insert({ runId: other.runId, ownerId: 'current-worker', expiresAt: new Date(Date.now() + 60_000) });

    assert.equal(await repository.getAcceptedSearchRequest(other, 'foreign-search'), null);
    assert.deepEqual(await repository.getAcceptedSearchRequest({ ...other, leaseOwnerId: 'current-worker' }, 'foreign-search'), request);
    await db('run_processing_leases').where({ runId: other.runId }).update({ expiresAt: new Date(Date.now() - 1_000) });

    assert.equal(await repository.getAcceptedSearchRequest({ ...other, leaseOwnerId: 'current-worker' }, 'foreign-search'), null);
  });

  it('persists immutable exact local observations and exposes only completed authorized invocations', async () => {
    await acceptEvidence();

    const result = { sourceRef: 'capture', url: capture().url, observedKind: 'extracted_page', matches: [{ line: 1, text: 'Immutable evidence' }] };

    assert.equal(await repository.recordCaptureRead(scope, 'second', 'capture', result), true);
    assert.equal(await repository.recordCaptureRead(scope, 'second', 'capture', result), true);
    assert.equal(await repository.recordCaptureRead(scope, 'second', 'capture', { ...result, matches: [] }), false);
    assert.deepEqual(await repository.listEvidenceObservations(scope, ['second']), []);
    await db('tool_invocations').where({ id: 'second' }).update({ status: 'completed' });

    assert.deepEqual(await repository.listEvidenceObservations(scope, ['second']), [{ toolInvocationId: 'second', result }]);
    assert.deepEqual(await repository.listEvidenceObservations({ ...scope, userId: 'other' }, ['second']), []);
  });

  it('upgrades existing authorization-only reads additively and preserves observations on reader rollback', async () => {
    await acceptEvidence();
    await db.schema.alterTable('web_capture_reads', table => table.dropColumn('result'));
    await db('web_capture_reads').insert({ captureId: 'capture', toolInvocationId: 'second', runId: scope.runId });
    await readEvidence(db);

    assert.equal((await db('web_capture_reads').first()).result, null);

    const result = { sourceRef: 'capture', content: 'Actually shown' };

    assert.equal(await repository.recordCaptureRead(scope, 'second', 'capture', result), true);
    await rollbackReadEvidence(db);
    await readEvidence(db);

    assert.deepEqual(JSON.parse((await db('web_capture_reads').first()).result), result);
    assert.equal((await db('web_captures')).length, 1);
  });

  it('never assigns two different shown captures to one invocation while allowing ancestor authorization', async () => {
    await acceptEvidence();

    const secondCapture = { ...capture('other-capture'), toolInvocationId: 'second' };
    const reserved = await repository.reserve(input('second'));
    const version = await repository.markDispatched(scope, 'second', reserved.claimVersion!);

    assert.equal(await repository.accept(scope, 'second', version!, [secondCapture], {}), true);
    assert.equal(await repository.recordCaptureRead(scope, 'second', 'capture'), true);
    assert.equal(await repository.recordCaptureRead(scope, 'second', 'other-capture'), true);

    const result = { sourceRef: 'capture', content: 'Actually shown' };

    assert.equal(await repository.recordCaptureRead(scope, 'second', 'capture', result), true);
    assert.equal(await repository.recordCaptureRead(scope, 'second', 'other-capture', { ...result, sourceRef: 'other-capture' }), false);
    assert.equal(await repository.recordCaptureRead(scope, 'second', 'other-capture', result), false);
    assert.equal((await db('web_capture_reads').whereNotNull('result')).length, 1);
  });

  it('returns raw paid results rather than display summaries and fences evidence reads against cancellation or stale leases', async () => {
    const raw = { sourceRef: 'capture', url: capture().url, content: 'Raw observed bytes', observedKind: 'extracted_page', startLine: 1, endLine: 1 };
    const reserved = await repository.reserve(input());
    const version = await repository.markDispatched(scope, 'invocation', reserved.claimVersion!);

    assert.equal(await repository.accept(scope, 'invocation', version!, [capture()], raw), true);
    assert.deepEqual(await repository.listEvidenceObservations(scope, ['invocation']), []);
    await db('tool_invocations').where({ id: 'invocation' }).update({ status: 'completed' });

    assert.deepEqual(await repository.listEvidenceObservations(scope, ['invocation']), [{ toolInvocationId: 'invocation', result: raw }]);
    await db('run_processing_leases').insert({ runId: scope.runId, ownerId: 'new', expiresAt: new Date(Date.now() + 60_000) });

    assert.deepEqual(await repository.listEvidenceObservations({ ...scope, leaseOwnerId: 'old' }, ['invocation']), []);
    assert.equal(await repository.recordCaptureRead({ ...scope, leaseOwnerId: 'old' }, 'second', 'capture', { sourceRef: 'capture' }), false);

    const owned = { ...scope, leaseOwnerId: 'new' };

    assert.equal((await repository.listEvidenceObservations(owned, ['invocation'])).length, 1);
    await db('runs').where({ id: scope.runId }).update({ cancelRequestedAt: new Date() });

    assert.deepEqual(await repository.listEvidenceObservations(owned, ['invocation']), []);
    assert.equal(await repository.recordCaptureRead(owned, 'second', 'capture', { sourceRef: 'capture' }), false);
    assert.equal((await db('web_capture_reads')).length, 0);
  });

  it('accepts canonical historical observations only within the current owned conversation and rejects Run grafts', async () => {
    await acceptEvidence();
    await db('tool_invocations').where({ id: 'invocation' }).update({ status: 'completed' });

    const next = { ...scope, runId: '22222222-2222-4222-8222-222222222222' };

    await db('runs').insert({ id: next.runId, userId: next.userId, conversationId: next.conversationId, status: 'running' });

    assert.equal((await repository.listEvidenceObservations(next, ['invocation'])).length, 1);
    await db('runs').where({ id: scope.runId }).update({ userId: 'foreign' });

    assert.deepEqual(await repository.listEvidenceObservations(next, ['invocation']), []);
    await db('runs').where({ id: scope.runId }).update({ userId: scope.userId });
    await db('tool_invocations').where({ id: 'invocation' }).update({ runId: next.runId });

    assert.deepEqual(await repository.listEvidenceObservations(next, ['invocation']), []);
    await db('conversations').where({ id: scope.conversationId }).update({ userId: 'foreign' });

    assert.deepEqual(await repository.listEvidenceObservations(next, ['invocation']), []);
  });

  it('serializes concurrent conflicting local observations under the Run authority lock', async () => {
    await acceptEvidence();

    const results = await Promise.all(['first', 'changed'].map(content => repository.recordCaptureRead(scope, 'second', 'capture', { sourceRef: 'capture', content })));

    assert.equal(results.filter(Boolean).length, 1);
    assert.equal((await db('web_capture_reads').whereNotNull('result')).length, 1);
  });

  function dao(failRecall = false): KnexMessageDao {
    const logger = { info() {}, error() {} } as unknown as LoggerService;
    const media = { addReferences: async () => {}, replaceReferences: async () => {}, deleteReferences: async () => {} } as unknown as MediaReferenceRecorder;

    return new KnexMessageDao(logger, db, { markDirty: async () => { if (failRecall) throw new Error('fixture recall failure'); } }, media);
  }

  it('migrates old messages additively and preserves cited data on reader rollback', async () => {
    const old = await db('messages').where({ conversationId: 'legacy' }).first();

    assert.equal(old.webSources, null);
    await acceptEvidence();

    const saved = await dao().save(message());

    await down(db);
    await up(db);

    assert.equal((await dao().getMessage(saved.id!))?.webSources?.entries[0].sourceRef, 'capture');
    assert.equal((await db('web_capture_references')).length, 1);
  });

  it('admits only once, advances CAS, replays accepted output and isolates owners', async () => {
    const first = await repository.reserve(input());

    assert.equal((await repository.reserve(input())).status, 'unavailable');
    assert.equal(await repository.markDispatched({ ...scope, userId: 'other' }, 'invocation', first.claimVersion!), null);

    const version = await repository.markDispatched(scope, 'invocation', first.claimVersion!);

    assert.equal(await repository.accept(scope, 'invocation', first.claimVersion!, [capture()], {}), false);
    assert.equal(await repository.accept(scope, 'invocation', version!, [capture()], { exact: ['saved', 1] }), true);
    assert.deepEqual(await repository.reserve(input()), { status: 'accepted', result: { exact: ['saved', 1] } });
    assert.equal((await repository.reserve({ ...input(), requestHash: 'b'.repeat(64) })).status, 'unavailable');
    assert.equal(await repository.getCapture({ ...scope, userId: 'other' }, 'capture'), null);
    assert.deepEqual(await repository.listRunCaptures(scope), [capture()]);
  });

  it('preserves unknown cost estimates as null while retaining explicit zero estimates', async () => {
    await repository.reserve(input());
    await repository.reserve({ ...input('second'), estimatedCostUsd: 0 });

    assert.equal((await db('web_retrieval_attempts').where({ toolInvocationId: 'invocation' }).first()).estimatedCostUsd, null);
    assert.equal(Number((await db('web_retrieval_attempts').where({ toolInvocationId: 'second' }).first()).estimatedCostUsd), 0);
  });

  it('does not replay accepted evidence after cancellation or terminal completion', async () => {
    await acceptEvidence();
    await db('runs').where({ id: scope.runId }).update({ cancelRequestedAt: new Date() });

    assert.deepEqual(await repository.reserve(input()), { status: 'unavailable' });
    await db('runs').where({ id: scope.runId }).update({ cancelRequestedAt: null, status: 'completed' });

    assert.deepEqual(await repository.reserve(input()), { status: 'unavailable' });
    assert.equal((await db('web_retrieval_attempts')).length, 1);
  });

  it('retains expired evidence through an active Run and replays its accepted output without redispatch', async () => {
    await acceptEvidence();
    await db('web_captures').where({ id: 'capture' }).update({ expiresAt: new Date(0) });

    for (const status of ['queued', 'running']) {
      await db('runs').where({ id: scope.runId }).update({ status });

      assert.equal(await repository.pruneExpired(new Date(), 100), 0);
      assert.deepEqual(await repository.getCapture(scope, 'capture'), capture());
      assert.deepEqual(await repository.listRunCaptures(scope), [capture()]);
    }

    assert.deepEqual(await repository.reserve(input()), { status: 'accepted', result: { sourceRef: 'capture' } });
    assert.equal((await db('web_retrieval_attempts')).length, 1);
    await db('runs').where({ id: scope.runId }).update({ status: 'completed' });

    assert.equal(await repository.getCapture(scope, 'capture'), null);
    assert.equal(await repository.pruneExpired(new Date(), 100), 1);
  });

  it('retains expired evidence while another active Run depends on its recorded read', async () => {
    await acceptEvidence();

    const readerScope = { ...scope, runId: randomUUID() };

    await db('runs').insert({ id: readerScope.runId, userId: scope.userId, conversationId: scope.conversationId, status: 'running' });
    await db('tool_invocations').insert({ id: 'reader', runId: readerScope.runId, conversationId: scope.conversationId });

    assert.equal(await repository.recordCaptureRead(readerScope, 'reader', 'capture'), true);
    await db('runs').where({ id: scope.runId }).update({ status: 'completed' });
    await db('web_captures').where({ id: 'capture' }).update({ expiresAt: new Date(0) });

    assert.equal(await repository.pruneExpired(new Date(), 100), 0);
    assert.deepEqual(await repository.getCapture(readerScope, 'capture'), capture());
    assert.deepEqual(await repository.listRunCaptures(readerScope), [capture()]);
    await db('runs').where({ id: readerScope.runId }).update({ status: 'completed' });

    assert.equal(await repository.getCapture(readerScope, 'capture'), null);
    assert.equal(await repository.pruneExpired(new Date(), 100), 1);
  });

  it('refuses accepted replay with missing evidence without admitting another provider attempt', async () => {
    await acceptEvidence();
    await db('web_captures').where({ id: 'capture' }).delete();

    assert.equal(await repository.hasAcceptedRetrieval(scope), true);
    assert.deepEqual(await repository.reserve(input()), { status: 'unavailable' });
    assert.equal((await db('web_retrieval_operations').first()).status, 'accepted');
    assert.equal((await db('web_retrieval_attempts')).length, 1);
  });

  it('replays an accepted empty search without requiring nonexistent source handles', async () => {
    const search = { ...input(), operation: 'web_search' };
    const reserved = await repository.reserve(search);
    const version = await repository.markDispatched(scope, 'invocation', reserved.claimVersion!);

    assert.equal(await repository.accept(scope, 'invocation', version!, [], { results: [] }), true);

    assert.deepEqual(await repository.reserve(search), { status: 'accepted', result: { results: [] } });
    assert.equal(await repository.hasAcceptedRetrieval(scope), true);
    assert.equal((await db('web_retrieval_attempts')).length, 1);
  });

  it('detects durable accepted retrieval only for its authorized owner, conversation and Run', async () => {
    assert.equal(await repository.hasAcceptedRetrieval(scope), false);
    await repository.reserve(input());

    assert.equal(await repository.hasAcceptedRetrieval(scope), false);

    const operation = await db('web_retrieval_operations').first();
    const version = await repository.markDispatched(scope, 'invocation', operation.claimVersion);

    assert.equal(await repository.hasAcceptedRetrieval(scope), false);
    assert.equal(await repository.accept(scope, 'invocation', version!, [capture()], { sourceRef: 'capture' }), true);
    await db('web_captures').where({ id: 'capture' }).delete();

    assert.equal(await repository.hasAcceptedRetrieval(scope), true);
    assert.equal(await repository.hasAcceptedRetrieval({ ...scope, userId: 'other' }), false);
    assert.equal(await repository.hasAcceptedRetrieval({ ...scope, conversationId: 'other' }), false);
    assert.equal(await repository.hasAcceptedRetrieval({ ...scope, runId: randomUUID() }), false);
    await db('conversations').where({ id: scope.conversationId }).update({ userId: 'other' });

    assert.equal(await repository.hasAcceptedRetrieval(scope), false);
    assert.equal((await db('web_retrieval_attempts')).length, 1);
  });

  it('requires every search result source handle before replaying accepted evidence', async () => {
    const search = { ...input(), operation: 'web_search' };
    const reserved = await repository.reserve(search);
    const version = await repository.markDispatched(scope, 'invocation', reserved.claimVersion!);
    const result = { results: [{ sourceRef: 'capture' }, { sourceRef: 'other-capture' }] };

    assert.equal(await repository.accept(scope, 'invocation', version!, [capture(), capture('other-capture')], result), true);
    assert.equal(await repository.hasAcceptedRetrieval(scope), true);
    assert.deepEqual(await repository.reserve(search), { status: 'accepted', result });
    await db('web_captures').where({ id: 'other-capture' }).delete();

    assert.deepEqual(await repository.reserve(search), { status: 'unavailable' });
    assert.equal((await db('web_retrieval_attempts')).length, 1);
  });

  it('rounds reservations up to database precision and never admits an estimate under an unrepresentable cap', async () => {
    assert.equal((await repository.reserve({ ...input(), estimatedCostUsd: 0.000000001, maxEstimatedCostUsd: 0.000000001 })).status, 'budget_exceeded');
    assert.equal((await repository.reserve({ ...input(), estimatedCostUsd: 0.000000001, maxEstimatedCostUsd: 0.00000001 })).status, 'reserved');
    assert.equal(Number((await db('web_retrieval_attempts').first()).estimatedCostUsd), 0.00000001);
    assert.equal((await repository.reserve({ ...input('second'), estimatedCostUsd: 0.000000001, maxEstimatedCostUsd: 0.00000001 })).status, 'budget_exceeded');
  });

  it('compares exact decimal reservations without binary sum drift and refuses unknown spend under a cap', async () => {
    assert.equal((await repository.reserve({ ...input(), estimatedCostUsd: 0.1, maxEstimatedCostUsd: 0.3 })).status, 'reserved');
    assert.equal((await repository.reserve({ ...input('second'), estimatedCostUsd: 0.2, maxEstimatedCostUsd: 0.3 })).status, 'reserved');
    await db('web_retrieval_attempts').where({ toolInvocationId: 'invocation' }).update({ estimatedCostUsd: null });
    await db('tool_invocations').insert({ id: 'third', runId: scope.runId, conversationId: scope.conversationId });

    assert.equal((await repository.reserve({ ...input('third'), estimatedCostUsd: 0, maxEstimatedCostUsd: 1 })).status, 'budget_exceeded');
  });

  it('rejects dispatch and acceptance after durable cancellation', async () => {
    const first = await repository.reserve(input());
    const version = await repository.markDispatched(scope, 'invocation', first.claimVersion!);

    await db('runs').update({ cancelRequestedAt: new Date() });

    assert.equal(await repository.accept(scope, 'invocation', version!, [capture()], {}), false);
    assert.equal((await repository.reserve(input('second'))).status, 'unavailable');
    assert.equal(await repository.fail(scope, 'invocation', version!, 'outcome_unknown'), true);
    assert.equal((await db('web_captures')).length, 0);
  });

  it('never blindly redispatches uncertain attempts and charges fallback admissions to shared caps', async () => {
    const first = await repository.reserve({ ...input(), estimatedCostUsd: 0.1 });
    const version = await repository.markDispatched(scope, 'invocation', first.claimVersion!);

    await repository.fail(scope, 'invocation', version!, 'outcome_unknown', true);

    assert.equal(await repository.hasAcceptedRetrieval(scope), false);
    assert.equal((await repository.reserve({ ...input(), attemptOrdinal: 2, provider: 'firecrawl' })).status, 'unavailable');
    assert.equal((await repository.reserve({ ...input('second'), maxProviderCalls: 1 })).status, 'budget_exceeded');
    assert.equal((await repository.reserve({ ...input('second'), estimatedCostUsd: 0.2, maxEstimatedCostUsd: 0.25 })).status, 'budget_exceeded');
  });

  it('allows one definite eligible fallback and never admits a third paid attempt', async () => {
    const first = await repository.reserve(input());
    const version = await repository.markDispatched(scope, 'invocation', first.claimVersion!);

    await repository.fail(scope, 'invocation', version!, 'failed', true);

    assert.equal(await repository.hasAcceptedRetrieval(scope), false);
    assert.equal((await repository.reserve(input())).status, 'fallback_ready');

    const fallback = { ...input(), attemptOrdinal: 2 as const, provider: 'firecrawl' as const };

    assert.equal((await repository.reserve({ ...fallback, maxProviderCalls: 1 })).status, 'budget_exceeded');

    const reserved = await repository.reserve(fallback);

    assert.equal(reserved.status, 'reserved');

    const dispatched = await repository.markDispatched(scope, 'invocation', reserved.claimVersion!);

    assert.equal(await repository.accept(scope, 'invocation', version!, [capture()], {}), false);
    assert.equal(await repository.accept(scope, 'invocation', dispatched!, [{ ...capture(), provider: 'firecrawl' }], { fallback: true }), true);
    assert.deepEqual(await repository.reserve(input()), { status: 'accepted', result: { fallback: true } });
    assert.equal((await db('web_retrieval_attempts')).length, 2);
  });

  it('rejects old lease owners, absent authority and expired leases before dispatch or acceptance', async () => {
    const leased = { ...scope, leaseOwnerId: 'execution-one' };

    await db('run_processing_leases').insert({ runId: scope.runId, ownerId: leased.leaseOwnerId, expiresAt: new Date(Date.now() + 60_000) });

    assert.equal((await repository.reserve(input())).status, 'unavailable');

    const first = await repository.reserve({ ...input(), scope: leased });

    assert.equal(first.status, 'reserved');
    await db('run_processing_leases').update({ ownerId: 'execution-two' });

    assert.equal(await repository.markDispatched(leased, 'invocation', first.claimVersion!), null);

    const replacement = { ...leased, leaseOwnerId: 'execution-two' };
    const version = await repository.markDispatched(replacement, 'invocation', first.claimVersion!);

    assert.notEqual(version, null);
    assert.equal(await repository.accept(leased, 'invocation', version!, [capture()], {}), false);
    await db('run_processing_leases').update({ expiresAt: new Date(0) });

    assert.equal(await repository.accept(replacement, 'invocation', version!, [capture()], {}), false);
    assert.equal((await db('web_captures')).length, 0);
  });

  it('records earlier evidence reads in the current authorized Run without a paid admission', async () => {
    await acceptEvidence();

    const nextScope = { ...scope, runId: randomUUID() };

    await db('runs').insert({ id: nextScope.runId, userId: scope.userId, conversationId: scope.conversationId, status: 'running' });
    await db('tool_invocations').insert({ id: 'local-read', runId: nextScope.runId, conversationId: scope.conversationId });

    assert.deepEqual(await repository.listRunCaptures(nextScope), []);
    assert.equal(await repository.recordCaptureRead({ ...nextScope, userId: 'other' }, 'local-read', 'capture'), false);
    assert.equal(await repository.recordCaptureRead(nextScope, 'local-read', 'capture'), true);
    assert.equal(await repository.recordCaptureRead(nextScope, 'local-read', 'capture'), true);
    assert.deepEqual(await repository.listRunCaptures(nextScope), [capture()]);
    assert.equal((await db('web_retrieval_attempts')).length, 1);
  });

  it('rolls acceptance back on forged capture ownership and prevents deleted scopes from reappearing', async () => {
    const reserved = await repository.reserve(input());
    const version = await repository.markDispatched(scope, 'invocation', reserved.claimVersion!);

    await assert.rejects(repository.accept(scope, 'invocation', version!, [{ ...capture(), scope: { ...scope, userId: 'other' } }], {}));
    assert.equal((await db('web_retrieval_operations').first()).status, 'dispatched');
    await db('conversations').where({ id: scope.conversationId }).delete();

    assert.equal(await repository.accept(scope, 'invocation', version!, [capture()], {}), false);
  });

  it('saves exact immutable sources and pins atomically; failed source validation saves nothing', async () => {
    await acceptEvidence();

    const saved = await dao().save(message());

    assert.deepEqual((await dao().getMessage(saved.id!))?.webSources, saved.webSources);
    assert.deepEqual((await dao().getMessages(scope.conversationId))[0].webSources, saved.webSources);
    assert.equal((await db('web_capture_references')).length, 1);

    const forged = message();

    forged.webSources!.entries[0].url = 'https://forged.example/';

    await assert.rejects(dao().save(forged));
    await assert.rejects(dao(true).save(message()));
    assert.equal((await db('messages').where({ conversationId: scope.conversationId })).length, 1);
    assert.equal((await db('web_capture_references')).length, 1);

    const edited = await dao().updateContent(saved.id!, [{ type: 'text', text: 'Edited answer' }]);

    assert.deepEqual(edited?.webSources, saved.webSources);
  });

  it('round-trips recorded icons through captures and history and rejects forged decoration atomically', async () => {
    const value = { ...capture(), faviconUrl: 'https://example.com/favicon.ico' };

    await acceptEvidence(value);

    assert.equal((await repository.getCapture(scope, value.id))?.faviconUrl, value.faviconUrl);

    const saved = await dao().save(message(value));

    assert.deepEqual((await dao().getMessage(saved.id!))?.webSources, saved.webSources);
    assert.deepEqual((await dao().getMessages(scope.conversationId))[0].webSources, saved.webSources);

    const forged = message(value);

    forged.webSources!.entries[0].faviconUrl = 'https://unrecorded.example/icon';

    await assert.rejects(dao().save(forged));

    const omitted = message(value);

    delete omitted.webSources!.entries[0].faviconUrl;

    await assert.rejects(dao().save(omitted));
    assert.equal((await db('messages').where({ conversationId: scope.conversationId })).length, 1);
    assert.equal((await db('web_capture_references')).length, 1);
  });

  it('retains pinned expired evidence, prunes unpinned data, and cascades message deletion pins', async () => {
    await acceptEvidence();

    const saved = await dao().save(message());

    await db('web_captures').where({ id: 'capture' }).update({ expiresAt: new Date(0) });

    assert.equal(await repository.pruneExpired(new Date(), 100), 0);
    assert.deepEqual(await repository.getCapture(scope, 'capture'), capture());
    assert.equal(await repository.recordCaptureRead(scope, 'second', 'capture'), true);
    assert.equal((await dao().getMessage(saved.id!))?.webSources?.entries[0].url, capture().url);
    await db('runs').where({ id: scope.runId }).update({ status: 'completed' });
    await dao().deleteMessages(scope.conversationId);

    assert.equal((await db('web_capture_references')).length, 0);
    assert.equal(await repository.getCapture(scope, 'capture'), null);
    assert.equal(await repository.recordCaptureRead(scope, 'second', 'capture'), false);
    assert.equal(await repository.pruneExpired(new Date(), 100), 1);
  });

  it('reopens a pinned expired capture after its Run is pruned and reviews the fresh local observation without provider calls', async () => {
    await acceptEvidence({ ...capture(), expiresAt: '1970-01-01T00:00:00.000Z' });

    const saved = await dao().save(message());

    await db('runs').where({ id: scope.runId }).delete();

    assert.equal((await db('tool_invocations')).length, 0);
    assert.equal((await db('web_retrieval_operations')).length, 0);
    assert.equal(await repository.pruneExpired(new Date(), 100), 0);

    const nextScope = { ...scope, runId: randomUUID() };

    await db('runs').insert({ id: nextScope.runId, userId: scope.userId, conversationId: scope.conversationId, status: 'running' });
    await db('tool_invocations').insert({ id: 'local-read', runId: nextScope.runId, conversationId: scope.conversationId, functionName: 'web_open', status: 'running' });

    const config = sinon.createStubInstance(ConfigService);

    config.getOptionalBoolean.withArgs('tools.capabilities.web.enabled').returns(true);

    const snapshots = sinon.createStubInstance(RunExecutionSnapshotRepositoryImpl);

    snapshots.getByRunId.resolves({ runId: nextScope.runId, createdAt: new Date(), updatedAt: new Date(), input: {
        ...nextScope, triggerMessageId: randomUUID(), model: 'test/model', instructions: '', trimmedMessageHistory: [saved],
        webRetrievalPolicy: { enabled: true, firecrawlFallbackEnabled: false, retentionDays: 30 },
      } });

    const invocations = sinon.createStubInstance(ToolInvocationRepositoryImpl);

    invocations.getByRunId.resolves([]);

    const provider = { search: sinon.stub().rejects(new Error('Unexpected paid search')), extract: sinon.stub().rejects(new Error('Unexpected paid extraction')) };
    const service = new WebRetrievalService(config, repository, snapshots, dao(), provider, provider, provider, invocations);
    const answer = `[Source](${capture().url})`;

    await assert.rejects(service.prepareFinalCandidateReview(nextScope, answer, [saved.id!]), /web_authority_unavailable/);

    const opened = await service.open({ sourceRef: 'capture' }, { userId: nextScope.userId, runId: nextScope.runId,
      conversation: { id: nextScope.conversationId }, invocation: { toolInvocationId: 'local-read', functionName: 'web_open', providerToolCallId: 'call' } });

    assert.equal((opened as { content: string }).content, capture().content);
    await db('tool_invocations').where({ id: 'local-read' }).update({ status: 'completed' });
    invocations.getByRunId.resolves([{ id: 'local-read', runId: nextScope.runId, conversationId: scope.conversationId,
      toolId: 'web', functionName: 'web_open', status: 'completed', createdAt: new Date(), updatedAt: new Date() }]);

    const review = await service.prepareFinalCandidateReview(nextScope, answer, [saved.id!]);

    assert.equal(review?.evidence[0].content, capture().content);
    assert.equal(review?.continuationAllowed, true);
    assert.equal((await db('web_retrieval_attempts')).length, 0);
    sinon.assert.notCalled(provider.search);
    sinon.assert.notCalled(provider.extract);
  });

  it('serializes concurrent paid admissions against the shared Run cap', async () => {
    const reservations = await Promise.all([
      repository.reserve({ ...input(), maxProviderCalls: 1 }),
      repository.reserve({ ...input('second'), maxProviderCalls: 1 }),
    ]);

    assert.deepEqual(reservations.map(result => result.status).sort(), ['budget_exceeded', 'reserved']);
    assert.equal((await db('web_retrieval_attempts')).length, 1);
  });

  it('rejects acceptance that waits behind a committed cancellation Run lock', async function () {
    if (db.client.config.client !== 'pg') this.skip();

    const reserved = await repository.reserve(input());
    const version = await repository.markDispatched(scope, 'invocation', reserved.claimVersion!);
    const cancellation = await db.transaction();

    try {
      await cancellation('runs').where({ id: scope.runId }).forUpdate().first();
      await cancellation('runs').where({ id: scope.runId }).update({ cancelRequestedAt: new Date() });

      let settled = false;
      const acceptance = repository.accept(scope, 'invocation', version!, [capture()], {}).finally(() => { settled = true; });

      await new Promise(resolve => setTimeout(resolve, 50));

      assert.equal(settled, false);
      await cancellation.commit();

      assert.equal(await acceptance, false);
      assert.equal((await db('web_captures')).length, 0);
    } finally {
      if (!cancellation.isCompleted()) await cancellation.rollback();
    }
  });

  it('rejects acceptance that waits behind lease takeover authority', async function () {
    if (db.client.config.client !== 'pg') this.skip();

    const leased = { ...scope, leaseOwnerId: 'previous-execution' };

    await db('run_processing_leases').insert({ runId: scope.runId, ownerId: leased.leaseOwnerId, expiresAt: new Date(Date.now() + 60_000) });

    const reserved = await repository.reserve({ ...input(), scope: leased });
    const version = await repository.markDispatched(leased, 'invocation', reserved.claimVersion!);
    const takeover = await db.transaction();

    try {
      await takeover('run_processing_leases').where({ runId: scope.runId }).update({ ownerId: 'replacement-execution' });

      let settled = false;
      const acceptance = repository.accept(leased, 'invocation', version!, [capture()], {}).finally(() => { settled = true; });

      await new Promise(resolve => setTimeout(resolve, 50));

      assert.equal(settled, false);
      await takeover.commit();

      assert.equal(await acceptance, false);
      assert.equal((await db('web_captures')).length, 0);
    } finally {
      if (!takeover.isCompleted()) await takeover.rollback();
    }
  });

  it('waits for fenced Run mutation authority without holding the Run lock in reverse order', async function () {
    if (db.client.config.client !== 'pg') this.skip();

    const leased = { ...scope, leaseOwnerId: 'execution' };

    await db('run_processing_leases').insert({ runId: scope.runId, ownerId: leased.leaseOwnerId, expiresAt: new Date(Date.now() + 60_000) });

    const mutation = await db.transaction();
    let reservation: Promise<unknown> | undefined;

    try {
      await mutation('run_processing_leases').where({ runId: scope.runId }).forUpdate().first();
      reservation = repository.reserve({ ...input(), scope: leased });

      const observedReservation = reservation.catch(error => error);

      await new Promise(resolve => setTimeout(resolve, 50));
      // A retrieval must not hold this row while waiting on our lease lock.
      await mutation.raw("SET LOCAL lock_timeout = '1s'");
      await mutation('runs').where({ id: scope.runId }).update({ cancelRequestedAt: new Date() });
      await mutation.commit();

      assert.deepEqual(await observedReservation, { status: 'unavailable' });
      assert.equal((await db('web_retrieval_attempts')).length, 0);
    } finally {
      if (!mutation.isCompleted()) await mutation.rollback();

      await reservation?.catch(() => undefined);
    }
  });

  it('skips capture cleanup while an answer transaction attaches its immutable source pin', async function () {
    if (db.client.config.client !== 'pg') this.skip();

    await acceptEvidence();
    await db('runs').where({ id: scope.runId }).update({ status: 'completed' });

    const answer = message();
    const attachment = await db.transaction();

    try {
      await attachment('messages').insert({ id: answer.id, role: answer.role, content: JSON.stringify(answer.content), conversationId: answer.conversationId });
      await new KnexWebCaptureReferenceRecorder().addReferences(attachment, answer, answer.id!);

      assert.equal(await repository.pruneExpired(new Date('2100-01-01'), 100), 0);
      await attachment.commit();

      assert.equal(await repository.pruneExpired(new Date('2100-01-01'), 100), 0);
      assert.equal((await db('web_capture_references')).length, 1);
    } finally {
      if (!attachment.isCompleted()) await attachment.rollback();
    }
  });

  it('rolls the answer back when capture deletion wins the attachment race', async function () {
    if (db.client.config.client !== 'pg') this.skip();

    await acceptEvidence();

    const cleanup = await db.transaction();

    try {
      await cleanup('web_captures').where({ id: 'capture' }).delete();

      const answer = message();
      const saving = assert.rejects(dao().save(answer));

      await new Promise(resolve => setTimeout(resolve, 50));
      await cleanup.commit();
      await saving;

      assert.equal(await dao().getMessage(answer.id!), null);
      assert.equal((await db('web_capture_references')).length, 0);
    } finally {
      if (!cleanup.isCompleted()) await cleanup.rollback();
    }
  });
});
