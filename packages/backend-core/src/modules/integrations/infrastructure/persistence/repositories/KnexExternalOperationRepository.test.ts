import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import { KnexExternalOperationRepository } from './KnexExternalOperationRepository.js';
import { up, down } from '../db/knex/migrations/google_integrations/20261023000300_create_external_operations.js';

describe('KnexExternalOperationRepository', () => {
  let knex: Knex;
  let repository: KnexExternalOperationRepository;
  const identity = {
    userId: 'owner',
    operationKey: 'run:call',
    provider: 'google' as const,
    providerAccountId: 'account',
    operation: 'calendar.create',
    digest: 'hash'
  };

  beforeEach(async () => {
    knex = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });

    await knex.raw('PRAGMA foreign_keys = ON');
    await knex.schema.createTable('users', table => { table.string('id').primary(); });
    await knex('users').insert([{ id: 'owner' }, { id: 'other' }]);
    await knex.schema.createTable('google_send_operations', table => { table.string('existing'); });
    await knex('google_send_operations').insert({ existing: 'receipt-retained' });
    await up(knex);

    repository = new KnexExternalOperationRepository(knex);
  });

  afterEach(async () => { await knex.destroy(); });

  it('claims once under concurrency, preserves unknown writes, and scopes keys to owners', async () => {
    const claims = await Promise.all([repository.claim(identity), repository.claim(identity)]);

    expect(claims.filter(claim => claim.claimed)).to.have.length(1);

    await repository.finish(identity, 'unknown');

    expect(await repository.claim(identity)).to.include({ claimed: false, status: 'unknown' });
    expect(await repository.claim({ ...identity, userId: 'other' })).to.include({ claimed: true });
  });

  it('cannot finish another digest and keeps provider/account defaults independent', async () => {
    await repository.claim(identity);
    await repository.finish({ ...identity, digest: 'changed' }, 'succeeded', { eventId: 'wrong' });

    expect(await repository.claim(identity)).to.include({ status: 'dispatching' });
    await repository.finish(identity, 'succeeded', { eventId: 'right' });

    expect((await repository.claim(identity)).result).to.deep.equal({ eventId: 'right' });
    await repository.setPreferredCalendar('owner', 'google', 'account', 'google-calendar');
    await repository.setPreferredCalendar('owner', 'microsoft', 'account', 'ms-calendar');

    expect(await repository.preferredCalendar('owner', 'google', 'account')).to.equal('google-calendar');
    expect(await repository.preferredCalendar('owner', 'microsoft', 'account')).to.equal('ms-calendar');
    expect(await repository.preferredCalendar('other', 'google', 'account')).to.be.undefined;
  });

  it('adds and removes only its own tables while retaining existing Gmail send receipts', async () => {
    await down(knex);

    expect(await knex('google_send_operations').first()).to.deep.equal({ existing: 'receipt-retained' });
    expect(await knex.schema.hasTable('integration_external_operations')).to.equal(false);
  });

  it('can confirm an unknown create through reconciliation without rewriting known failed operations', async () => {
    await repository.claim(identity);
    await repository.finish(identity, 'unknown');
    await repository.reconcile(identity, { eventId: 'confirmed' });

    expect(await repository.claim(identity)).to.include({ status: 'succeeded', claimed: false });

    const rejected = { ...identity, operationKey: 'rejected' };

    await repository.claim(rejected);
    await repository.finish(rejected, 'failed');
    await repository.reconcile(rejected, { eventId: 'wrong' });

    expect(await repository.claim(rejected)).to.include({ status: 'failed', claimed: false });
  });
});
