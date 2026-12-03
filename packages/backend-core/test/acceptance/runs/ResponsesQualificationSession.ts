import assert from 'node:assert/strict';
import createKnex, { type Knex } from 'knex';
import { DurableRunExecutionSessionFactory } from '../../../build/src/core/application/services/runs/DurableRunExecutionSessionFactory.js';
import { KnexRunContinuationRepository } from '../../../build/src/core/infrastructure/persistence/repositories/runs/KnexRunContinuationRepository.js';
import { AesGcmRunApprovalContinuationProtector } from '../../../build/src/core/infrastructure/services/runs/approval/AesGcmRunApprovalContinuationProtector.js';
import type { MediaReferenceRecorder } from '../../../build/src/core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';
import type { RunApprovalService } from '../../../build/src/core/domain/services/runs/RunApprovalService.js';
import type { ContentMediaService } from '../../../build/src/core/domain/ports/services/media/ContentMediaService.js';

/** Isolated text-only storage fixture; all continuation/session logic is production code. */
export async function openResponsesQualificationSession(file: string, runId: string, ownerId: string, key: string,
  leaseDurationMs = 20 * 60_000) {
  assert(Number.isSafeInteger(leaseDurationMs) && leaseDurationMs > 0, 'Use a positive bounded test lease duration');
  const db = createKnex({ client: 'better-sqlite3', connection: { filename: file }, useNullAsDefault: true });
  try {
    if (!await db.schema.hasTable('runs')) await initialize(db, runId);
    await db('run_processing_leases').where({ runId }).delete();
    await db('run_processing_leases').insert({ runId, ownerId, expiresAt: new Date(Date.now() + leaseDurationMs) });
    const references: MediaReferenceRecorder = {
      addReferences: () => Promise.resolve(),
      replaceReferences: () => Promise.resolve(),
      deleteReferences: () => Promise.resolve(),
      deleteReferencesForOwners: () => Promise.resolve(),
    };
    const repository = new KnexRunContinuationRepository(db, references);
    // No approvals or binary media occur in this focused adapter qualification.
    const approvals = { getActiveCheckpointForRun: () => Promise.resolve(null) } as unknown as RunApprovalService;
    const media = {
      storeStructuredMedia: (value: unknown) => Promise.resolve(value),
      resolveStructuredMedia: (value: unknown) => Promise.resolve(value),
    } as unknown as ContentMediaService;
    const protector = new AesGcmRunApprovalContinuationProtector({ getOptionalString: () => key } as never);
    return { db, repository, factory: new DurableRunExecutionSessionFactory(repository, approvals, protector, media) };
  } catch (error) {
    await db.destroy();
    throw error;
  }
}

async function initialize(db: Knex, runId: string): Promise<void> {
  assert(await db.schema.hasTable('runs') === false);
  await db.schema.createTable('runs', table => {
    table.uuid('id').primary();
    table.string('status').notNullable();
    table.timestamp('cancelRequestedAt');
  });
  await db.schema.createTable('run_processing_leases', table => {
    table.uuid('runId').primary();
    table.string('ownerId').notNullable();
    table.timestamp('expiresAt').notNullable();
  });
  await db.schema.createTable('run_continuations', table => {
    table.uuid('runId').primary();
    table.integer('revision').notNullable();
    table.json('state').notNullable();
    table.timestamp('updatedAt').notNullable();
  });
  await db('runs').insert({ id: runId, status: 'running' });
}
