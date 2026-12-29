import { hostExecutable } from '@gaia-framework/action-executor-core/checkout';
import { partitionDrill, type PartitionControl } from './partition-drill.ts';
import {
  spawn,
  execFileSync,
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, cpSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, dirname, join } from 'node:path';
import { randomBytes, randomInt } from 'node:crypto';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { once } from 'node:events';

type Docker = (...args: string[]) => string;

const cluster = 'qa_' + randomBytes(8).toString('hex'),
  key = randomBytes(32).toString('hex'),
  pw = randomBytes(24).toString('hex'),
  name = 'site-' + cluster;
// Manual opt-in only. Use an SSH alias on a second disposable Docker Desktop host.
// Pass non-secret settings via the environment, never through the fixture archive.
const host = process.env.GAIA_TEST_CODE_SSH_TARGET;
const node = process.env.GAIA_TEST_CODE_REMOTE_NODE ?? 'node';
assert.equal(process.env.GAIA_TEST_CODE_PARTITION, 'two-disposable-hosts');
assert.ok(host, 'Provide the SSH target for the disposable host.');
assert.match(host, /^(?:\w[a-zA-Z0-9_.-]*@)?[a-zA-Z0-9][a-zA-Z0-9_.-]*$/);
assert.match(node, /^(?:node|\/[\w./-]+\/node)$/);
const args = [
  '-oBatchMode=yes',
  '-oStrictHostKeyChecking=yes',
  '-oExitOnForwardFailure=yes',
  '-oConnectTimeout=6',
  '-oServerAliveInterval=5',
  '-oServerAliveCountMax=2',
];
if (process.env.GAIA_TEST_CODE_SSH_KEY) args.push('-i', process.env.GAIA_TEST_CODE_SSH_KEY);
const cwd = mkdtempSync(join(tmpdir(), 'gaia-site-'));
const opt = { windowsHide: true, cwd, env: { ...process.env, PGPASSWORD: pw, POSTGRES_PASSWORD: pw } };

function prepare() {
  function copy(source: string, dest: string) {
    const path = join(cwd, dest);
    mkdirSync(dirname(path), { recursive: true });
    cpSync(source, path, { recursive: true, force: false, errorOnExist: true });
  }
  for (const mod of [
    'pg',
    'pg-cloudflare',
    'pg-connection-string',
    'pg-int8',
    'pg-pool',
    'pg-protocol',
    'pg-types',
    'pgpass',
    'postgres-array',
    'postgres-bytea',
    'postgres-date',
    'postgres-interval',
    'split2',
    'xtend',
  ]) {
    copy(resolve('node_modules', mod), 'node_modules/' + mod);
  }
  for (const part of [
    'domain/Activity',
    'domain/Organization',
    'domain/Session',
    'infrastructure/persistence/Journal',
    'infrastructure/persistence/TurnArchive',
    'infrastructure/persistence/WorkflowStore',
    'infrastructure/replication/Coordinator',
    'infrastructure/replication/StorageReplica',
    'infrastructure/replication/VolumeSnapshot',
  ]) {
    const js = 'build/src/modules/code/' + part + '.js';
    copy(resolve('packages/backend-core', js), js);
  }
  // The peer runs the same checkout tool resolution as the local fixture.
  const executor = 'packages/action-executor-core';
  for (const file of ['package.json', 'dist/checkout.js', 'dist/runtime/HostExecutable.js']) {
    copy(resolve(executor, file), 'node_modules/@gaia-framework/action-executor-core/' + file);
  }
  copy(resolve('packages/backend-core', entry), entry);
  writeFileSync(join(cwd, 'package.json'), '{"type":"module"}');
  run(hostExecutable('tar', cwd), ['-czf', 'seed.tgz', 'build', 'node_modules', 'test', 'package.json']);
  return readFileSync(join(cwd, 'seed.tgz'));
}

const run = (bin: string, a: string[], input?: string | Buffer) =>
  execFileSync(bin, a, { ...opt, input, encoding: 'utf8', timeout: 60000, stdio: 'pipe' }).trim();
const ssh = hostExecutable('ssh', cwd);
const remote = (s: string, input?: string | Buffer) =>
  run(ssh, [...args, host, 'export PATH=/usr/local/bin:$PATH; ' + s], input);
const quote = (s: string) => "'" + s.replaceAll("'", String.raw`'\''`) + "'";
const docker: Docker = (...a) => run(hostExecutable('docker', cwd), a),
  rd: Docker = (...a) => remote('docker ' + a.map(quote).join(' '));
const sql = (d: Docker, q: string) =>
  d('exec', name, 'psql', '-XAt', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', q);
const ready = async (f: () => boolean) => {
  let err;
  for (let i = 0; i < 90; i++) {
    try {
      if (f()) return;
    } catch (e) {
      err = e;
    }
    await delay(500);
  }
  throw err || new Error('timeout');
};
const port = (d: Docker) => {
  const value = Number(d('port', name, '5432/tcp').split(':').at(-1));
  assert.ok(Number.isInteger(value) && value > 0 && value <= 65535, 'Invalid forwarded port');
  return value;
};
const sockets: ChildProcess[] = [];
const tunnel = (mode: '-L' | '-R', p: number, q: number) => {
  const proc = spawn(ssh, [...args, '-NT', mode, '127.0.0.1:' + p + ':127.0.0.1:' + q, host], opt);
  sockets.push(proc);
  return proc;
};
const mount = (p: number, synchronous = true) =>
  JSON.stringify({
    url: 'postgresql://postgres:' + pw + '@127.0.0.1:' + p + '/postgres',
    key,
    cluster,
    synchronous,
  }) + '\n';
const sync = async (d: Docker) => {
  sql(d, "ALTER SYSTEM SET synchronous_standby_names='FIRST 1 (*)'");
  sql(d, "ALTER SYSTEM SET synchronous_commit='remote_apply'");
  sql(d, 'select pg_reload_conf()');
  await ready(() => sql(d, "SELECT sync_state FROM pg_stat_replication WHERE state='streaming'") === 'sync');
};
const image = 'postgres@sha256:d3244e8ce3f165ee3c93d9c4a4b1d0fe48b3a89e2287b717fdcbbde92d405065',
  entry = 'test/acceptance/code/storage/cross-host.ts';
const backup = (p: number) => [
  'run',
  '-d',
  '--platform',
  'linux/amd64',
  '--name',
  name,
  '--memory',
  '350m',
  '-p',
  '127.0.0.1::5432',
  '--user',
  'postgres',
  '-e',
  'PGDATA=/tmp/pg-recovery',
  '-e',
  'PGPASSWORD',
  '--entrypoint',
  'sh',
  image,
  '-c',
  'pg_basebackup -h host.docker.internal -p ' +
    p +
    ' -U postgres -D "$PGDATA" -R -X stream -c fast && exec postgres -D "$PGDATA"',
];
const promote = (d: Docker) =>
  d('exec', '--user', 'postgres', name, 'sh', '-c', 'pg_ctl -D "$PGDATA" promote -w -t 30');
let holder: ChildProcessWithoutNullStreams | undefined;
let stage = 'start';
let tmp: string | undefined;
try {
  const archive = prepare();
  tmp = remote('mktemp -d /tmp/gaia-site.XXXXXXXX');
  assert.match(tmp, /^\/tmp\/gaia-site\.[a-zA-Z0-9]{8}$/);
  remote('cd ' + tmp + ' && tar xzf -', archive);
  const mac = (step: string, p: number) =>
    remote('cd ' + tmp + ' && ' + node + ' ' + entry + ' ' + step, mount(p));
  const win = (step: string, p: number, s = true) => run(process.execPath, [entry, step], mount(p, s));
  docker(
    'run',
    '-d',
    '--name',
    name,
    '--memory',
    '350m',
    '-p',
    '127.0.0.1::5432',
    '-e',
    'POSTGRES_PASSWORD',
    'postgres:17-alpine',
  );
  await ready(() => docker('exec', name, 'pg_isready', '-h', '127.0.0.1').includes('accepting connections'));
  docker(
    'exec',
    name,
    'sh',
    '-c',
    'echo "host replication postgres all scram-sha-256" >> "$PGDATA/pg_hba.conf"',
  );
  sql(docker, 'SELECT pg_reload_conf()');
  const w = port(docker),
    rp = randomInt(39000, 39500),
    fp = rp + 600;
  const reverse = tunnel('-R', rp, w);
  await delay(1200);
  assert.equal(reverse.exitCode, null);
  stage = 'Seeding independent Mac replica';
  console.log(stage);
  remote('read -r PGPASSWORD; export PGPASSWORD; docker ' + backup(rp).map(quote).join(' '), pw + '\n');
  await ready(() => sql(rd, 'SELECT pg_is_in_recovery()') === 't');
  await sync(docker);
  const m = port(rd);
  stage = 'synchronous primary on Windows, Mac standby';
  console.log(stage);
  holder = spawn(process.execPath, [entry, 'seed'], opt);
  const closed = once(holder, 'close');
  holder.stderr.on('data', (b) =>
    console.log(String(b).replaceAll(pw, '...').replaceAll(key, '...').slice(-400)),
  );
  const lines = createInterface({ input: holder.stdout })[Symbol.asyncIterator]();
  const line = async (x: string) => {
    assert.equal((await Promise.race([lines.next(), delay(60000, undefined, { ref: false })]))?.value, x);
    console.log(x);
  };
  holder.stdin.write(mount(w));
  await line('READY');
  console.log(mac('blocked', rp));
  holder.stdin.write('primary-loss\n');
  await line('ARMED');
  stage = 'Partition the dedicated replication channel only';
  console.log(stage);
  const id = (d: Docker) => d('inspect', '--format', '{{.Id}}', name);
  const system = (d: Docker) => sql(d, 'select system_identifier from pg_control_system()');
  const epoch = (d: Docker) =>
    sql(
      d,
      "select epoch from gaia_code_replicas where cluster='" +
        cluster +
        "' and not dirty and snapshot is not null",
    );
  const lsn = sql(docker, 'select pg_current_wal_flush_lsn()');
  assert.match(lsn, /^[0-9A-F]+\/[0-9A-F]+$/);
  const replayed = () => sql(rd, "select pg_last_wal_replay_lsn() >= '" + lsn + "'::pg_lsn") === 't';
  await ready(replayed);
  const expected = { primary: id(docker), standby: id(rd), system: system(docker), epoch: epoch(docker) };
  const candidate = () => ({
    id: id(rd),
    system: system(rd),
    recovering: sql(rd, 'SELECT pg_is_in_recovery()') === 't',
    replayed: replayed(),
    clean: !!epoch(rd),
    epoch: epoch(rd),
  });
  const control: PartitionControl = {
    waitForLoss: () => ready(() => sql(docker, 'SELECT count(*) FROM pg_stat_replication') === '0'),
    applicationFenced: async () => {
      await line('FENCED');
      console.log('Time to fence in seconds', (Date.now() - cut) / 1000);
      console.log(mac('degraded', m));
      assert.equal(sql(docker, 'SELECT pg_is_in_recovery()'), 'f');
      return true;
    },
    standby: candidate,
    removePrimary: (target) => {
      assert.equal(target, id(docker));
      docker('stop', '-t', '5', target);
      assert.equal(docker('inspect', '--format', '{{.State.Running}}', target), 'false');
      return docker('rm', '-v', target);
    },
    primaryAbsent: (target) => docker('ps', '-aq', '--no-trunc', '--filter', 'id=' + target) === '',
    promote: (target) => {
      assert.equal(target, id(rd));
      stage = 'Old primary removed and confirmed absent, promoting verified Mac standby';
      console.log(stage);
      rd('exec', '--user', 'postgres', target, 'sh', '-c', 'pg_ctl -D "$PGDATA" promote -w -t 30');
    },
  };
  const recover = partitionDrill(expected, control);
  const cut = Date.now();
  const recovering = recover();
  reverse.kill();
  await recovering;
  stage = 'Seeding replacement Windows standby';
  console.log(stage);
  console.log(mac('degraded', m));
  const forward = tunnel('-L', fp, m);
  await delay(1200);
  assert.equal(forward.exitCode, null);
  docker(...backup(fp).map((a) => (a === image ? 'postgres:17-alpine' : a)));
  await ready(() => sql(docker, 'SELECT pg_is_in_recovery()') === 't');
  await sync(rd);
  stage = 'Resuming on Mac';
  console.log(stage);
  console.log(mac('resume', m));
  holder.stdin.end('release\n');
  assert.equal((await closed)[0], 0);
  console.log(win('stale', fp));
  console.log(win('verify', fp));
  stage = 'Removing Mac primary and recovering on clean Windows volume';
  console.log(stage);
  rd('rm', '-f', '-v', name);
  forward.kill();
  promote(docker);
  sql(docker, "ALTER SYSTEM SET synchronous_standby_names=''");
  sql(docker, 'select pg_reload_conf()');
  console.log(win('verify', port(docker), false));
  console.log('PASS partition plus cross-machine DB failover');
} catch (error) {
  const e = error instanceof Error ? error : new Error(String(error));
  const stderr = 'stderr' in e && (typeof e.stderr === 'string' || Buffer.isBuffer(e.stderr))
    ? e.stderr.toString() : undefined;
  console.log(
    'FAILED',
    stage,
    'code' in e ? e.code : undefined,
    'status' in e ? e.status : undefined,
    (stderr || e.message)
      .replaceAll(pw, '...')
      .replaceAll(key, '...')
      .slice(-360),
  );
  for (const d of [docker, rd])
    try {
      console.log(d('logs', '--tail', '3', name).replaceAll(pw, '...').slice(-300));
    } catch {
      // A failed startup may leave no container logs.
    }
  process.exitCode = 1;
} finally {
  holder?.kill();
  for (const p of sockets) p.kill();
  for (const d of [docker, rd])
    try {
      d('rm', '-f', '-v', name);
    } catch {
      // Keep cleaning up the second host if the first is offline.
    }
  if (tmp && /^\/tmp\/gaia-site\.[a-zA-Z0-9]{8}$/.test(tmp))
    try {
      remote('rm -rf -- ' + tmp);
    } catch {
      console.warn('Could not remove the temporary directory on the remote host.');
    }
  rmSync(cwd, { recursive: true, force: true, maxRetries: 4 });
}
