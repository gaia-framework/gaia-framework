import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { cp, lstat, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import Docker from 'dockerode';
import { Redis } from 'ioredis';
import type { Knex } from 'knex';
import { machineRunHostExecutable, restoreMachineRunDatabase } from './MachineRunDatabaseBackup.ts';

interface BackupRestoreInput {
  directory: string; environment: Record<string, string>;
  postgresContainerId: string; redisContainerId: string; explicitlyEnabled: boolean
}

/** Owned, quiesced fixture recovery only. Original files/brokers are retained until proof. */
export class MachineRunBackupRestore {
  private readonly docker = new Docker();
  private restoredRedis?: Docker.Container;
  private restoredDatabase?: Knex;
  private readonly input: BackupRestoreInput;
  readonly directory: string;

  constructor(input: BackupRestoreInput) {
    assert(input.explicitlyEnabled && process.send);
    this.input = input;
    this.directory = join(input.directory, 'quiesced-backup');
  }

  async restore(db: Knex, workspaceId: string): Promise<Knex> {
    assert.match(workspaceId, /^[a-f0-9-]{36}$/);
    await mkdir(this.directory, { mode: 0o700 });
    await vmPhase('restore-quiesce', workspaceId);
    const local = await this.captureLocal();
    const environment = { ...this.input.environment };
    await writeFile(join(this.directory, 'environment.json'), JSON.stringify(environment), { mode: 0o600, flag: 'wx' });
    const database = await restoreMachineRunDatabase({ db, environment, containerId: this.input.postgresContainerId, directory: this.directory });
    this.restoredDatabase = database.db;
    const redisUrl = await this.restoreRedis(environment.REDIS_URL);
    await this.restoreLocal(local);
    const saved = JSON.parse(await readFile(join(this.directory, 'environment.json'), 'utf8')) as Record<string, string>;
    assertRestoredFixtureEnvironment(saved, environment);
    for (const key of Object.keys(environment)) delete process.env[key];
    Object.assign(process.env, saved, { POSTGRES_DATABASE_NAME: database.database, REDIS_URL: redisUrl, DATABASE_MIGRATIONS_MODE: 'validate' });
    await vmPhase('restore-data', workspaceId);
    await writeFile(join(this.directory, 'restored.json'), JSON.stringify({
      kind: 'QUIESCED_FULL_FIXTURE_RESTORE',
      sourceDatabase: environment.POSTGRES_DATABASE_NAME, restoredDatabase: database.database,
      applicationTables: database.tables, applicationRows: database.rows, local,
      sameLogicalOwnerAndRestoredFixtureCredentials: true, originalRealUserCredentialsRestored: false,
      limits: ['Synthetic original logical owner was created before this real backup; not original production user credentials',
        'Same owned PostgreSQL server, separate empty database; global roles/server configuration are prerequisites',
        'VM durable files restore at identical daemon-visible paths; stopped Unix action sockets are deliberately omitted'],
    }, null, 2), { mode: 0o600, flag: 'wx' });

    return database.db;
  }

  async startAgent(workspaceId: string): Promise<void> { await vmPhase('restore-start-agent', workspaceId); }

  async close(preserve: boolean): Promise<void> {
    await this.restoredDatabase?.destroy();
    if (!preserve && this.restoredRedis) {
      const id = this.restoredRedis.id;
      await this.restoredRedis.remove({ force: true, v: true });
      await assert.rejects(this.docker.getContainer(id).inspect(), (error: { statusCode?: number }) => error.statusCode === 404);
    }
  }

  private async captureLocal() {
    const names = ['config.yaml', 'blobs'];
    const records = await localInventory(this.input.directory, names);
    await mkdir(join(this.directory, 'local'), { mode: 0o700 });
    for (const name of names) await cp(join(this.input.directory, name), join(this.directory, 'local', name), { recursive: true, dereference: false, force: false, errorOnExist: true });
    assert.deepEqual(await localInventory(join(this.directory, 'local'), names), records);
    await writeFile(join(this.directory, 'local-manifest.json'), JSON.stringify(records, null, 2), { mode: 0o600 });

    return records;
  }

  private async restoreLocal(records: Awaited<ReturnType<typeof localInventory>>): Promise<void> {
    await mkdir(join(this.directory, 'original-local'), { mode: 0o700 });
    for (const name of ['config.yaml', 'blobs']) {
      await rename(join(this.input.directory, name), join(this.directory, 'original-local', name));
      await cp(join(this.directory, 'local', name), join(this.input.directory, name), { recursive: true, dereference: false, force: false, errorOnExist: true });
    }
    assert.deepEqual(await localInventory(this.input.directory, ['config.yaml', 'blobs']), records);
  }

  private async restoreRedis(sourceUrl: string): Promise<string> {
    const original = this.docker.getContainer(this.input.redisContainerId), before = await original.inspect();
    assert.equal(before.Config.Labels?.['gaia.acceptance'], 'durable-run-api');
    const client = new Redis(sourceUrl, { maxRetriesPerRequest: 2 });
    try { assert.equal(await client.save(), 'OK'); } finally { client.disconnect(); }
    const archive = await archiveBytes(await original.getArchive({ path: '/data/dump.rdb' }));
    await writeFile(join(this.directory, 'redis-rdb.tar'), archive, { mode: 0o600, flag: 'wx' });
    await original.stop({ t: 20 });
    assert.equal((await original.inspect()).State.Running, false);
    const restored = await this.docker.createContainer({
      name: 'gaia-restored-run-redis-' + randomUUID(), Image: before.Image,
      Cmd: before.Config.Cmd, ExposedPorts: { '6379/tcp': {} }, Labels: { 'gaia.acceptance': 'restored-machine-run' },
      HostConfig: { PortBindings: { '6379/tcp': [{ HostIp: '127.0.0.1', HostPort: '' }] } }
    });
    this.restoredRedis = restored;
    await writeFile(join(this.directory, 'restored-redis-resource.json'), JSON.stringify({ id: restored.id, sourceId: before.Id, image: before.Image }), { mode: 0o600 });
    await restored.putArchive(archive, { path: '/data' });
    await restored.start();
    const details = await restored.inspect(), port = details.NetworkSettings.Ports['6379/tcp']?.[0]?.HostPort;
    await writeFile(join(this.directory, 'restored-redis-live.json'), JSON.stringify({
      id: restored.id,
      volumes: details.Mounts.filter(mount => mount.Type === 'volume').map(mount => mount.Name)
    }), { mode: 0o600, flag: 'wx' });
    assert(port);
    const url = `redis://127.0.0.1:${port}`, check = new Redis(url, { maxRetriesPerRequest: 10 });
    try { assert.equal(await check.ping(), 'PONG'); } finally { check.disconnect(); }
    const actual = await archiveBytes(await restored.getArchive({ path: '/data/dump.rdb' }));
    // Compare the RDB member itself; Docker's tar metadata can differ.
    await writeFile(join(this.directory, 'redis-restored-rdb.tar'), actual, { mode: 0o600, flag: 'wx' });
    const member = (name: string) => execFileSync(machineRunHostExecutable('tar'), ['-xOf', join(this.directory, name), 'dump.rdb'], { maxBuffer: 64 * 1024 ** 2 });
    assert.deepEqual(member('redis-restored-rdb.tar'), member('redis-rdb.tar'));

    return url;
  }
}

async function localInventory(root: string, names: string[]) {
  const records: Array<{ path: string; kind: string; sha256?: string }> = [];
  async function visit(name: string): Promise<void> {
    const file = join(root, name), info = await lstat(file);
    assert(!info.isSymbolicLink());
    if (info.isDirectory()) {
      records.push({ path: name, kind: 'directory' });
      for (const child of (await readdir(file)).sort()) { await visit(join(name, child)); }
      return;
    }
    assert(info.isFile() && info.nlink === 1);
    records.push({ path: name, kind: 'file', sha256: createHash('sha256').update(await readFile(file)).digest('hex') });
  }
  for (const name of names) await visit(name);
  return records;
}

async function archiveBytes(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    assert(size <= 64 * 1024 ** 2);
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

async function vmPhase(kind: string, workspaceId: string): Promise<void> {
  process.send!({ kind, workspaceId });
  const [message] = await once(process, 'message') as [{ kind?: string }];
  assert.equal(message.kind, kind + '-ok');
}

export function assertRestoredFixtureEnvironment(actual: Record<string, string>, expected: Record<string, string>): void {
  const checksum = (value: Record<string, string>) => createHash('sha256')
    .update(JSON.stringify(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)))).digest('hex');
  assert.equal(checksum(actual), checksum(expected), 'Restored private fixture environment changed');
}
