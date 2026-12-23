import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';
import { openLongevitySqlite } from '../../integration/subagents/support/longevity/SubagentLongevitySqlite.ts';
import { assertLongevityWorkspaceRunnersGone, readLongevityWorkspaceRunners, type LongevityWorkspaceRunner } from '../../integration/subagents/support/longevity/SubagentLongevityRunners.ts';

const execute = promisify(execFile);
const sourceRoots = ['packages/backend-core', 'packages/action-executor-core',
  'apps/workspace-executor', 'packages/core-sdk', 'packages/node-sdk', 'packages/browser-sdk',
  'packages/connected-device-protocol', 'packages/voice-media-runtime',
  'apps/backend', 'yarn.lock', 'package.json', '.yarnrc.yml'];
const buildRoots = ['packages/backend-core/build', 'packages/action-executor-core/dist', 'apps/workspace-executor/dist',
  'packages/core-sdk/build', 'packages/core-sdk/dist', 'packages/node-sdk/build', 'packages/node-sdk/dist', 'packages/browser-sdk/dist',
  'packages/connected-device-protocol/dist', 'packages/voice-media-runtime/dist'];

export async function freezeLongevitySource(root: string, workspaceImage?: string, profile: 'distributed' | 'standalone' = 'distributed') {
  const head = (await execute('git', ['rev-parse', 'HEAD'], { cwd: root, windowsHide: true })).stdout.trim();
  if (process.env.GAIA_SUBAGENT_LONGEVITY_EXPECTED_HEAD) assert.equal(head, process.env.GAIA_SUBAGENT_LONGEVITY_EXPECTED_HEAD);
  await execute('git', ['diff', '--quiet', 'HEAD', '--', ...sourceRoots], { cwd: root, windowsHide: true });
  const untracked = (await execute('git', ['ls-files', '--others', '--exclude-standard', ...sourceRoots], { cwd: root, windowsHide: true })).stdout.trim();
  assert.equal(untracked, '', 'Runtime and fixture sources must be committed before qualification');
  const files = (await execute('git', ['ls-files', ...sourceRoots], { cwd: root, windowsHide: true, maxBuffer: 4_194_304 })).stdout.trim().split(/\r?\n/);
  const sourceFileCount = files.length;
  const compiled: string[] = [];
  for (const directory of buildRoots) compiled.push(...await filesBelow(root, join(root, directory)));
  assert(compiled.some(file => file.replaceAll('\\', '/').startsWith('packages/backend-core/build/')), 'Compiled backend is required');
  const hashes = [];
  for (const file of [...new Set([...files, ...compiled])].sort()) hashes.push({ file, sha256: hash(await readFile(join(root, file))) });
  const images = [];
  for (const reference of [...(profile === 'distributed' ? ['pgvector/pgvector:pg18', 'redis:8'] : []), ...(workspaceImage ? [workspaceImage] : [])]) {
    const id = (await execute('docker', ['image', 'inspect', '--format', '{{.Id}}', reference], { windowsHide: true })).stdout.trim();
    assert(/^sha256:[a-f0-9]{64}$/.test(id)); images.push({ reference, id });
  }
  return { head, node: process.version, nodePath: process.execPath, nodeSha256: hash(await readFile(process.execPath)),
    sourceFileCount, compiledFileCount: compiled.length, absentBuildRoots: buildRoots.filter(directory => !compiled.some(file => file.replaceAll('\\', '/').startsWith(directory + '/'))), hashes, images };
}

export async function verifyLongevitySource(root: string, frozen: Awaited<ReturnType<typeof freezeLongevitySource>>) {
  assert.equal((await execute('git', ['rev-parse', 'HEAD'], { cwd: root, windowsHide: true })).stdout.trim(), frozen.head);
  assert.equal(hash(await readFile(process.execPath)), frozen.nodeSha256);
  for (const entry of frozen.hashes) assert.equal(hash(await readFile(join(root, entry.file))), entry.sha256, `Frozen source/build changed: ${entry.file}`);
  for (const image of frozen.images) assert.equal((await execute('docker', ['image', 'inspect', '--format', '{{.Id}}', image.reference], { windowsHide: true })).stdout.trim(), image.id);
}

export async function verifyLongevityWorkspaceImage(containerId: string, expectedImageId: string) {
  assert(/^[a-f0-9]{12,64}$/.test(containerId));
  assert.equal((await execute('docker', ['inspect', '--format', '{{.Image}}', containerId], { windowsHide: true })).stdout.trim(), expectedImageId);
}

async function filesBelow(root: string, directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  });
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await filesBelow(root, path));
    else if (entry.isFile()) files.push(relative(root, path));
  }
  return files;
}

/** Private full SQL failure bytes survive deletion of the exact disposable database container. */
export async function saveLongevityFailureDatabase(directory: string, profile: 'distributed' | 'standalone' = 'distributed'): Promise<void> {
  if (profile === 'standalone') {
    const database = openLongevitySqlite(join(directory, 'candidate.sqlite'), { readonly: true, fileMustExist: true });
    try { await database.backup(join(directory, 'longevity-failure.sqlite')); }
    finally { database.close(); }
    return;
  }
  const resources = JSON.parse(await readFile(join(directory, 'distributed-resources.json'), 'utf8')) as { postgres: string };
  assert(/^gaia-subagent-pg-[a-f0-9]{12}$/.test(resources.postgres));
  const dump = await execute('docker', ['exec', resources.postgres, 'pg_dump', '--username=gaia', '--dbname=gaia', '--no-owner', '--no-privileges'],
    { windowsHide: true, timeout: 60_000, maxBuffer: 67_108_864 });
  await writeFile(join(directory, 'longevity-failure.sql'), dump.stdout);
}

export async function assertLongevityOwnedGone(directory: string, processIds: number[], workspaceInventory: unknown,
  profile: 'distributed' | 'standalone' = 'distributed', expectedOriginal?: LongevityWorkspaceRunner) {
  const inventory = requireLongevityWorkspaceInventory(workspaceInventory);
  const resources = profile === 'distributed'
    ? JSON.parse(await readFile(join(directory, 'distributed-resources.json'), 'utf8')) as { postgres: string; redis: string } : undefined;
  const containers = parseLongevityContainerInventory((await execute('docker', ['ps', '--all', '--format', '{{.ID}} {{.Names}}'], { windowsHide: true })).stdout);
  for (const name of resources ? [resources.postgres, resources.redis] : []) {
    assert(/^gaia-subagent-(pg|redis)-[a-f0-9]{12}$/.test(name));
    assert(!containers.some(container => container.name === name), 'An exact owned disposable service remains');
  }
  const uniquePids = [...new Set(processIds)];
  for (const pid of uniquePids) {
    let alive = true;
    try { process.kill(pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') alive = false; else throw error; }
    assert(!alive, 'An owned API/worker process remains');
  }
  const volumes = new Set((await execute('docker', ['volume', 'ls', '--format', '{{.Name}}'], { windowsHide: true })).stdout.trim().split(/\r?\n/));
  const observed = profile === 'standalone' ? await readLongevityWorkspaceRunners(directory) : [];
  const historical = assertLongevityWorkspaceRunnersGone(inventory, observed, containers, expectedOriginal);
  for (const item of inventory) {
    if (item.priorRunnerId) assert(!containers.some(container => matchesLongevityContainerId(item.priorRunnerId!, container.id)), 'Owned workspace compute remains');
    if (!item.artifactsPreserved) for (const id of [item.storageId, item.stateStorageId]) if (id) assert(!volumes.has(id), 'Owned disposable storage remains');
  }
  return { ownedProcesses: uniquePids.length, distributedServices: resources ? 2 : 0, workspaces: inventory.length,
    ...historical, observedRunnerSha256: hash(JSON.stringify(observed)), allOwnedComputeGone: true };
}

export function requireLongevityWorkspaceInventory(value: unknown): Array<{
  id: string; priorRunnerId?: string | null; storageId?: string | null; stateStorageId?: string | null; artifactsPreserved: boolean;
}> {
  assert(Array.isArray(value), 'Owned workspace inventory must be captured successfully before cleanup certification');
  assert(value.length <= 16);
  for (const item of value) {
    assert(item && typeof item === 'object' && /^[a-f0-9-]{36}$/.test(item.id)
      && typeof item.artifactsPreserved === 'boolean', 'Canonical workspace cleanup receipt required');
    if (item.priorRunnerId != null) assert(/^[a-f0-9]{12,64}$/.test(item.priorRunnerId));
    if (item.storageId != null) assert.equal(item.storageId, `gaia-workspace-${item.id}`);
    if (item.stateStorageId != null) assert.equal(item.stateStorageId, `gaia-workspace-private-${item.id}`);
  }
  return value;
}

export function parseLongevityContainerInventory(output: string): Array<{ id: string; name: string }> {
  return output.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const fields = line.split(/\s+/);
    assert.equal(fields.length, 2, 'Docker inventory must contain exactly an ID and name');
    assert(/^[a-f0-9]{12,64}$/.test(fields[0]), 'Docker inventory must include a nonempty container ID');
    return { id: fields[0], name: fields[1] };
  });
}

export function matchesLongevityContainerId(owned: string, observed: string): boolean {
  assert(/^[a-f0-9]{12,64}$/.test(owned), 'The owned container ID must be exact and nonempty');
  assert(/^[a-f0-9]{12,64}$/.test(observed), 'The observed Docker ID must be nonempty');
  return owned === observed || observed.length === 12 && owned.slice(0, 12) === observed;
}

export function hash(value: string | Uint8Array): string { return createHash('sha256').update(value).digest('hex'); }
