import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import { up as createFederatedAuthChallenges } from '../db/knex/migrations/federated_auth_challenges/20260821000000_create_federated_auth_challenges_table.js';
import { KnexFederatedAuthChallengeRepository } from './KnexFederatedAuthChallengeRepository.js';

describe('KnexFederatedAuthChallengeRepository', () => {
  let knex: Knex;
  let repository: KnexFederatedAuthChallengeRepository;

  beforeEach(async () => {
    knex = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await knex.schema.createTable('users', table => table.string('id').primary());
    await knex.schema.createTable('auth_sessions', table => table.uuid('id').primary());
    await createFederatedAuthChallenges(knex);
    repository = new KnexFederatedAuthChallengeRepository(knex);
  });

  afterEach(async () => {
    await knex.destroy();
  });

  it('allows exactly one concurrent consumer of an active challenge', async () => {
    const now = new Date();
    await repository.create({
      id: '00000000-0000-4000-8000-000000000001',
      provider: 'google',
      purpose: 'login',
      challengeHash: '11'.repeat(32),
      nonceHash: '22'.repeat(32),
      clientId: 'gaia-web',
      expiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
    });

    const results = await Promise.all([
      repository.consume('00000000-0000-4000-8000-000000000001', now),
      repository.consume('00000000-0000-4000-8000-000000000001', now),
    ]);

    expect(results.filter(Boolean)).to.have.length(1);
  });

  it('removes expired rows without removing active challenges', async () => {
    const now = new Date();
    const create = (id: string, challengeHash: string, expiresAt: Date) => repository.create({
      id,
      provider: 'google',
      purpose: 'login',
      challengeHash,
      nonceHash: '33'.repeat(32),
      clientId: 'gaia-web',
      expiresAt,
      createdAt: now,
    });
    await create('00000000-0000-4000-8000-000000000002', '44'.repeat(32), new Date(now.getTime() - 1));
    await create('00000000-0000-4000-8000-000000000003', '55'.repeat(32), new Date(now.getTime() + 60_000));

    expect(await repository.deleteExpired(now)).to.equal(1);
    expect(await repository.findByChallengeHash('44'.repeat(32))).to.be.undefined;
    expect(await repository.findByChallengeHash('55'.repeat(32))).not.to.be.undefined;
  });
});
