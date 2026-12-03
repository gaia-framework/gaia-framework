import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { assertArchiveDirectory, assertArchiveFile, assertSameDirectory, assertUnchanged, createArchiveFile, openArchiveInput } from '../archive/MachineReleaseArchiveFiles.js';
import { parseCurrentPublisherPolicy, publisherHash, publisherJson, publisherObject, publisherPositive,
  publisherVersion, PUBLISHER_POLICY_LIMIT, type PublisherPolicySnapshot } from '../MachinePublishedDistribution.js';

export interface PublisherPolicyLocations { authority: string; policy: string; floor: string }
export const MACHINE_PUBLISHER_POLICY: PublisherPolicyLocations = {
  authority: '/etc/gaia-machine-publisher/authority.json', policy: '/etc/gaia-machine-publisher/policy.json',
  floor: '/var/lib/gaia-machine-publisher/generation-floor.json'
};
export interface PublisherFileObservation { path: string; sha256: string; bytes: number; identity: string }
interface PublisherFile extends PublisherFileObservation { raw: Buffer }
export interface ProtectedPublisherPolicy extends PublisherPolicySnapshot { sources: PublisherFileObservation[] }

function fileIdentity(info: Awaited<ReturnType<typeof assertArchiveFile>>): string {
  return [info.dev, info.ino, info.mode, info.nlink, info.uid, info.gid, info.size, info.mtimeNs, info.ctimeNs].map(String).join(':');
}

/** Small protected-file reader: existing archive owner enforces Linux ownership/path/type/inode rules. */
export async function readPublisherFile(path: string, maximum: number, privateMode = true, collect = true): Promise<PublisherFile> {
  const file = await openArchiveInput(path);
  try {
    const before = await assertArchiveFile(file, path, maximum);
    if (privateMode) assert.equal(before.mode & 0o7777n, 0o600n, 'Private publisher file required');
    const chunks: Buffer[] = [], hash = createHash('sha256');
    let total = 0;
    for (;;) {
      const chunk = Buffer.alloc(Math.min(65_536, maximum - total + 1));
      const result = await file.read(chunk, 0, chunk.length, total);
      if (!result.bytesRead) break;
      total += result.bytesRead;
      assert(total <= maximum && BigInt(total) <= before.size, 'Publisher file changed size');
      const bytes = chunk.subarray(0, result.bytesRead);
      hash.update(bytes);
      if (collect) chunks.push(bytes);
    }
    assert.equal(BigInt(total), before.size);
    assertUnchanged(before, await assertArchiveFile(file, path, maximum));
    const raw = Buffer.concat(chunks);
    return { path, raw, sha256: hash.digest('hex'), bytes: total, identity: fileIdentity(before) };
  } finally { await file.close(); }
}

/** Copy candidate data, never code; retain same-open input and exclusive private output. */
export async function copyPublisherFile(source: string, destination: string, maximum: number): Promise<PublisherFileObservation> {
  const parent = await assertArchiveDirectory(dirname(destination), true), input = await openArchiveInput(source);
  try {
    const before = await assertArchiveFile(input, source, maximum), output = await createArchiveFile(destination);
    try {
      const hash = createHash('sha256');
      let total = 0;
      await output.chmod(0o600);
      for (;;) {
        const chunk = Buffer.alloc(65_536), result = await input.read(chunk, 0, chunk.length, total);
        if (!result.bytesRead) break;
        total += result.bytesRead;
        assert(total <= maximum && BigInt(total) <= before.size);
        const bytes = chunk.subarray(0, result.bytesRead);
        hash.update(bytes);
        await output.writeFile(bytes);
      }
      assert.equal(BigInt(total), before.size);
      assertUnchanged(before, await assertArchiveFile(input, source, maximum));
      await output.sync();
      const after = await assertArchiveFile(output, destination, maximum);
      assert.equal(after.size, before.size);
      assertSameDirectory(parent, await assertArchiveDirectory(dirname(destination), true));
      return { path: destination, sha256: hash.digest('hex'), bytes: total, identity: fileIdentity(after) };
    } finally { await output.close(); }
  } finally { await input.close(); }
}

export function assertPublisherPolicyIndependent(locations: PublisherPolicyLocations, distribution: string, store: string): void {
  const paths = [locations.authority, locations.policy, locations.floor];
  for (const path of paths) {
    assert(isAbsolute(path) && resolve(path) === path);
    for (const root of [distribution, store]) {
      const name = relative(root, path);
      assert(name === '..' || name.startsWith('..' + sep) || isAbsolute(name), 'Candidate-derived publisher trust refused');
    }
  }
  assert.equal(new Set(paths).size, 3);
}

/** Must run inside the common release mutation gate. Missing/disabled authority or floor always refuses. */
export async function readCurrentPublisherPolicy(locations: PublisherPolicyLocations): Promise<ProtectedPublisherPolicy> {
  const authority = await readPublisherFile(locations.authority, PUBLISHER_POLICY_LIMIT);
  const settings = publisherObject(JSON.parse(authority.raw.toString('utf8')), ['version', 'status', 'generation', 'policySha256']);
  assert.equal(settings.version, 1);
  assert.equal(settings.status, 'enabled', 'Publisher authority disabled');
  publisherPositive(settings.generation);
  publisherHash(settings.policySha256);
  assert(authority.raw.equals(publisherJson({ version: 1, status: 'enabled', generation: settings.generation, policySha256: settings.policySha256 })));
  const floorFile = await readPublisherFile(locations.floor, PUBLISHER_POLICY_LIMIT);
  const floor = publisherObject(JSON.parse(floorFile.raw.toString('utf8')), ['version', 'generation', 'minimumReleaseVersion']);
  assert.equal(floor.version, 1);
  publisherPositive(floor.generation);
  publisherVersion(floor.minimumReleaseVersion);
  assert(floorFile.raw.equals(publisherJson({ version: 1, generation: floor.generation, minimumReleaseVersion: floor.minimumReleaseVersion })));
  assert(settings.generation >= floor.generation, 'Publisher policy rolled below independent floor');
  const policyFile = await readPublisherFile(locations.policy, PUBLISHER_POLICY_LIMIT);
  assert.equal(policyFile.sha256, settings.policySha256, 'Current publisher policy digest differs');
  const snapshot: ProtectedPublisherPolicy = { policy: parseCurrentPublisherPolicy(policyFile.raw, settings.generation), policySha256: policyFile.sha256,
    minimumReleaseVersion: floor.minimumReleaseVersion, minimumGeneration: floor.generation,
    sources: [authority, policyFile, floorFile].map(({ path, sha256, bytes, identity }) => ({ path, sha256, bytes, identity })) };
  await assertCurrentPublisherPolicy(snapshot);
  return snapshot;
}

export async function assertCurrentPublisherPolicy(snapshot: ProtectedPublisherPolicy): Promise<void> {
  for (const previous of snapshot.sources) {
    const current = await readPublisherFile(previous.path, PUBLISHER_POLICY_LIMIT);
    assert.equal(current.identity, previous.identity, 'Publisher policy identity changed');
    assert.equal(current.sha256, previous.sha256, 'Publisher policy changed during guarded use');
  }
}
