import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startNativeVoiceAcceptanceBridge } from '../../acceptance/voice/support/NativeVoiceAcceptanceBridge.ts';
import { validateResultDeliveryScope } from '../../acceptance/voice/support/NativeVoiceResultDelivery.ts';

describe('Private canonical voice result delivery observation', () => {
  const userId = randomUUID();
  const conversationId = randomUUID();
  const sessionId = randomUUID();
  const runId = randomUUID();
  const delegationId = randomUUID();
  let directory: string;
  let database: DatabaseSync;
  let bridge: Awaited<ReturnType<typeof startNativeVoiceAcceptanceBridge>>;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'gaia-subagent-integration-'));
    database = new DatabaseSync(join(directory, 'candidate.sqlite'));
    database.exec(`
      CREATE TABLE voice_sessions (sessionId TEXT PRIMARY KEY, userId TEXT, conversationId TEXT, epoch INTEGER, generation INTEGER, status TEXT);
      CREATE TABLE voice_delegations (id TEXT PRIMARY KEY, sessionId TEXT, runId TEXT, delegation TEXT);
      CREATE TABLE runs (id TEXT PRIMARY KEY, userId TEXT, conversationId TEXT, status TEXT);
    `);
    database.prepare('INSERT INTO voice_sessions VALUES (?, ?, ?, 1, 1, ?)').run(sessionId, userId, conversationId, 'active');
    database.prepare('INSERT INTO runs VALUES (?, ?, ?, ?)').run(runId, userId, conversationId, 'completed');
    database.prepare('INSERT INTO voice_delegations VALUES (?, ?, ?, ?)').run(delegationId, sessionId, runId, '{}');
    await writeFile(join(directory, 'session.json'), JSON.stringify({
      apiBaseUrl: 'http://127.0.0.1:54321/api/v1/', accessToken: 'synthetic-access',
      expiresAt: '2030-01-01T00:00:00Z', conversationId
    }));
    await writeFile(join(directory, 'input.pcm'), Buffer.from([1, 0, 2, 0]));
    bridge = await startNativeVoiceAcceptanceBridge({
      sessionPath: join(directory, 'session.json'), pcmPath: join(directory, 'input.pcm'), resultPath: join(directory, 'result.json'),
      resultDelivery: { databasePath: join(directory, 'candidate.sqlite'), userId, conversationId }
    });
  });

  afterEach(async () => {
    await bridge?.close();
    database?.close();
    await rm(directory, { recursive: true, force: true });
  });

  const observe = (values: Record<string, string> = {}) => fetch(`${bridge.base}/result-delivery?${new URLSearchParams({
    sessionId, runId, epoch: '1', generation: '1', ...values
  })}`);
  const delivery = (state: string, resultDelivered = false, epoch = 1, commandId = `result:${delegationId}:${epoch}`) => {
    database.prepare('UPDATE voice_delegations SET delegation = ?').run(JSON.stringify({
      resultDelivered, delivery: { state, epoch, commandId }, privatePrompt: 'never-return-this'
    }));
  };

  it('requires the exact result command acknowledgement, not task completion or a sent event', async () => {
    assert.deepEqual(await (await observe()).json(), { state: 'pending', epoch: 1 });
    delivery('sent');
    assert.deepEqual(await (await observe()).json(), { state: 'sent', epoch: 1 });
    delivery('accepted');
    assert.deepEqual(await (await observe()).json(), { state: 'pending', epoch: 1 });
    delivery('accepted', true);

    const response = await observe();

    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('access-control-allow-origin'), null);
    assert.deepEqual(await response.json(), { state: 'accepted', epoch: 1 });
    assert.equal(database.prepare('SELECT status FROM runs').get()?.status, 'completed');
  });

  it('does not accept another command, obsolete epoch, uncertain delivery, or a nonterminal Run', async () => {
    delivery('accepted', true, 1, 'reply:another-command');
    assert.deepEqual(await (await observe()).json(), { state: 'pending', epoch: 1 });
    delivery('accepted', true, 2);
    assert.deepEqual(await (await observe()).json(), { state: 'pending', epoch: 1 });
    delivery('uncertain');
    assert.deepEqual(await (await observe()).json(), { state: 'uncertain', epoch: 1 });
    delivery('accepted', true);
    database.prepare('UPDATE runs SET status = ?').run('running');

    assert.deepEqual(await (await observe()).json(), { state: 'pending', epoch: 1 });
  });

  it('rejects another session, Run, owner, or conversation without returning private content', async () => {
    delivery('accepted', true);
    assert.equal((await observe({ sessionId: randomUUID() })).status, 404);
    assert.equal((await observe({ runId: randomUUID() })).status, 404);
    database.prepare('UPDATE voice_sessions SET userId = ?').run(randomUUID());
    assert.equal((await observe()).status, 404);
    database.prepare('UPDATE voice_sessions SET userId = ?, conversationId = ?').run(userId, randomUUID());
    assert.equal((await observe()).status, 404);
    database.prepare('UPDATE voice_sessions SET conversationId = ?').run(conversationId);
    database.prepare('UPDATE runs SET userId = ?').run(randomUUID());
    assert.equal((await observe()).status, 404);
    database.prepare('UPDATE runs SET userId = ?, conversationId = ?').run(userId, randomUUID());

    const response = await observe();

    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), {});
  });

  it('rejects stale generations and ended sessions before they can satisfy the audio gate', async () => {
    delivery('accepted', true);
    assert.equal((await observe({ epoch: '2' })).status, 409);
    assert.equal((await observe({ generation: '2' })).status, 409);
    database.prepare('UPDATE voice_sessions SET status = ?').run('closed');

    assert.equal((await observe()).status, 409);
  });

  it('rejects malformed input, extra scope selectors, and non-disposable database paths', async () => {
    assert.equal((await observe({ runId: "' OR 1=1 --" })).status, 400);
    assert.equal((await observe({ generation: '0' })).status, 400);
    assert.equal((await observe({ databasePath: join(directory, 'other.sqlite') })).status, 400);
    assert.throws(() => validateResultDeliveryScope({ databasePath: join(tmpdir(), 'candidate.sqlite'), userId, conversationId }));
    assert.throws(() => validateResultDeliveryScope({ databasePath: join(directory, 'other.sqlite'), userId, conversationId }));
  });
});
