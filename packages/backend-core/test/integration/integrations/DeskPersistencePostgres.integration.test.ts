import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import createKnex, { type Knex } from 'knex';
import type { ConfigService } from '@gaia-framework/config';
import { AppError } from '../../../src/shared/types/errorTypes.js';
import type { DeskItem } from '../../../src/modules/integrations/domain/models/Desk.js';
import { operationKey, recoverDeskItem } from '../../../src/modules/integrations/application/services/desk/DeskRecovery.js';
import { KnexDeskRepository } from '../../../src/modules/integrations/infrastructure/persistence/repositories/KnexDeskRepository.js';
import { up as createOperations } from '../../../src/modules/integrations/infrastructure/persistence/db/knex/migrations/google_integrations/20261023000300_create_external_operations.js';
import { up as createDesk, down as removeDesk } from '../../../src/modules/integrations/infrastructure/persistence/db/knex/migrations/google_integrations/20261219000100_create_integration_desk.js';
import { up as addProposals, down as removeProposals } from '../../../src/modules/integrations/infrastructure/persistence/db/knex/migrations/google_integrations/20261219000200_desk_proposals.js';

const suite = process.env.GAIA_RUN_POSTGRES_DESK_TESTS === 'true' ? describe : describe.skip;

function pending(): DeskItem {
  return {
    id: randomUUID(), digest: randomBytes(32).toString('hex'), revision: 1, status: 'pending',
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString(),
    input: { provider: 'google', providerAccountId: 'account', kind: 'send', title: 'Test subject', body: 'Private message', to: ['owner@example.invalid'] },
    details: ['Send from fixture'],
  };
}

suite('PostgreSQL Desk isolation and recovery', function () {
  this.timeout(30_000);
  const schema = 'desk_test_' + randomUUID().replaceAll('-', '');
  const key = randomBytes(32).toString('hex');
  const config = { getString: () => key } as unknown as ConfigService;
  let admin: Knex;
  let db: Knex;
  let replica: Knex;
  let first: KnexDeskRepository;
  let second: KnexDeskRepository;

  before(async () => {
    const connection = process.env.POSTGRES_INTEGRATION_DATABASE_URL;
    assert.ok(connection, 'Set POSTGRES_INTEGRATION_DATABASE_URL to a disposable test database.');
    const settings = { client: 'pg', connection, pool: { min: 0, max: 4 } };
    admin = createKnex(settings);
    await admin.raw('CREATE SCHEMA ??', [schema]);
    db = createKnex({ ...settings, searchPath: [schema] });
    replica = createKnex({ ...settings, searchPath: [schema] });
    await db.schema.createTable('users', table => { table.string('id').primary(); });
    await db('users').insert([{ id: 'owner' }, { id: 'other' }]);
    await createOperations(db);
    await createDesk(db);
    await addProposals(db);
    first = new KnexDeskRepository(db, config);
    second = new KnexDeskRepository(replica, config);
  });

  after(async () => {
    await db?.destroy();
    await replica?.destroy();
    if (!admin) return;
    try {
      await admin.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schema]);
    } finally {
      await admin.destroy();
    }
  });

  it('deduplicates simultaneous voice proposals by owner across two connection pools', async () => {
    const proposal = randomBytes(32).toString('hex');
    const attempts = await Promise.all(Array.from({ length: 16 }, (_, index) =>
      (index % 2 ? first : second).propose('owner', pending(), proposal)));
    const id = attempts[0].id;
    assert.equal(new Set(attempts.map(row => row.id)).size, 1);
    assert.equal(await second.get('other', id), undefined);
    assert.notEqual((await second.propose('other', pending(), proposal)).id, id);
    const row = await db('integration_desk').where({ id }).first('payload');
    assert.doesNotMatch(row.payload, /Private message|owner@example/);
  });

  it('allows one winner when approval and cancellation race on different devices', async () => {
    const item = pending();
    await first.save('owner', item);
    const results = await Promise.allSettled([
      first.save('owner', { ...item, status: 'dispatching' }, item),
      second.save('owner', { ...item, status: 'cancelled' }, item),
    ]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    const rejected = results.find(result => result.status === 'rejected');
    assert.ok(rejected?.reason instanceof AppError && rejected.reason.statusCode === 409);
  });

  it('rejects expired claims and revisions but accepts receipts after the approval deadline', async () => {
    const original = pending();
    const expired = { ...original, expiresAt: new Date(0).toISOString() };
    await first.save('owner', expired);
    await assert.rejects(second.save('owner', { ...original, revision: 2 }, original), { statusCode: 409 });
    await assert.rejects(second.save('owner', { ...original, status: 'dispatching' }, original), { statusCode: 409 });
    assert.equal((await first.get('owner', original.id))?.status, 'pending');

    const dispatched = { ...pending(), expiresAt: expired.expiresAt, status: 'dispatching' as const };
    await first.save('owner', dispatched);
    await second.save('owner', { ...dispatched, status: 'completed', expiresAt: original.expiresAt }, dispatched);
    assert.equal((await first.get('owner', dispatched.id))?.status, 'completed');
  });

  it('reconstructs only the exact ledger receipt and never replays an unconfirmed operation', async () => {
    for (const confirmed of [true, false]) {
      const item = { ...pending(), status: 'dispatching' as const };
      await first.save('owner', item);
      await db('integration_desk').where({ id: item.id }).update({ updatedAt: new Date(0).toISOString() });
      await db('integration_external_operations').insert({
        userId: 'owner', operationKey: operationKey(item, 0), operation: 'desk.send',
        provider: 'google', providerAccountId: confirmed ? 'account' : 'different',
        digest: item.digest, status: 'succeeded',
      });
      const readers = await Promise.all([first, second].map(store => recoverDeskItem(store, 'owner', item)));
      for (const receipt of readers) assert.equal(receipt.status, confirmed ? 'completed' : 'unknown');

      // A reader captured the claim before another reader committed its receipt.
      const lateReader = await recoverDeskItem(second, 'owner', item);
      assert.deepEqual(lateReader, readers[0]);
      assert.equal((await db('integration_external_operations').where({ digest: item.digest })).length, 1);
    }
  });

  it('recovers only the confirmed draft revision for the correct owner after a worker restart', async () => {
    const item = pending();
    item.input.kind = 'draft';
    item.status = 'dispatching';
    await first.save('owner', item);
    await db('integration_desk').where({ id: item.id }).update({ updatedAt: new Date(0).toISOString() });
    const message = 'Draft saved to mailbox · ID: mailbox-1 · Revision: ' + randomBytes(32).toString('hex');
    const receipt = {
      operationKey: operationKey(item, 0), operation: 'desk.draft', provider: 'google',
      providerAccountId: 'account', digest: item.digest, status: 'succeeded',
    };
    await db('integration_external_operations').insert([
      { ...receipt, userId: 'owner', result: JSON.stringify({ message }) },
      { ...receipt, userId: 'other', result: JSON.stringify({ message: message.replace('mailbox-1', 'mailbox-2') }) },
    ]);

    const recovered = await recoverDeskItem(second, 'owner', item);
    assert.equal(recovered.status, 'completed');
    assert.equal(recovered.result, message);
    assert.equal((await first.get('owner', item.id))?.result, message);
  });

  it('preserves encrypted records across a proposal schema rollback and re-upgrade', async () => {
    const item = pending();
    await first.save('owner', item);
    await removeProposals(db);
    await addProposals(db);
    assert.deepEqual(await second.get('owner', item.id), item);
    await removeProposals(db);
    await removeDesk(db);
    assert.equal(await db.schema.hasTable('integration_desk'), false);
  });
});
