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

test('a decision sends the owner review proof without resending edited provider fields', async () => {
  const operations: string[] = [];
  const decision = { decision: 'approve', digest: 'a'.repeat(64), reviewVersion: 1, revision: 4 } as const;
  const client = new IntegrationsClient({
    async request(path, options) {
      operations.push(path);
      if (path.endsWith('/decision')) assert.deepEqual(JSON.parse(String(options.body)), decision);

      return Response.json({ id: 'review' });
    },
  });
  await client.prepareDesk({ kind: 'draft', provider: 'local', title: 'Draft' });
  await client.getDeskItem('review');
  await client.decideDesk('review', decision);
  assert.deepEqual(operations, [
    '/integrations/desk/prepare',
    '/integrations/desk/items/review',
    '/integrations/desk/items/review/decision',
  ]);
});
