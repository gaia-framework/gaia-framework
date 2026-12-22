import 'reflect-metadata';
import { rejects } from 'node:assert/strict';
import { expect } from 'chai';
import sinon from 'sinon';
import createKnex, { type Knex } from 'knex';
import { ConfigService } from '@gaia-framework/config';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { ExternalProviderRejection } from '../../../../../shared/integrations/ExternalProviderRejection.js';
import type { DeskInput, DeskItem } from '../../../domain/models/Desk.js';
import { KnexDeskRepository } from '../../../infrastructure/persistence/repositories/KnexDeskRepository.js';
import { KnexExternalOperationRepository } from '../../../infrastructure/persistence/repositories/KnexExternalOperationRepository.js';
import { KnexGoogleIntegrationRepository } from '../../../infrastructure/persistence/repositories/KnexGoogleIntegrationRepository.js';
import { KnexMicrosoftIntegrationRepository } from '../../../infrastructure/persistence/repositories/KnexMicrosoftIntegrationRepository.js';
import { GoogleWorkspaceGatewayImpl } from '../../../infrastructure/services/google/GoogleWorkspaceGatewayImpl.js';
import { DeskHttp, fingerprint } from '../../../infrastructure/services/desk/DeskHttp.js';
import { confirmWrite } from '../../../infrastructure/services/desk/DeskDriveItems.js';
import { checkDraft } from '../../../infrastructure/services/desk/DeskMail.js';
import { MsalMicrosoftIdentityGateway } from '../../../infrastructure/services/microsoft/MsalMicrosoftIdentityGateway.js';
import { up as microsoft } from '../../../infrastructure/persistence/db/knex/migrations/microsoft_integrations/20261023000400_create_microsoft_integrations.js';
import { up as operations } from '../../../infrastructure/persistence/db/knex/migrations/google_integrations/20261023000300_create_external_operations.js';
import { up as desk } from '../../../infrastructure/persistence/db/knex/migrations/google_integrations/20261219000100_create_integration_desk.js';
import { up as proposals } from '../../../infrastructure/persistence/db/knex/migrations/google_integrations/20261219000200_desk_proposals.js';
import { OAuthTempStateAppService } from '../oauth/OAuthTempStateAppService.js';
import { OAuthTokenAppService } from '../oauth/OAuthTokenAppService.js';
import { GoogleIntegrationAppService } from '../google/GoogleIntegrationAppService.js';
import { MicrosoftIntegrationAppService } from '../microsoft/MicrosoftIntegrationAppService.js';
import { ApprovedExternalOperationService } from '../ApprovedExternalOperationService.js';
import { DeskAccess } from './DeskAccess.js';
import { operationKey } from './DeskRecovery.js';
import { DeskService } from './DeskService.js';

describe('Desk mail approval with multiple connected accounts', () => {
  const sandbox = sinon.createSandbox();
  let db: Knex;
  let service: DeskService;
  let repository: KnexDeskRepository;
  let draftHttp: sinon.SinonStubbedInstance<DeskHttp>;
  let tokens: sinon.SinonStubbedInstance<OAuthTokenAppService>;
  let accounts: KnexMicrosoftIntegrationRepository;
  let googleSender: string | undefined;
  let beforeSend: () => Promise<void>;
  let onContact: (id: string) => Promise<void>;
  let googleContactsDisabled: boolean;
  let sent: string[];
  let reads: string[];
  let version: string;
  let issued: Map<string, string[]>;
  let omitContacts: boolean;
  let rejectedConfirmation: boolean;
  let rejectedAccount: string | undefined;

  beforeEach(async () => {
    db = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.schema.createTable('users', table => { table.string('id').primary(); });
    await db('users').insert([{ id: 'owner' }, { id: 'other' }]);
    await microsoft(db);
    await operations(db);
    await desk(db);
    await proposals(db);

    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.returns(true);
    config.getString.returns('ab'.repeat(32));
    accounts = new KnexMicrosoftIntegrationRepository(db, config);
    for (const id of ['a', 'b']) {
      await accounts.saveAuthorizedAccount({
        userId: 'owner', providerAccountId: id, localAccountId: id, tenantId: 'tenant', homeAccountId: id,
        username: id + '@example.com', accountKind: 'organization', reconnectRequired: false,
        enabledCapabilities: ['outlook.send', 'outlook.read', 'outlook.drafts', 'contacts.read'],
        grantedScopes: ['Mail.Send', 'Mail.Read', 'Mail.ReadWrite', 'Contacts.Read'],
      }, 'cache');
    }

    googleSender = undefined;
    issued = new Map();
    omitContacts = false;
    rejectedConfirmation = false;
    rejectedAccount = undefined;
    beforeSend = async () => undefined;
    onContact = async () => undefined;
    googleContactsDisabled = false;
    version = 'v1';
    reads = [];
    sent = [];
    const identity = sandbox.createStubInstance(MsalMicrosoftIdentityGateway);
    identity.acquire.callsFake(async ({ providerAccountId }, serializedCache, requested) => {
      const scopes = requested.filter(scope => !omitContacts || scope !== 'Contacts.Read');
      issued.set(providerAccountId, scopes);

      return { accessToken: providerAccountId, serializedCache, scopes };
    });
    const microsoftAccess = new MicrosoftIntegrationAppService(
      config, sandbox.createStubInstance(OAuthTempStateAppService), accounts, identity,
    );
    tokens = sandbox.createStubInstance(OAuthTokenAppService);
    const googleAccess = new GoogleIntegrationAppService(
      config, tokens, sandbox.createStubInstance(OAuthTempStateAppService),
      sandbox.createStubInstance(KnexGoogleIntegrationRepository), sandbox.createStubInstance(GoogleWorkspaceGatewayImpl),
    );
    sandbox.stub(googleAccess, 'authorizedCredential').callsFake(async (userId, permission, id) => {
      if (permission === 'contacts.read' && id === 'a' && googleContactsDisabled)
        throw new AppError(403, 'Contacts disabled.');

      return {
        userId, id: id!, provider: 'google', authType: 'oauth', providerAccountId: id!,
        providerAccountUsername: googleSender ?? id + '@example.com', accessToken: id, createdAt: new Date(), updatedAt: new Date(),
      };
    });
    const access = new DeskAccess(googleAccess, microsoftAccess);
    repository = new KnexDeskRepository(db, config);
    draftHttp = sandbox.createStubInstance(DeskHttp);
    service = new DeskService(repository, access, {
      search: async () => ({ entries: [], partial: false }),
      checkDraft: (_token, input, receipt) => checkDraft(draftHttp, input, receipt),
      contact: async (token, google, id) => {
        expect(token).to.equal(id);
        if (!google) expect(issued.get(token)).to.include('Contacts.Read');
        if (token === rejectedAccount) throw new ExternalProviderRejection(401, 'Unauthorized', 'desk_rejected');
        reads.push(token);
        await onContact(id);

        return { id, version, email: 'ada@example.com', otherEmails: ['ben@example.com'], title: 'Ada', detail: '' };
      },
      inspect: async ({ token, input }) => {
        expect(token).to.equal(input.providerAccountId);
        if (input.provider === 'microsoft') {
          expect(issued.get(token)).to.include(input.kind === 'send' ? 'Mail.Send' : 'Mail.ReadWrite');
          if (input.resourceId) expect(issued.get(token)).to.include('Mail.Read');
        }

        return ['Reply to message'];
      },
      apply: async ({ token }, _key, authorize) => {
        await beforeSend();
        await authorize();
        if (token === rejectedAccount) throw new ExternalProviderRejection(401, 'Unauthorized', 'desk_rejected');
        sent.push(token);
        if (rejectedConfirmation) return confirmWrite(async () => {
          throw new ExternalProviderRejection(401, 'Unauthorized', 'desk_rejected');
        });

        return 'Accepted';
      },
    }, { render: async () => { throw new Error('Unexpected render'); } },
    new ApprovedExternalOperationService(new KnexExternalOperationRepository(db)), config);
  });

  afterEach(async () => {
    sandbox.restore();
    await db.destroy();
  });

  const prepare = (sender: string, source: string, kind: DeskInput['kind'] = 'send') => service.prepare('owner', {
    kind, title: 'Report', body: 'Ready', provider: 'microsoft', providerAccountId: sender,
    resourceId: 'thread', version: 'message-1', to: ['ada@example.com'],
    recipientSources: [{ provider: 'microsoft', providerAccountId: source, id: source, version: 'v1', email: 'ada@example.com' }],
  });
  const approve = (item: DeskItem) => service.decide('owner', item.id, {
    decision: 'approve', reviewVersion: 1, revision: item.revision, digest: item.digest,
  });

  async function interruptedDraft(item: DeskItem, result: string, overrides: { userId?: string; digest?: string } = {}) {
    await repository.save('owner', { ...item, status: 'dispatching' }, item);
    await db('integration_desk').where({ id: item.id }).update({ updatedAt: new Date(0).toISOString() });
    const identity = {
      operationKey: operationKey(item, 0), provider: item.input.provider, providerAccountId: item.input.providerAccountId,
      operation: 'desk.draft', digest: item.digest, status: 'succeeded',
    };
    await db('integration_external_operations').insert({ userId: 'owner', ...identity, ...overrides, result });

    return service.get('owner', item.id);
  }

  for (const provider of ['google', 'microsoft'] as const) {
    const source = { provider, providerAccountId: 'a', id: 'a', version: 'v1', email: 'ada@example.com' };

    async function disableContacts() {
      if (provider === 'google') googleContactsDisabled = true;
      else expect(await accounts.setPolicy('owner', 'a', ['outlook.send'], 0)).to.be.true;
    }

    it('blocks Gmail dispatch when an earlier ' + provider + ' contact loses access during the last lookup', async () => {
      const review = await service.prepare('owner', {
        kind: 'send', title: 'Report', body: 'Ready', provider: 'google', providerAccountId: 'sender',
        to: [source.email], cc: ['ben@example.com'],
        recipientSources: [source, {
          provider: 'google', providerAccountId: 'b', id: 'b', version: 'v1', email: 'ben@example.com',
        }],
      });
      beforeSend = async () => {
        onContact = async id => { if (id === 'b') await disableContacts(); };
      };

      expect((await approve(review)).status).to.equal('failed');
      expect(sent).to.be.empty;
      expect((await db('integration_external_operations').first()).status).to.equal('not_dispatched');
      sinon.assert.notCalled(tokens.markReconnectRequired);
    });

    it('rechecks linked ' + provider + ' contacts after the calendar has acquired write access', async () => {
      const saved = await approve(await service.prepare('owner', {
        kind: 'contact', title: 'Ada', alias: 'Ada L', provider: 'local', email: source.email, recipientSources: [source],
      }));
      const recheck = await service.verifyAttendees('owner', [{ id: saved.id, email: source.email, version: saved.digest }]);
      await recheck();
      await disableContacts();
      await rejects(recheck, { statusCode: 403 });
    });

    it('marks ' + provider + ' for reconnect without retrying an accepted write after a 401 confirmation', async () => {
      const item = await service.prepare('owner', {
        kind: 'send', title: 'Report', body: 'Ready', provider, providerAccountId: 'a',
        to: ['ada@example.com'],
      });
      rejectedConfirmation = true;
      expect((await approve(item)).status).to.equal('unknown');
      expect((await db('integration_external_operations').first()).status).to.equal('unknown');
      expect((await accounts.getAccount('owner', 'a'))?.reconnectRequired).to.equal(provider === 'microsoft');
      expect(tokens.markReconnectRequired.callCount).to.equal(provider === 'google' ? 1 : 0);
      expect(sent).to.deep.equal(['a']);
    });

    it('retains the exact ' + provider + ' draft revision on recovery without another write', async () => {
      const item = await service.prepare('owner', {
        kind: 'draft', title: 'Report', body: 'Ready', provider, providerAccountId: 'a',
      });
      const id = 'draft-1=';
      const current = provider === 'google'
        ? { id, message: { id: 'v1' } } : { id, changeKey: 'v1', isDraft: true };
      const revision = fingerprint([id, current.message?.id, current.changeKey, item.input]);
      const message = 'Draft saved to mailbox · ID: ' + id + ' · Revision: ' + revision;
      const recovered = await interruptedDraft(item, JSON.stringify({ message, extra: 'private metadata' }));
      expect(recovered.status).to.equal('completed');
      expect(recovered.result).to.equal(message);
      expect((await service.get('owner', item.id)).result).to.equal(message);
      sinon.assert.notCalled(draftHttp.json);
      draftHttp.json.resolves(current);
      expect(await service.checkDraft('owner', item.id)).to.deep.equal({ status: 'unchanged' });
      sinon.assert.calledOnce(draftHttp.json);
      expect(sent).to.be.empty;
    });

    it('keeps the Gmail sender connected when the last ' + provider + ' contact lookup returns 401', async () => {
      const item = await service.prepare('owner', {
        kind: 'send', title: 'Report', body: 'Ready', provider: 'google', providerAccountId: 'a',
        to: ['ada@example.com'],
        recipientSources: [{ provider, providerAccountId: 'b', id: 'b', version: 'v1', email: 'ada@example.com' }],
      });
      beforeSend = async () => { rejectedAccount = 'b'; };
      expect((await approve(item)).status).to.equal('failed');
      expect(sent).to.be.empty;
      const marked = tokens.markReconnectRequired.getCalls().map(call => call.args[0].providerAccountId);
      expect(marked).to.deep.equal(provider === 'google' ? ['b'] : []);
      expect(await db('microsoft_integration_accounts').whereNotNull('cacheLeaseOwner')).to.be.empty;
    });
  }

  it('never recovers a matching draft ID from a different owner or review', async () => {
    const result = JSON.stringify({ message: 'Draft saved to mailbox · ID: other-1 · Revision: ' + 'a'.repeat(64) });
    for (const overrides of [{ userId: 'other' }, { digest: 'different' }]) {
      const item = await prepare('a', 'a', 'draft');
      const recovered = await interruptedDraft(item, result, overrides);
      expect(recovered.status).to.equal('unknown');
      expect(recovered.result).not.to.include('other-1');
    }
    expect(sent).to.be.empty;
    sinon.assert.notCalled(draftHttp.json);
  });

  it('never exposes arbitrary ledger text or malformed results when recovering a confirmed draft', async () => {
    for (const result of ['incomplete JSON', JSON.stringify({ message: 'private metadata' })]) {
      const item = await prepare('a', 'a', 'draft');
      const recovered = await interruptedDraft(item, result);
      expect(recovered.status).to.equal('completed');
      expect(recovered.result).to.equal('Confirmed by the provider');
    }
    expect(sent).to.be.empty;
  });

  it('still marks the Gmail sender when sending itself returns 401', async () => {
    const item = await service.prepare('owner', {
      kind: 'send', title: 'Report', body: 'Ready', provider: 'google', providerAccountId: 'a', to: ['ada@example.com'],
    });
    beforeSend = async () => { rejectedAccount = 'a'; };
    expect((await approve(item)).status).to.equal('failed');
    sinon.assert.calledOnce(tokens.markReconnectRequired);
    expect(tokens.markReconnectRequired.firstCall.args[0].providerAccountId).to.equal('a');
  });

  it('reuses one scoped lease for a sender and contact on the same account for drafts and sends', async () => {
    for (const kind of ['draft', 'send'] as const) {
      const result = await approve(await prepare('a', 'a', kind));
      expect(result.status).to.equal('completed');
      expect(issued.get('a')).to.include('Contacts.Read');
    }
    expect(reads).to.have.length(6);
    expect(sent).to.deep.equal(['a', 'a']);
    expect(await db('microsoft_integration_accounts').whereNotNull('cacheLeaseOwner')).to.be.empty;
  });

  it('orders opposing cross-account approvals and separates the sender and contact tokens', async () => {
    const forward = await prepare('a', 'b');
    const reverse = await prepare('b', 'a');
    const results = await Promise.all([approve(forward), approve(reverse)]);
    expect(results.map(item => item.status)).to.deep.equal(['completed', 'completed']);
    expect(sent).to.have.members(['a', 'b']);
    expect(reads).to.have.length(6);
  });

  it('blocks a changed contact at dispatch while retaining the original sender lease', async () => {
    beforeSend = async () => { version = 'v2'; };
    expect((await approve(await prepare('a', 'a'))).status).to.equal('failed');
    expect(sent).to.be.empty;
  });

  it('rejects a Google sender identity that changes after provider inspection', async () => {
    const review = await service.prepare('owner', {
      kind: 'send', title: 'Report', body: 'Ready', provider: 'google', providerAccountId: 'a',
      to: ['ada@example.com'],
    });
    beforeSend = async () => { googleSender = 'different@example.com'; };

    expect((await approve(review)).status).to.equal('failed');
    expect(sent).to.be.empty;
  });

  it('reports cancellation before dispatch as a definitive failure', async () => {
    const review = await prepare('a', 'b');
    const controller = new AbortController();
    sandbox.stub(AbortSignal, 'timeout').returns(controller.signal);
    beforeSend = async () => { controller.abort(); };

    const result = await approve(review);
    expect(result.status).to.equal('failed');
    expect(result.expiresAt).not.to.include('9999');
    expect((await db('integration_external_operations').first()).status).to.equal('cancelled');
    expect(sent).to.be.empty;
  });

  for (const [sender, contact, rejected] of [['a', 'b', 'a'], ['a', 'b', 'b'], ['b', 'a', 'b'], ['b', 'a', 'a'], ['b', 'b', 'b']]) {
    it('isolates Graph 401 to account ' + rejected + ' for sender ' + sender + ' and contact ' + contact, async () => {
      const review = await prepare(sender, contact);
      beforeSend = async () => { rejectedAccount = rejected; };
      expect((await approve(review)).status).to.equal('failed');
      for (const id of ['a', 'b'])
        expect((await accounts.getAccount('owner', id))?.reconnectRequired).to.equal(id === rejected);
      expect(sent).to.be.empty;
      expect(await db('microsoft_integration_accounts').whereNotNull('cacheLeaseOwner')).to.be.empty;
    });
  }

  it('isolates reconnect failures to the affected Microsoft account', async () => {
    const item = await prepare('a', 'b');
    const inspect = accounts.acquireCacheLease.bind(accounts);
    sandbox.stub(accounts, 'acquireCacheLease').callsFake(async (...args) => {
      const lease = await inspect(...args);
      if (args[1] === 'b' && await db('microsoft_integration_accounts')
        .where({ providerAccountId: 'a' }).whereNotNull('cacheLeaseOwner').first()) omitContacts = true;

      return lease;
    });
    expect((await approve(item)).status).to.equal('failed');
    expect((await accounts.getAccount('owner', 'a'))?.reconnectRequired).to.be.false;
    expect((await accounts.getAccount('owner', 'b'))?.reconnectRequired).to.be.true;
    expect(sent).to.be.empty;
  });
});
