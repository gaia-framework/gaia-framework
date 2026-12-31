import assert from 'node:assert/strict';
import { join } from 'node:path';
import { rmSync, writeFileSync } from 'node:fs';
import { codeWebOrigin, suggestRepository } from '../../../../src/infrastructure/code/workspace/ChatSession.js';
import { managedSession } from '../fixtures/ManagedSession.js';

describe('Repository-optional chat', () => {
  it('offers chat separately from checkout access and rechecks revocation', async () => {
    const { dir, conversationHost } = managedSession();
    const host = conversationHost();
    const configure = (chatUsers: string[]) => writeFileSync(join(dir, 'settings.json'),
      JSON.stringify({ ...host.config(), chatUsers, targets: [] }));
    try {
      configure(['alice']);
      let writes = 0;
      host['agent'] = async job => {
        const { row } = job;
        row.actor = 'actor';
        row.conversation = 'thread';
        row.run = 'work';
        host['jobs'].set('thread', job);
        const call = (action: string, content = '') => host['executeWorkspace']({
          conversation: 'thread', actor: 'actor', runId: 'work',
          args: { action, content, path: '', revision: '' },
        });
        assert.deepEqual(await call('repository_list'), { repositories: [] });
        for (const action of ['read', 'write', 'check', 'github_operation', 'workspace_command']) {
          await assert.rejects(call(action), { status: 403 });
          writes++;
        }
        await call('report', 'Here is a plan.');
      };
      const row = await host.mutate('alice', undefined, 'create',
        { requestId: 'start', chatOnly: true, prompt: 'Help me plan' }, true);
      for (let i = 0; i < 100 && host['jobs'].has(row.id); i++)
        await new Promise(resolve => setTimeout(resolve, 10));
      const task = host.read('alice', row.id);
      assert.equal(writes, 5);
      assert.equal(task.state, 'review');
      assert.equal(task.history[0].summary, 'Here is a plan.');
      assert.equal(task.base, undefined);
      assert.equal(task.review, undefined);
      configure([]);
      assert.throws(() => host.read('alice', row.id), { status: 403 });
    } finally {
      host.journal.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('describes only the actions available in the current checkout mode', () => {
    const { dir, conversationHost } = managedSession();
    const host = conversationHost();
    type Job = Parameters<typeof host['turnInstructions']>[0];
    const guidance = (row: Partial<Job['row']>, side = false) =>
      host['turnInstructions']({ row, side } as Job)[0].text;
    try {
      assert.match(guidance({ chatOnly: true }), /No checkout/);
      assert.doesNotMatch(guidance({ chatOnly: true }), /action write/);
      assert.match(guidance({ accessMode: 'workspace' }), /action write.*action check/);
      assert.match(guidance({ accessMode: 'read' }), /Read-only/);
      assert.doesNotMatch(guidance({}, true), /action write/);
    } finally {
      host['journal'].close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolves names within the authorized list and requires an ID for duplicate names', () => {
    const target = { name: 'Calendar', id: 'a', users: ['alice'], branch: 'main', test: '' };
    const pair = [target, { ...target, id: 'b' }];
    assert.equal(suggestRepository([target], 'Calendar'), target);
    assert.equal(suggestRepository(pair, 'a'), target);
    assert.throws(() => suggestRepository(pair, 'Calendar'), { status: 403 });
    assert.throws(() => suggestRepository(pair, 'Random'), { status: 403 });
  });

  it('only advertises a credential-free HTTPS origin', () => {
    assert.equal(codeWebOrigin('https://code.example.org:8443/'), 'https://code.example.org:8443');
    for (const invalid of ['file:///x', 'https://a:b@code.example', 'https://host/path', 'http://host',
      'https://host?session=x', 'https://host#token', 'https://host:0', 'https://', undefined]) {
      assert.equal(codeWebOrigin(invalid), undefined);
    }
  });
});
