import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ActionResponse } from '@gaia-framework/action-executor-core';
import { CommandJournal } from './CommandJournal.js';
import { WheelJournalSigner } from './WheelJournalSigner.js';

test('wheel signature covers the exact post-fsync response and original connection; recovered IDs do not execute again', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'gaia-wheel-proof-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const id = 'a'.repeat(64), request = { id, action: 'gui_scroll', payload: { x: 3 } };
  const result: ActionResponse = { id, action: 'gui_scroll', success: true, payload: { exitCode: 0 } };
  let markEntered!: () => void, finishSync!: () => void;
  const entered = new Promise<void>(resolve => { markEntered = resolve; });
  const release = new Promise<void>(resolve => { finishSync = resolve; });
  let fsync = 0, effects = 0;
  const journal = new CommandJournal(dir, {
    async syncDirectory() {
      if (++fsync === 2) {
        markEntered();
        await release;
      }
    }
  });
  const signer = new WheelJournalSigner('workspace', 7, 'socket-A');
  const operation = journal.execute(request, async () => {
    effects++;
    return result;
  });
  await entered;
  assert.equal(signer.proof(result, journal), undefined);
  finishSync();
  const committed = await operation;
  const signed = signer.proof(committed, journal);
  assert.ok(signed?.signature);
  assert.equal(signer.proof({ ...committed }, journal), undefined);
  const status = { id: 'read', action: 'command_status', success: true };
  const key = signer.proof(status, journal)?.publicKey;
  assert.ok(key);
  const newKey = new WheelJournalSigner('workspace', 7, 'socket-B').proof(status, journal)?.publicKey;
  assert.notEqual(key, newKey);
  const statement = JSON.stringify(['gaia.wheel-journal.v1', 'workspace', 7, 'socket-A', id, signed.requestHash, 'gui_scroll', true, 0]);
  assert.ok(verify(null, Buffer.from(statement), createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: key } }),
    Buffer.from(signed.signature, 'base64url')));
  const restarted = new CommandJournal(dir, { async syncDirectory() { } });
  const replayed = await restarted.execute(request, async () => {
    effects++;
    return result;
  });
  assert.equal(effects, 1);
  assert.equal(signer.proof(replayed, restarted), undefined);
  assert.deepEqual(replayed, result);
});

test('old or failed durability and noncanonical workload results cannot produce fast wheel proof', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'gaia-wheel-proof-scope-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const signer = new WheelJournalSigner('workspace', 7, 'socket-A');
  for (const [i, payload] of [{ exitCode: 0 }, { exitCode: 0, injected: true }, { exitCode: 1 }].entries()) {
    const journal = new CommandJournal(join(dir, String(i)), i === 0 ? undefined : { async syncDirectory() { } });
    const request = { id: String(i).repeat(64), action: 'gui_scroll', payload: {} };
    const result = await journal.execute(request, async () => ({ id: request.id, action: request.action, success: true, payload }));
    assert.equal(signer.proof(result, journal), undefined);
  }
  let calls = 0;
  const journal = new CommandJournal(join(dir, 'failed'), { async syncDirectory() { if (++calls === 2) throw Error('directory sync failed'); } });
  const request = { id: 'f'.repeat(64), action: 'gui_scroll', payload: {} };
  const result = { id: request.id, action: request.action, success: true, payload: { exitCode: 0 } };
  await assert.rejects(journal.execute(request, async () => result));
  assert.equal(signer.proof(result, journal), undefined);
});
