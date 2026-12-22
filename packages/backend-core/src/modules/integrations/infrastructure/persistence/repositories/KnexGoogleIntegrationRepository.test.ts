import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import { KnexGoogleIntegrationRepository } from './KnexGoogleIntegrationRepository.js';
import { up } from '../db/knex/migrations/google_integrations/20261023000100_create_google_integrations.js';

describe('KnexGoogleIntegrationRepository', () => {
  let knex: Knex;
  let repository: KnexGoogleIntegrationRepository;
  beforeEach(async () => {
    knex = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });

    await knex.raw('PRAGMA foreign_keys = ON');
    await knex.schema.createTable('users', table => { table.string('id').primary(); });
    await knex('users').insert([{ id: 'owner' }, { id: 'other' }]);
    await up(knex);

    repository = new KnexGoogleIntegrationRepository(knex);
  });
  afterEach(async () => { await knex.destroy(); });

  it('keeps independent defaults unique across competing updates and accounts owner scoped', async () => {
    await repository.saveAccount('owner', 'one', ['gmail.read']);
    await repository.saveAccount('owner', 'two', ['gmail.read', 'drive.read']);
    await Promise.all([repository.setDefault('owner', 'gmail', 'one', true), repository.setDefault('owner', 'gmail', 'two', true)]);
    await repository.setDefault('owner', 'drive', 'two');

    expect(await repository.defaults('owner')).to.deep.equal({ gmail: 'one', drive: 'two' });
    expect(await repository.getAccount('other', 'one')).to.be.undefined;
    await repository.removeAccount('owner', 'one');

    expect(await repository.defaults('owner')).to.deep.equal({ drive: 'two' });
  });

  it('allows a new contact default after the previous account disables its last contact grant', async () => {
    await repository.saveAccount('owner', 'one', ['contacts.read', 'contacts.write', 'gmail.read']);
    await repository.setDefault('owner', 'contacts', 'one');
    await repository.setDefault('owner', 'gmail', 'one');
    await repository.saveAccount('owner', 'one', ['contacts.read', 'gmail.read'], 0);
    expect(await repository.saveAccount('owner', 'one', [], 0)).to.equal(false);
    expect(await repository.defaults('owner')).to.deep.equal({ contacts: 'one', gmail: 'one' });

    await repository.saveAccount('owner', 'one', ['gmail.read'], 1);
    await repository.saveAccount('owner', 'two', ['contacts.read']);
    await repository.setDefault('owner', 'contacts', 'two', true);
    expect(await repository.defaults('owner')).to.deep.equal({ contacts: 'two', gmail: 'one' });
  });

  it('updates policies only with current version and cannot resurrect a deleted reconnect target', async () => {
    expect(await repository.saveAccount('owner', 'one', ['gmail.read'])).to.equal(true);
    expect(await repository.saveAccount('owner', 'one', ['gmail.send'])).to.equal(false);
    expect(await repository.saveAccount('owner', 'one', ['drive.read'], 0)).to.equal(true);
    expect(await repository.saveAccount('owner', 'one', ['gmail.send'], 0)).to.equal(false);
    await repository.removeAccount('owner', 'one');

    expect(await repository.saveAccount('owner', 'one', ['gmail.send'], 1)).to.equal(false);
  });

  it('rejects stale default eligibility after capabilities are disabled or disconnect begins', async () => {
    await repository.saveAccount('owner', 'one', ['gmail.read']);
    await repository.saveAccount('owner', 'one', [], 0);
    await expectDefaultRejected('owner', 'one');
    await repository.saveAccount('owner', 'one', ['gmail.read'], 1);
    await repository.beginDisconnect('owner', 'one', 2);
    await expectDefaultRejected('owner', 'one');
    await expectDefaultRejected('other', 'one');
    await expectDefaultRejected('owner', 'missing');

    expect(await repository.defaults('owner')).to.deep.equal({});
  });

  it('serializes default writes with disconnect in either order without changing policy versions', async () => {
    for (const disconnectFirst of [false, true]) {
      const accountId = String(disconnectFirst);

      await repository.saveAccount('owner', accountId, ['gmail.read']);

      const select = () => repository.setDefault('owner', 'gmail', accountId);
      const disconnect = () => repository.beginDisconnect('owner', accountId, 0);

      const outcomes = await Promise.allSettled(disconnectFirst ? [disconnect(), select()] : [select(), disconnect()]);

      const disconnectOutcome = outcomes[disconnectFirst ? 0 : 1];

      expect(disconnectOutcome).to.deep.equal({ status: 'fulfilled', value: true });

      expect(await repository.defaults('owner')).to.deep.equal({});
      expect(await repository.getAccount('owner', accountId)).to.include({ version: 1, revocationPending: true });
    }
  });

  async function expectDefaultRejected(userId: string, accountId: string) {
    for (const ifAbsent of [false, true]) {
      let failure: unknown;

      try { await repository.setDefault(userId, 'gmail', accountId, ifAbsent); } catch (error) { failure = error; }

      expect(failure).to.have.property('code', 'google_capability_disabled');
    }
  }

  it('never reclaims a pending or ambiguous send, and persists only bounded outcomes', async () => {
    const [first, second] = await Promise.all([repository.claimSend('owner', 'run:call', 'hash'), repository.claimSend('owner', 'run:call', 'hash')]);

    expect([first.claimed, second.claimed].filter(Boolean)).to.have.length(1);

    await repository.finishSend('owner', 'run:call', 'unknown');

    expect(await repository.claimSend('owner', 'run:call', 'hash')).to.include({ claimed: false, status: 'unknown' });
    expect(await repository.claimSend('other', 'run:call', 'hash')).to.include({ claimed: true });
    await repository.claimSend('owner', 'second', 'hash');
    await repository.finishSend('owner', 'second', 'sent', { id: 'message' });

    expect(await repository.claimSend('owner', 'second', 'different')).to.include({ claimed: false, digest: 'hash', status: 'sent' });
  });

  it('reads saved send outcomes only within their owning user without claiming a new operation', async () => {
    expect(await repository.getSend('owner', 'missing')).to.be.undefined;
    await repository.claimSend('owner', 'run:call', 'hash');

    expect(await repository.getSend('owner', 'run:call')).to.include({ digest: 'hash', status: 'sending' });
    await repository.finishSend('owner', 'run:call', 'sent', { id: 'sent', providerAccountId: 'account' });

    expect(await repository.getSend('owner', 'run:call')).to.deep.equal({
      digest: 'hash', status: 'sent', result: { id: 'sent', providerAccountId: 'account' },
    });
    expect(await repository.getSend('other', 'run:call')).to.be.undefined;
    expect(await knex('google_send_operations').count({ count: '*' }).first()).to.have.property('count', 1);
  });

  it('makes download references private, expiring and cascade removed', async () => {
    await repository.saveAccount('owner', 'one', ['drive.read']);
    await repository.createDownload({
      id: 'download', userId: 'owner', providerAccountId: 'one', service: 'drive', resource: { fileId: 'file' },
      name: 'report.txt', mimeType: 'text/plain', size: 3, sha256: 'hash', expiresAt: Date.now() + 60_000
    });

    expect((await repository.getDownload('owner', 'download'))?.resource).to.deep.equal({ fileId: 'file' });
    expect(await repository.getDownload('other', 'download')).to.be.undefined;
    await knex('google_integration_downloads').where({ id: 'download' }).update({ expiresAt: 1 });

    expect(await repository.getDownload('owner', 'download')).to.be.undefined;
    await repository.removeAccount('owner', 'one');

    expect(await knex('google_integration_downloads')).to.have.length(0);
  });

  it('restricts OAuth transaction polling to its owner and returns explicit expiry', async () => {
    await repository.createTransaction({ txnId: 'txn', userId: 'owner', status: 'pending', expiresAt: Date.now() - 1 });

    expect(await repository.getTransaction('other', 'txn')).to.be.undefined;
    expect(await repository.getTransaction('owner', 'txn')).to.include({ status: 'failed', error: 'expired' });
    await repository.finishTransaction('owner', 'txn', 'failed', undefined, 'consent_denied');
    await repository.finishTransaction('owner', 'txn', 'connected', 'one');

    expect(await repository.getTransaction('owner', 'txn')).to.include({ status: 'failed', error: 'consent_denied' });
  });

  it('atomically suspends capabilities and removes defaults and downloads while retaining the retryable policy', async () => {
    await repository.saveAccount('owner', 'one', ['gmail.read', 'drive.read']);
    await repository.setDefault('owner', 'gmail', 'one');
    await repository.setDefault('owner', 'drive', 'one');
    await repository.createDownload({
      id: 'download', userId: 'owner', providerAccountId: 'one', service: 'drive', resource: { fileId: 'file' },
      name: 'report.txt', mimeType: 'text/plain', size: 3, sha256: 'hash', expiresAt: Date.now() + 60_000
    });

    expect(await repository.beginDisconnect('other', 'one', 0)).to.equal(false);
    expect(await repository.beginDisconnect('owner', 'one', 1)).to.equal(false);
    expect(await repository.defaults('owner')).to.deep.equal({ gmail: 'one', drive: 'one' });
    expect(await repository.beginDisconnect('owner', 'one', 0)).to.equal(true);
    expect(await repository.getAccount('owner', 'one')).to.include({ version: 1, revocationPending: true });
    expect((await repository.getAccount('owner', 'one'))?.enabledCapabilities).to.deep.equal([]);
    expect(await repository.defaults('owner')).to.deep.equal({});
    expect(await repository.getDownload('owner', 'download')).to.be.undefined;
    expect(await repository.beginDisconnect('owner', 'one', 1)).to.equal(true);
  });

  it('retains a confirmed send if an uncertain completion races with it', async () => {
    await repository.claimSend('owner', 'run:call', 'hash');
    await repository.finishSend('owner', 'run:call', 'sent', { id: 'sent' });
    await repository.finishSend('owner', 'run:call', 'unknown');
    const claim = await repository.claimSend('owner', 'run:call', 'hash');

    expect(claim).to.include({ claimed: false, status: 'sent' });
    expect(claim.result).to.deep.equal({ id: 'sent' });
  });
});
