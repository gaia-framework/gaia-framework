import 'reflect-metadata';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RetainedMachinePackagingAuthority, type PackagingAuthorityInput } from './RetainedMachinePackagingAuthority.js';

assert.equal(process.env.GAIA_RUN_MACHINE_MAINTENANCE_QUALIFICATION, 'true');
assert(process.send, 'Use a separate owned maintenance qualification driver');
// Do not send private configuration until this entrypoint has installed its listener.
const configured = once(process, 'message');
process.send({ kind: 'fixture-loaded' });
const [input] = await configured as [PackagingAuthorityInput];
assert.equal(input.kind, 'configure');
const authority = new RetainedMachinePackagingAuthority(input), checkpoints: string[] = [];
let success = false;
try {
  process.send({ kind: 'ready', audience: await authority.start(), pid: process.pid });
  while (true) {
    const [message] = await once(process, 'message') as [{ kind: string; id?: string; stage?: string; success?: boolean }];
    if (message.kind === 'finish') {
      success = message.success === true;
      break;
    }
    assert.equal(message.kind, 'snapshot');
    assert(message.id && /^[a-f0-9-]{36}$/.test(message.id));
    const snapshot = await authority.snapshot();
    if (message.stage) {
      checkpoints.push(message.stage);
      await writeFile(join(input.directory, message.stage + '-snapshot.json'), JSON.stringify(snapshot, null, 2), { mode: 0o600, flag: 'wx' });
    }
    process.send({ kind: 'snapshot', id: message.id, snapshot });
  }
  if (success) assert.deepEqual(checkpoints, ['authenticated', 'renewed', 'stopped']);
} catch (error) {
  await writeFile(join(input.directory, 'authority-failure.txt'), error instanceof Error ? error.stack ?? error.message : String(error), { mode: 0o600, flag: 'wx' });
  process.exitCode = 1;
  process.send({ kind: 'failure', message: 'Maintenance authority failed; private evidence retained' });
} finally {
  await authority.close();
  await writeFile(join(input.directory, 'maintenance-authority-receipt.json'), JSON.stringify({
    status: success && process.exitCode !== 1 ? 'PASS_BINDING_ONLY_AUTHORITY' : 'FAILED_RETAINED', checkpoints,
    limits: ['Selected public bindings reconstructed, not full database restore or Core Run', 'Service activation only; actual code upgrade and explicit rollback require separate qualification']
  }, null, 2), { mode: 0o600, flag: 'wx' });
  process.disconnect();
}
