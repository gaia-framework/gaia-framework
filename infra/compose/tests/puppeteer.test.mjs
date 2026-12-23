import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('Chromium policy preserves Moby seccomp v0.2.3 and adds only its sandbox rules', async () => {
  const file = new URL('../self-hosted/puppeteer/seccomp.json', import.meta.url);
  const policy = JSON.parse(await readFile(file, 'utf8'));
  const additions = policy.syscalls.splice(-5);
  // Hash the parsed upstream file without depending on checkout line endings.
  assert.equal(createHash('sha256').update(JSON.stringify(policy)).digest('hex'),
    'afb4934b023cfceaaec1a9d752ca3f801aaa96eb2e59abe6e7ea16976948e080');

  const newUser = 0x10000000;
  const newPid = 0x20000000;
  const newNet = 0x40000000;
  const sandbox = { action: 'SCMP_ACT_ALLOW', includes: { arches: ['amd64', 'arm64'] } };
  assert.deepEqual(additions.map(({ comment, ...rule }) => rule), [
    ...[newUser, newPid, newUser | newPid | newNet].map(valueTwo => ({
      ...sandbox, names: ['clone'],
      args: [{ index: 0, value: 0x7e020000, valueTwo, op: 'SCMP_CMP_MASKED_EQ' }],
    })),
    { ...sandbox, names: ['unshare'], args: [{ index: 0, value: newUser, op: 'SCMP_CMP_EQ' }] },
    { ...sandbox, names: ['chroot'] },
  ]);
});
