import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import {
  up,
  down,
} from '../migrations/scheduled_tasks/20260815001200_create_bot_delivery_routed_invocations.js';

describe('bot delivery routed invocation migration', () => {
  let database: Knex;

  beforeEach(() => {
    database = createKnex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
  });

  afterEach(async () => database.destroy());

  it('creates durable idempotency and ownership metadata', async () => {
    await up(database);

    expect(Object.keys(await database('bot_delivery_routed_invocations').columnInfo())).to.have.members([
      'invocationId',
      'targetId',
      'action',
      'idempotencyKey',
      'requestHash',
      'resultHash',
      'ownerGeneration',
      'status',
      'sanitizedErrorCode',
      'deadlineAt',
      'completedAt',
      'createdAt',
      'updatedAt',
    ]);
    const indexes: Array<{ name: string }> = await database.raw(
      "PRAGMA index_list('bot_delivery_routed_invocations')",
    );
    expect(indexes.some(index => index.name.includes('idempotencyKey'))).to.equal(true);
  });

  it('rolls back cleanly', async () => {
    await up(database);
    await down(database);
    expect(await database.schema.hasTable('bot_delivery_routed_invocations')).to.equal(false);
  });
});
