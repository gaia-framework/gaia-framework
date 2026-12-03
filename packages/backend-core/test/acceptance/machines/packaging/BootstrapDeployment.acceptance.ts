import 'reflect-metadata';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RetainedMachinePackagingAuthority, type PackagingAuthorityInput } from './RetainedMachinePackagingAuthority.js';

assert.equal(process.env.GAIA_RUN_BOOTSTRAP_DEPLOYMENT, 'true');
assert(process.send, 'Use an isolated bootstrap qualification resource owner');
const [input] = await once(process, 'message') as [PackagingAuthorityInput];
assert.equal(input.kind, 'configure');
const authority = new RetainedMachinePackagingAuthority(input);
const expected = ['authenticated', 'renewed', 'restarted'], checkpoints: string[] = [];
let success = false;
try {
  process.send!({ kind: 'ready', audience: await authority.start(), pid: process.pid });
  let finished = false;
  while (!finished) {
    const [message] = await once(process, 'message') as [{ kind: string; id?: string; stage?: string; success?: boolean }];
    if (message.kind === 'finish') {
      success = message.success === true;
      finished = true;
      continue;
    }
    assert.equal(message.kind, 'snapshot');
    assert(message.id && /^[a-f0-9-]{36}$/.test(message.id));
    const snapshot = await authority.snapshot();
    if (message.stage) {
      assert.equal(message.stage, expected[checkpoints.length]);
      checkpoints.push(message.stage);
      await writeFile(join(input.directory, message.stage + '-snapshot.json'), JSON.stringify(snapshot, null, 2), { mode: 0o600 });
    }
    process.send!({ kind: 'snapshot', id: message.id, snapshot });
  }
  if (success) assert.deepEqual(checkpoints, expected);
} catch (error) {
  await writeFile(join(input.directory, 'authority-failure.txt'), error instanceof Error ? error.stack ?? error.message : String(error), { mode: 0o600 });
  process.exitCode = 1;
  process.send!({ kind: 'failure', message: 'Bootstrap authority failed; private evidence retained' });
} finally {
  await authority.close();
  await writeFile(join(input.directory, 'receipt.json'), JSON.stringify({
    status: success && process.exitCode !== 1 ? 'PASS_BOOTSTRAP_BINDING_COMPONENT' : 'FAILED_RETAINED', checkpoints,
    limits: ['Selected public bindings reconstructed, not full database restore or Core Run', 'Initial bootstrap deployment and same-payload service restart, not a complete installed upgrade/rollback']
  }, null, 2));
  process.disconnect();
}
