import assert from 'node:assert/strict';
import test from 'node:test';
import { IntegrationsClient } from '../src/clients/IntegrationsClient.js';

test('the Desk extensions merge without changing the old account enums', async () => {
  const account = {
    providerAccountId: 'a', grantedCapabilities: ['gmail.read'], enabledCapabilities: ['gmail.read'],
    missingCapabilities: [], isDefaultFor: ['gmail'],
    deskPermissions: { granted: ['contacts.read'], enabled: ['contacts.read'], missing: ['gmail.drafts'], isDefaultFor: ['contacts'] },
  };
  const client = new IntegrationsClient({
    async request() {
      return Response.json({ accounts: [account], defaults: { gmail: 'a' } });
    },
  });
  const response = await client.listGoogleAccounts();
  assert.deepEqual(response.defaults, { gmail: 'a', contacts: 'a' });
  assert.deepEqual(response.accounts[0].grantedCapabilities, ['gmail.read', 'contacts.read']);
  assert.deepEqual(response.accounts[0].missingCapabilities, ['gmail.drafts']);
  assert.deepEqual(response.accounts[0].enabledCapabilities, ['gmail.read', 'contacts.read']);
});

test('mail search preserves provider state without supplying defaults for older servers', async () => {
  const query = { provider: 'microsoft', providerAccountId: 'work', source: 'mail', query: 'Report' } as const;
  const entries = [
    { id: 'one', title: 'Report', detail: 'Draft', kind: 'mail', mailState: 'draft', canReply: false },
    { id: 'two', title: 'Report', detail: 'Read', kind: 'mail' },
  ];
  const client = new IntegrationsClient({
    async request(path, options) {
      assert.equal(path, '/integrations/desk/search');
      assert.deepEqual(JSON.parse(String(options.body)), query);

      return Response.json({ entries, partial: false });
    },
  });
  const result = await client.searchDesk(query);
  assert.deepEqual(result.entries, entries);
  assert.equal(result.entries[0].canReply, false);
  assert.equal(result.entries[1].mailState, undefined);
});

test('a decision sends the owner review proof without resending edited provider fields', async () => {
  const operations: string[] = [];
  const decision = { decision: 'approve', digest: 'a'.repeat(64), reviewVersion: 1, revision: 4 } as const;
  const client = new IntegrationsClient({
    async request(path, options) {
      operations.push(path);
      if (path.endsWith('/prepare')) assert.equal(JSON.parse(String(options.body)).expectedOwnerId, 'original');
      if (path.endsWith('/decision')) assert.deepEqual(JSON.parse(String(options.body)), decision);

      return Response.json({ id: 'review' });
    },
  });
  await client.prepareDesk({ kind: 'draft', provider: 'local', title: 'Draft', expectedOwnerId: 'original' });
  await client.getDeskItem('review');
  await client.decideDesk('review', decision);
  assert.deepEqual(operations, [
    '/integrations/desk/prepare',
    '/integrations/desk/items/review',
    '/integrations/desk/items/review/decision',
  ]);
});

test('resolves an original message in the chosen mailbox without putting its ID in the request URL', async () => {
  const input = { provider: 'google', providerAccountId: 'work', messageId: 'ab12' } as const;
  const url = 'https://mail.google.com/mail/u/?authuser=demo%40example.com#all/ab12';
  const client = new IntegrationsClient({
    async request(path, options) {
      assert.equal(path, '/integrations/desk/message-link');
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(String(options.body)), input);

      return Response.json({ url });
    },
  });
  assert.deepEqual(await client.getDeskMessageLink(input), { url });
});

test('checks a saved draft by reference only', async () => {
  const client = new IntegrationsClient({
    async request(path, options) {
      assert.equal(path, '/integrations/desk/items/a%2Fb/check-draft');
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(String(options.body)), {});

      return Response.json({ status: 'changed' });
    },
  });
  assert.deepEqual(await client.checkDeskDraft('a/b'), { status: 'changed' });
});
