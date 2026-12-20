import 'reflect-metadata';
import { expect } from 'chai';
import sinon from 'sinon';
import createKnex, { type Knex } from 'knex';
import { ConfigService } from '@gaia-framework/config';
import type { DeskInput, DeskItem } from '../../../domain/models/Desk.js';
import { KnexDeskRepository } from '../../../infrastructure/persistence/repositories/KnexDeskRepository.js';
import { KnexExternalOperationRepository } from '../../../infrastructure/persistence/repositories/KnexExternalOperationRepository.js';
import { KnexMicrosoftIntegrationRepository } from '../../../infrastructure/persistence/repositories/KnexMicrosoftIntegrationRepository.js';
import { MsalMicrosoftIdentityGateway } from '../../../infrastructure/services/microsoft/MsalMicrosoftIdentityGateway.js';
import { up as microsoft } from '../../../infrastructure/persistence/db/knex/migrations/microsoft_integrations/20261023000400_create_microsoft_integrations.js';
import { up as operations } from '../../../infrastructure/persistence/db/knex/migrations/google_integrations/20261023000300_create_external_operations.js';
import { up as desk } from '../../../infrastructure/persistence/db/knex/migrations/google_integrations/20261219000100_create_integration_desk.js';
import { up as proposals } from '../../../infrastructure/persistence/db/knex/migrations/google_integrations/20261219000200_desk_proposals.js';
import { OAuthTempStateAppService } from '../oauth/OAuthTempStateAppService.js';
import { GoogleIntegrationAppService } from '../google/GoogleIntegrationAppService.js';
import { MicrosoftIntegrationAppService } from '../microsoft/MicrosoftIntegrationAppService.js';
import { ApprovedExternalOperationService } from '../ApprovedExternalOperationService.js';
import { DeskAccess } from './DeskAccess.js';
import { DeskService } from './DeskService.js';

describe('Desk Outlook approval with exclusive Microsoft cache leases', () => {
  const sandbox = sinon.createSandbox();
  let db: Knex;
  let service: DeskService;
  let accounts: KnexMicrosoftIntegrationRepository;
  let beforeSend: () => Promise<void>;
  let sent: string[];
  let reads: string[];
  let version: string;
  let issued: Map<string, string[]>;
  let omitContacts: boolean;

  beforeEach(async () => {
    db = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.schema.createTable('users', table => { table.string('id').primary(); });
    await db('users').insert({ id: 'owner' });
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

    issued = new Map();
    omitContacts = false;
    beforeSend = async () => undefined;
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
    const access = new DeskAccess(sandbox.createStubInstance(GoogleIntegrationAppService), microsoftAccess);
    service = new DeskService(new KnexDeskRepository(db, config), access, {
      search: async () => ({ entries: [], partial: false }),
      contact: async (token, google, id) => {
        expect(google).to.be.false;
        expect(token).to.equal(id);
        expect(issued.get(token)).to.include('Contacts.Read');
        reads.push(token);

        return { id, version, email: 'ada@example.com', title: 'Ada', detail: '' };
      },
      inspect: async ({ token, input }) => {
        expect(token).to.equal(input.providerAccountId);
        expect(issued.get(token)).to.include.members(['Mail.Read', input.kind === 'send' ? 'Mail.Send' : 'Mail.ReadWrite']);

        return ['Reply to message'];
      },
      apply: async ({ token }, _key, authorize) => {
        await beforeSend();
        await authorize();
        sent.push(token);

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
