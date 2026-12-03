import type { Knex } from 'knex';
import { replaceSqliteOwnerConstraint } from './20260907000100_add_image_edit_operations.js';

const previousOwners = [
  'message',
  'run_snapshot',
  'run_event',
  'run_approval',
  'tool_invocation',
  'connected_device_event',
  'workspace_run',
  'image_edit',
  'voice_recording',
];

async function setOwners(knex: Knex, owners: string[]): Promise<void> {
  if (knex.client.config.client === 'pg') {
    await knex.raw('ALTER TABLE media_references DROP CONSTRAINT IF EXISTS "media_references_ownerType_check"');
    const constraint = knex.raw('ALTER TABLE media_references ADD CONSTRAINT "media_references_ownerType_check" '
      + `CHECK ("ownerType" IN (${owners.map(() => '?').join(', ')}))`, owners);
    // PostgreSQL utility statements need escaped literals rather than bind parameters.
    await knex.raw(constraint.toQuery());
  } else {
    // SQLite cannot replace its inline enum CHECK through column.alter().
    await replaceSqliteOwnerConstraint(knex, owners);
  }
}

export async function up(knex: Knex): Promise<void> {
  await knex.transaction(trx => setOwners(trx, [...previousOwners, 'run_continuation']));
}

export async function down(knex: Knex): Promise<void> {
  await knex.transaction(async trx => {
    if (trx.client.config.client === 'pg') {
      await trx.raw('LOCK TABLE media_references IN ACCESS EXCLUSIVE MODE');
    }

    const retained = await trx('media_references').where({ ownerType: 'run_continuation' }).first('mediaId');
    if (retained) {
      throw new Error('Cannot remove continuation media ownership while retained references exist.');
    }

    await setOwners(trx, previousOwners);
  });
}
