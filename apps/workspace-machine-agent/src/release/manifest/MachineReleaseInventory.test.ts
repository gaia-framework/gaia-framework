import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, link, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createMachineAgentReleaseManifest } from './createMachineAgentReleaseManifest.js';
import { MachineReleaseInventory } from './MachineReleaseInventory.js';
import { verifyMachineAgentRelease } from '../verifyMachineAgentRelease.js';
import { incomingReleasePath, MACHINE_RELEASE_INCOMING } from '../installation/MachineReleaseStaging.js';
import { RELEASE_ENTRYPOINT, RELEASE_MANIFEST_NAME } from './MachineAgentReleaseManifest.js';

const native = process.platform === 'linux' && process.getuid?.() === 0
  && process.env.GAIA_RUN_MACHINE_RELEASE_ACCEPTANCE === 'true';
const architecture = process.arch === 'arm64' ? 'linux/arm64' : 'linux/amd64';
const metadata = { architecture, sourceRevision: 'a'.repeat(40), imageId: `sha256:${'b'.repeat(64)}` } as const;
const candidateSource = 'throw Error("Candidate code must never execute during verification");\n';

async function fixture(run: (id: string, root: string) => Promise<void>): Promise<void> {
  const id = randomUUID(), root = incomingReleasePath(id);
  await mkdir(MACHINE_RELEASE_INCOMING, { recursive: true, mode: 0o700 });
  await mkdir(dirname(join(root, RELEASE_ENTRYPOINT)), { recursive: true, mode: 0o755 });
  await writeFile(join(root, RELEASE_ENTRYPOINT), candidateSource, { mode: 0o644 });
  let passed = false;
  try { await run(id, root); passed = true; }
  finally {
    if (passed) await rm(root, { recursive: true });
    else console.error(JSON.stringify({ kind: 'failed-release-fixture-retained', releaseId: id }));
  }
}

test('actual release bytes/dependency links verify, while sealing never overwrites the manifest', { skip: !native }, async () => fixture(async (id, root) => {
  await mkdir(join(root, 'node_modules'));
  await symlink('../apps', join(root, 'node_modules', 'internal'));
  const receipt = await createMachineAgentReleaseManifest(id, metadata);
  const verified = await verifyMachineAgentRelease(id, receipt.sha256);
  assert(verified.entries.some(entry => entry.kind === 'symlink'));
  await assert.rejects(createMachineAgentReleaseManifest(id, metadata));
  assert.equal((await readFile(join(root, RELEASE_ENTRYPOINT), 'utf8')), candidateSource);
}));
test('changed bytes and unexpected dependency files cannot satisfy the original manifest', { skip: !native }, async () => fixture(async (id, root) => {
  const receipt = await createMachineAgentReleaseManifest(id, metadata);
  await writeFile(join(root, RELEASE_ENTRYPOINT), 'throw Error("tampered");\n');
  await assert.rejects(verifyMachineAgentRelease(id, receipt.sha256));
  await writeFile(join(root, RELEASE_ENTRYPOINT), candidateSource);
  await writeFile(join(root, 'unexpected.js'), 'export {};\n');
  await assert.rejects(verifyMachineAgentRelease(id, receipt.sha256));
}));
test('absolute, escaping and transitively escaping dependency symlinks fail before reading their targets', { skip: !native }, async () => fixture(async (_id, root) => {
  await symlink('/etc/passwd', join(root, 'outside'));
  await assert.rejects(new MachineReleaseInventory(root).read());
  await rm(join(root, 'outside'));
  await symlink('../../../../../../etc/passwd', join(root, 'outside'));
  await symlink('outside', join(root, 'chain'));
  await assert.rejects(new MachineReleaseInventory(root).read());
}));
test('unsafe permissions, hard-linked bytes and a symlinked manifest fail closed', { skip: !native }, async () => fixture(async (id, root) => {
  const entrypoint = join(root, RELEASE_ENTRYPOINT);
  await chmod(entrypoint, 0o666);
  await assert.rejects(new MachineReleaseInventory(root).read());
  await chmod(entrypoint, 0o644);
  await link(entrypoint, join(root, 'alias.js'));
  await assert.rejects(new MachineReleaseInventory(root).read());
  await rm(join(root, 'alias.js'));
  await symlink(RELEASE_ENTRYPOINT, join(root, RELEASE_MANIFEST_NAME));
  await assert.rejects(verifyMachineAgentRelease(id, 'a'.repeat(64)));
}));
test('an untrusted digest and another architecture refuse without changing original bytes', { skip: !native }, async () => fixture(async (id, root) => {
  const otherArchitecture = architecture === 'linux/amd64' ? 'linux/arm64' : 'linux/amd64';
  const receipt = await createMachineAgentReleaseManifest(id, { ...metadata, architecture: otherArchitecture });
  await assert.rejects(verifyMachineAgentRelease(id, '0'.repeat(64)));
  await assert.rejects(verifyMachineAgentRelease(id, receipt.sha256));
  assert.equal(await readFile(join(root, RELEASE_ENTRYPOINT), 'utf8'), candidateSource);
}));

test('sealing refuses a non-private incoming directory before creating a manifest', { skip: !native }, async () => fixture(async (id, root) => {
  // Opt-in acceptance runs use their own mounted incoming volume, never operator state.
  await chmod(MACHINE_RELEASE_INCOMING, 0o750);
  try {
    await assert.rejects(createMachineAgentReleaseManifest(id, metadata));
    await assert.rejects(readFile(join(root, RELEASE_MANIFEST_NAME)), { code: 'ENOENT' });
  } finally { await chmod(MACHINE_RELEASE_INCOMING, 0o700); }
}));
