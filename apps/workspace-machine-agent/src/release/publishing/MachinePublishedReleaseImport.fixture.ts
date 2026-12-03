// Synthetic fixture source only. Keys exist only in memory during an explicitly released future test.
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, writeFile, open, readlink, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { mock } from 'node:test';
import { exportMachineReleaseArchive } from '../archive/MachineReleaseArchive.js';
import { RELEASE_ENTRYPOINT, type MachineAgentReleaseManifest } from '../manifest/MachineAgentReleaseManifest.js';
import { MachinePublishedReleaseImports, type PublisherImportLocations, type PublisherMutationGate } from './MachinePublishedReleaseImport.js';
import { PUBLISHER_DOMAIN, publisherDigest, publisherJson, type PublishedDescriptor, type PublisherReleaseIntent } from '../MachinePublishedDistribution.js';

export const publisherNativeOptions = { skip: process.platform !== 'linux' || process.getuid?.() !== 0
  || process.versions.node.split('.')[0] !== '24' || !['x64', 'arm64'].includes(process.arch)
  ? 'requires actual Linux root/Node24; guards are not mocked' : false };
export class FixturePublisherGate implements PublisherMutationGate {
  private tail: Promise<void> = Promise.resolve();
  count = 0;
  before: (count: number) => Promise<void> = async () => {};
  after: (count: number) => Promise<void> = async () => {};

  async run<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.tail;
    let release = () => {};
    this.tail = new Promise<void>(resolve => { release = resolve; });
    await previous;
    const count = ++this.count;
    try { await this.before(count); const result = await operation(); await this.after(count); return result; }
    finally { release(); }
  }
}
export interface PublisherFixture {
  root: string;
  distribution: string;
  locations: PublisherImportLocations;
  imports: MachinePublishedReleaseImports;
  gate: FixturePublisherGate;
  intent: PublisherReleaseIntent;
  manifest: Buffer;
  descriptor: PublishedDescriptor;
  privateKey: KeyObject;
  publicKey: { keyId: string; state: 'active' | 'revoked'; spkiDerBase64: string };
}

export async function publisherFixture(): Promise<PublisherFixture> {
  const root = await mkdtemp('/root/gaia-publisher-import-');
  await chmod(root, 0o700);
  for (const name of ['source', 'distribution', 'store', 'authority', 'retained-floor']) await mkdir(join(root, name), { mode: 0o700 });
  const locations = { store: join(root, 'store'), authority: join(root, 'authority/authority.json'),
    policy: join(root, 'authority/policy.json'), floor: join(root, 'retained-floor/generation-floor.json') };
  const intent: PublisherReleaseIntent = { version: '1.2.3', sourceRevision: 'a'.repeat(40), sourceRef: 'refs/tags/v1.2.3',
    architecture: process.arch === 'x64' ? 'linux/amd64' : 'linux/arm64', nodeMajor: 24, protocolVersion: 1, agentStateVersion: 1 };
  const body = Buffer.from("throw new Error('SYNTHETIC FIXTURE DATA; NEVER LOAD');\n");
  const manifestValue: MachineAgentReleaseManifest = { formatVersion: 1, protocolVersion: 1, agentStateVersion: 1, nodeMajor: 24,
    architecture: intent.architecture, sourceRevision: intent.sourceRevision, imageId: 'sha256:' + 'b'.repeat(64), entrypoint: RELEASE_ENTRYPOINT,
    entries: [{ kind: 'directory', path: 'apps', mode: 0o755 }, { kind: 'directory', path: 'apps/workspace-machine-agent', mode: 0o755 },
      { kind: 'directory', path: 'apps/workspace-machine-agent/dist', mode: 0o755 },
      { kind: 'file', path: RELEASE_ENTRYPOINT, mode: 0o644, bytes: body.length, sha256: publisherDigest(body) }] };
  const manifest = publisherJson(manifestValue), source = join(root, 'source'), distribution = join(root, 'distribution');
  await mkdir(dirname(join(source, RELEASE_ENTRYPOINT)), { recursive: true, mode: 0o755 });
  for (const entry of manifestValue.entries) if (entry.kind === 'directory') await chmod(join(source, entry.path), entry.mode);
  await writeFile(join(source, RELEASE_ENTRYPOINT), body, { flag: 'wx', mode: 0o644 });
  await writeFile(join(source, 'release-manifest.json'), manifest, { flag: 'wx', mode: 0o600 });
  const archive = await exportMachineReleaseArchive(source, publisherDigest(manifest), distribution);
  const keys = generateKeyPairSync('ed25519'), der = keys.publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const publicKey = { keyId: 'sha256:' + publisherDigest(der), state: 'active' as const, spkiDerBase64: der.toString('base64') };
  const descriptor: PublishedDescriptor = { formatVersion: 1, product: 'workspace-machine-agent', signatureAlgorithm: 'Ed25519',
    signingKeyId: publicKey.keyId, ...intent, imageId: manifestValue.imageId,
    manifest: { file: 'release-manifest.json', sha256: publisherDigest(manifest), bytes: manifest.length },
    payload: { file: 'native-payload.tar', sha256: archive.sha256, bytes: archive.bytes } };
  const gate = new FixturePublisherGate(), fixture = { root, distribution, locations, gate, intent, manifest, descriptor,
    privateKey: keys.privateKey, publicKey, imports: new MachinePublishedReleaseImports(locations, gate) };
  await writePolicy(fixture);
  await writeFile(locations.floor, publisherJson({ version: 1, generation: 1, minimumReleaseVersion: '1.0.0' }), { flag: 'wx', mode: 0o600 });
  await writeFile(join(distribution, 'release-manifest.json'), manifest, { flag: 'wx', mode: 0o600 });
  await signFixture(fixture);

  return fixture;
}

export async function signFixture(f: PublisherFixture): Promise<void> {
  const bytes = publisherJson(f.descriptor);
  await writeFile(join(f.distribution, 'release-distribution.json'), bytes, { mode: 0o600 });
  await writeFile(join(f.distribution, 'release-distribution.sig'), sign(null, Buffer.concat([PUBLISHER_DOMAIN, bytes]), f.privateKey), { mode: 0o600 });
}

export async function writePolicy(f: PublisherFixture, changes: Record<string, unknown> = {}, generation = 1): Promise<void> {
  const raw = publisherJson({ version: 1, status: 'enabled', generation, product: 'workspace-machine-agent', keys: [f.publicKey],
    revokedManifestSha256: [], revokedDescriptorSha256: [], ...changes });
  await writeFile(f.locations.policy, raw, { mode: 0o600 });
  await writeFile(f.locations.authority, publisherJson({ version: 1, status: 'enabled', generation, policySha256: publisherDigest(raw) }), { mode: 0o600 });
}

export async function onlyOperation(f: PublisherFixture): Promise<string> {
  const names = await readdir(join(f.locations.store, 'operations'));
  assert.equal(names.length, 1);
  return join(f.locations.store, 'operations', names[0]);
}

export async function readFixtureJson(path: string): Promise<unknown> { return JSON.parse((await readFile(path)).toString('utf8')); }

/** Inject only the failure-journal write at the real FileHandle method; all other fixture I/O stays real. */
export async function failFailureJournalWrites(f: PublisherFixture): Promise<{ observed: { attempts: number }; restore(): void }> {
  const probe = await open(join(f.root, 'fault-probe'), 'wx', 0o600);
  const prototype = Object.getPrototypeOf(probe) as { writeFile: FileHandle['writeFile'] }, original = prototype.writeFile;
  await probe.close();
  const observed = { attempts: 0 };
  const replacement = mock.method(prototype, 'writeFile', async function(this: FileHandle, ...args: Parameters<FileHandle['writeFile']>) {
    const target = await readlink('/proc/self/fd/' + this.fd);
    if (target.startsWith(f.locations.store + '/operations/') && target.endsWith('/failure.json')) {
      observed.attempts++; throw Object.assign(new Error('SYNTHETIC failure-journal ENOSPC'), { code: 'ENOSPC' });
    }
    return Reflect.apply(original, this, args) as Promise<void>;
  });

  return { observed, restore: () => replacement.mock.restore() };
}

export async function failCompleteRecordSync(f: PublisherFixture): Promise<{ observed: { attempts: number }; restore(): void }> {
  const probe = await open(join(f.root, 'sync-fault-probe'), 'wx', 0o600);
  const prototype = Object.getPrototypeOf(probe) as { sync: FileHandle['sync'] }, original = prototype.sync;
  await probe.close();
  const observed = { attempts: 0 };
  const replacement = mock.method(prototype, 'sync', async function(this: FileHandle) {
    const target = await readlink('/proc/self/fd/' + this.fd);
    if (target.startsWith(f.locations.store + '/operations/') && target.endsWith('/complete.json')) {
      observed.attempts++; throw Object.assign(new Error('SYNTHETIC complete sync EIO'), { code: 'EIO' });
    }
    return Reflect.apply(original, this, []) as Promise<void>;
  });

  return { observed, restore: () => replacement.mock.restore() };
}
