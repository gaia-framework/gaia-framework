import 'reflect-metadata';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RetainedMachinePackagingAuthority, type PackagingAuthorityInput } from './RetainedMachinePackagingAuthority.js';

assert.equal(process.env.GAIA_RUN_RETAINED_MACHINE_PACKAGING, 'true');
assert(process.send, 'Use an isolated packaging resource owner');
const [input] = await once(process, 'message') as [PackagingAuthorityInput];
assert.equal(input.kind, 'configure');
assert.match(input.machineId, /^[a-f0-9-]{36}$/);
assert.match(input.image, /^sha256:[a-f0-9]{64}$/);
const authority = new RetainedMachinePackagingAuthority(input);
const checkpoints: string[] = [];
let success = false;
try {
  const audience = await authority.start();
  process.send!({ kind: 'ready', audience, pid: process.pid });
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
      assert.equal(message.stage, ['compose', 'renewed', 'rotated', 'restarted', 'native'][checkpoints.length]);
      checkpoints.push(message.stage);
      await writeFile(join(input.directory, `${message.stage}-snapshot.json`), JSON.stringify(snapshot, null, 2), { mode: 0o600 });
    }
    process.send!({ kind: 'snapshot', id: message.id, snapshot });
  }
  if (success) assert.deepEqual(checkpoints, ['compose', 'renewed', 'rotated', 'restarted', 'native']);
} catch (error) {
  await writeFile(join(input.directory, 'authority-failure.txt'), error instanceof Error ? error.stack ?? error.message : String(error), { mode: 0o600 });
  process.exitCode = 1;
  process.send!({ kind: 'failure', message: 'Packaging authority failed; private evidence retained' });
} finally {
  await authority.close();
  await writeFile(join(input.directory, 'receipt.json'), JSON.stringify({
    status: success && process.exitCode !== 1 ? 'PASS_RETAINED_BINDING_PACKAGING_COMPONENT' : 'FAILED_RETAINED', checkpoints,
    limits: ['Public Computer/machine bindings reconstructed for an isolated component, not full database restore', 'No workspace creation, Core Run, paid requests, revocation or installed upgrade qualification']
  }, null, 2));
  process.disconnect();
}
