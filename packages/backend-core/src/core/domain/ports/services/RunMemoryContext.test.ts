import { strict as assert } from 'node:assert';
import {
  liveMemoryCheck,
  monitorLiveMemory,
  prepareMemoryRange,
  restoreMemoryRange,
} from './RunMemoryContext.js';
describe('Revocable provider memory', () => {
  const base = 'Instructions',
    old = base + '<memory>prior fact</memory>',
    fresh = base + '<memory>new fact</memory>';
  it('stores only original instructions and refuses a removed claim on continuation', async () => {
    const prepared = prepareMemoryRange('>' + old + '!', old, base, true)!;
    assert.equal(prepared.instructions, '>' + base + '!');
    assert(!JSON.stringify(prepared).includes('prior fact'));
    const port = { composeInstructions: async () => fresh };
    assert.equal(
      await restoreMemoryRange(port, prepared.range, prepared.instructions, 'owner', undefined, false),
      '>' + fresh + '!',
    );
    await assert.rejects(
      restoreMemoryRange(port, prepared.range, prepared.instructions, 'owner', undefined, true),
      /paused/,
    );
    assert.equal(prepareMemoryRange(base, base, base, true), undefined);
  });
  it('revokes a live session on a Fresh toggle even with no startup claims', async () => {
    let unchanged = true;
    const check = liveMemoryCheck(base, async () => { throw Error('no claims to refresh'); }, async () => unchanged)!;
    assert(await check());
    unchanged = false;
    assert.equal(await check(), false);
  });
  it('checks supplied facts while allowing additional facts and closes only once on revocation', async () => {
    let current = old + fresh,
      count = 0;
    const check = liveMemoryCheck(old, async () => current)!;
    assert(await check());
    current = fresh;
    assert.equal(await check(), false);
    let resolve!: () => void;
    const revoked = new Promise<void>((done) => {
      resolve = done;
    });
    const stop = monitorLiveMemory(
      check,
      () => {
        count++;
        resolve();
      },
      5,
    );
    try {
      await revoked;
      assert.equal(count, 1);
    } finally {
      stop();
    }
    assert.equal(
      liveMemoryCheck(base, async () => current),
      undefined,
    );
  });
});
