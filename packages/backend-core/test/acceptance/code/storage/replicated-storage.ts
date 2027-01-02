import { hostExecutable } from '@gaia-framework/action-executor-core/checkout';
// Standalone proof. Requires Node 24, a compiled backend-core and Docker with a free bridge subnet.
import { execFileSync, fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes, randomUUID, generateKeyPairSync } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  existsSync,
  rmSync,
  renameSync,
  writeFileSync,
  readdirSync,
  appendFileSync,
} from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { Coordinator } from '../../../../build/src/modules/code/infrastructure/replication/Coordinator.js';
import { Journal, digest } from '../../../../build/src/modules/code/infrastructure/persistence/Journal.js';
import { once } from 'node:events';
import pg from 'pg';
import { createServer } from 'node:net';
import type { Task } from '../../../../build/src/modules/code/domain/Session.js';
import type { RoutineList } from '../host/routine-monitor.ts';
import { browserSession, loginOwner, type Pairing } from './replica-session.ts';

const large = process.argv.includes('--large');
const synchronous = process.argv.includes('--sync');

type Capabilities = { draftScope?: string; statusAlerts: boolean; statusWorkflows: boolean };
type TreePage = { files: string[]; next?: string };
type FileRevision = { path: string; content: string; revision: string };

const digestAt = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const fileCount = 20050;

function populate(folder: string) {
  mkdirSync(folder, { recursive: true });
  for (let i = 0; i < fileCount; i++) writeFileSync(join(folder, 'item-' + i + '.txt'), 'file ' + i + '\n');
  const big = join(folder, 'asset.bin');
  for (let i = 0; i < 72; i++) appendFileSync(big, randomBytes(1024 * 1024));
  return digestAt(big);
}

let checksum: string | undefined;
const replicatedIdentity = process.argv.includes('--replicate-identity');
const google = process.argv.includes('--google-fixture')
  ? await (await import('../identity/federated-session.ts')).fixture()
  : undefined;
const entra = process.argv.includes('--entra-fixture')
  ? await (await import('../identity/entra-session.ts')).entraFixture()
  : undefined;
const monitor = process.argv.includes('--monitor');
const withApi = !!entra || monitor || !!google || replicatedIdentity || process.argv.includes('--with-api');
let child: ChildProcess | undefined;
let port: number | undefined;

async function start(volume: string) {
  if (!port) {
    const probe = createServer();
    probe.listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const address = probe.address();
    assert.ok(address && typeof address !== 'string');
    port = address.port;
    await new Promise((r) => probe.close(r));
  }
  child = fork(fileURLToPath(new URL('../host/production-host.ts', import.meta.url)), [], {
    windowsHide: true,
    env: {
      ...process.env,
      LAB_ROOT: root,
      LAB_SYNC: synchronous ? 'yes' : 'no',
      LAB_ENTRA_JWK: entra?.jwk,
      LAB_MONITOR: monitor ? 'yes' : 'no',
      LAB_GOOGLE_PEM: google?.pem,
      LAB_IDENTITY: replicatedIdentity ? 'replicated' : 'sqlite',
      LAB_PORT: String(port),
      LAB_DISK: volume,
      LAB_SHA: checksum ?? '',
    },
    silent: true,
  });
  child.stdout?.resume();
  child.stderr?.resume();
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 210000);
  try {
    const options = { signal: abort.signal };
    const [message] = await Promise.race([once(child, 'message', options), once(child, 'exit', options)]);
    assert.equal(message, 'ready', 'Production test host did not start');
  } finally {
    clearTimeout(timeout);
    abort.abort();
  }
}

async function stop() {
  if (child?.exitCode === null && !child.killed) {
    const end = once(child, 'exit');
    child.kill();
    await end;
  }
}

function request() {
  assert.ok(port, 'Start the lab host before signing in');
  return loginOwner(root, port);
}

async function provision() {
  const source = join(root, 'source');
  mkdirSync(join(source, 'docs'), { recursive: true });
  writeFileSync(join(source, 'docs', 'testing.md'), '# Test instructions\n');
  const git = (...args: string[]) =>
    execute(
      'git',
      '-c',
      'core.autocrlf=false',
      '-c',
      'core.hooksPath=' + join(root, 'empty-hooks'),
      '-C',
      source,
      ...args,
    );
  git('init', '--initial-branch=develop');
  git('add', 'docs/testing.md');
  if (large) {
    checksum = populate(join(source, 'large'));
    git('add', 'large');
    console.log('Large fixture staged', fileCount, 'small files and 72 MiB binary');
  }
  git(
    '-c',
    'user.name=QA',
    '-c',
    'user.email=qa@example.test',
    'commit',
    '--quiet',
    '--no-gpg-sign',
    '-m',
    'Fixture',
  );
  git('init', '--bare', join(root, 'test-remote.git'));
  await start('disk-a');
  const { call, paired, wait, endpoint, web } = await request();
  const sessions: { federated: Awaited<ReturnType<typeof browserSession>>; codeAccess: string }[] = [];
  for (const provider of [google, entra]) {
    if (!provider) continue;
    const { nonce } = JSON.parse(readFileSync(root + '/qa.json', 'utf8'));
    const federated = await browserSession(
      await provider.login(endpoint, web, call, 'workspace-' + nonce + '@example.test'),
      endpoint,
      web,
    );
    const codeAccess = await federated.paired();
    sessions.push({ federated, codeAccess });
    await federated.call('/code/capabilities', undefined, codeAccess);
    console.log(
      provider === google
        ? 'Simulated Google identity linked and paired. Bad nonce and replay rejected.'
        : 'Simulated Microsoft identity linked and paired. Wrong tenant and scope denied.',
    );
  }
  const token = await paired();
  const issuedAt = Date.now();
  const conf = join(root, 'code.json');
  const original = readFileSync(conf, 'utf8');
  const deny = async (p: Promise<unknown>) =>
    assert.rejects(p, (e) => e instanceof Error && 'status' in e && (e.status === 401 || e.status === 403));
  const sub = await request();
  const linked = await sub.paired();
  const pairedCapabilities = await sub.call<Capabilities>('/code/capabilities', undefined, linked);
  assert.ok(pairedCapabilities.draftScope);
  assert.match(pairedCapabilities.draftScope, /^[0-9a-f]{64}$/);
  assert.equal((await call<Capabilities>('/code/capabilities')).draftScope, undefined);
  assert.equal(
    (await call<Capabilities>('/code/capabilities', undefined, token)).draftScope,
    pairedCapabilities.draftScope,
  );
  assert.equal(pairedCapabilities.statusAlerts, false);
  assert.equal(pairedCapabilities.statusWorkflows, false);
  await deny(sub.call('/code/sessions?origin=example', undefined, linked));
  assert.deepEqual((await sub.call<{ sessions: Task[] }>('/code/sessions?origin=example')).sessions, []);
  await sub.call('/auth/logout', {});
  await deny(sub.call('/code/capabilities', undefined, linked));
  await call('/code/capabilities', undefined, token);
  console.log('Parent session logout revoked linked access only');
  for (const property of [
    { roles: ['admin'] },
    { clients: ['unrelated'] },
    { minimumAssurance: 'phishing_resistant' },
    { deploymentId: 'other' },
  ]) {
    const next = JSON.parse(original);
    Object.assign(next.access, property);
    writeFileSync(conf, JSON.stringify(next));
    try {
      await deny(call('/code/capabilities', undefined, token));
      if (!property.deploymentId) await deny(call('/code/pairings', {}));
    } finally {
      writeFileSync(conf, original);
    }
  }
  console.log('Role, assurance and deployment changes denied');
  if (monitor) await (await import('../host/routine-monitor.ts')).verifyFailure(call, wait);
  const { routines } = await call<RoutineList>('/code/routines');
  const r = routines.find((r) => r.kind === 'checks');
  assert.ok(r, 'Expected checks routine');
  const attempt = { id: r.id, revision: r.revision, requestId: randomUUID() };
  const run = await call<Task>('/code/routines', attempt, token);
  const result = await wait(run.id);
  if (!result.review) console.log('Run failed', result.message?.slice(0, 140));
  assert.equal(result.review?.checks[0]?.status, 'passed');
  const tree = '/code/sessions/' + run.id + '/tree?limit=250';
  let cursor: string | undefined;
  if (large) {
    const first = await call<TreePage>(tree, undefined, token);
    assert.equal(first.files.length, 250);
    assert(first.next);
    cursor = first.next;
    const next = await call<TreePage>(tree + '&cursor=' + cursor, undefined, token);
    assert.equal(new Set(first.files.concat(next.files)).size, 500);
    const last = await call<TreePage>(tree + '&q=ITEM-20049.', undefined, token);
    assert.deepEqual(last.files, ['large/item-20049.txt']);
    await assert.rejects(call(tree + '&q=different&cursor=' + cursor, undefined, token), { status: 409 });
    console.log('Paged checked-out files and searched beyond the first 20,000 paths');
  }
  const file = await call<FileRevision>(
    '/code/sessions/' + run.id + '/file?path=docs%2Ftesting.md',
    undefined,
    token,
  );
  const edit = {
    path: file.path,
    version: result.version,
    revision: file.revision,
    content: file.content + '\nReplica test ' + uuid + '\n',
    requestId: randomUUID(),
  };
  const edited = await call<Task>('/code/sessions/' + run.id + '/file', edit, token);
  if (cursor) await assert.rejects(call(tree + '&cursor=' + cursor, undefined, token), { status: 409 });
  const receipt = await call<RoutineList>('/code/schedules', {
    ...attempt,
    requestId: randomUUID(),
    intervalMinutes: 120,
    limit: 2,
  });
  const schedule = receipt.routines.find((a) => a.id === r.id)?.schedule;
  assert(schedule);
  const soon = await call<Pairing>('/code/pairings', {});

  return async () => {
    await start('disk-b');
    if (replicatedIdentity) {
      await call('/code/capabilities', undefined, token);
      await deny(call('/code/capabilities', undefined, linked));
      await call('/code/capabilities');
      assert(!existsSync(join(root, 'candidate.sqlite')));
      console.log('Active and revoked credentials retained across identity database promotion');
    }
    for (const { federated, codeAccess } of sessions) {
      await federated.call('/code/capabilities', undefined, codeAccess);
      await federated.call('/auth/logout', {});
      await deny(call('/code/capabilities', undefined, codeAccess));
      console.log('Federated Code access restored and selectively revoked');
    }
    const second = await request();
    assert(!existsSync(join(root, 'disk-b', 'test-remote.git')));
    assert(Number.isFinite(Date.parse(soon.expiresAt)));
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, Date.parse(soon.expiresAt) - Date.now() + 80)),
    );
    await deny(second.call('/code/exchange', { code: soon.code }));
    const newToken = await second.paired();
    const after = await second.call<Task>('/code/routines', attempt, newToken);
    assert.equal(after.id, run.id);
    assert.equal(after.version, edited.version);
    const read = await second.call<FileRevision>(
      '/code/sessions/' + run.id + '/file?path=docs%2Ftesting.md',
      undefined,
      newToken,
    );
    assert.equal(read.content, edit.content);
    assert.equal(
      (await second.call<RoutineList>('/code/routines')).routines.find((a) => a.id === r.id)?.schedule?.id,
      schedule.id,
    );
    await second.call('/code/schedules', { ...attempt, requestId: randomUUID(), cancel: schedule.id });
    console.log('Restored to a fresh volume with exact unsaved content, version, idempotency and schedule');
    const path = '/code/sessions/' + run.id + '/actions';
    const operation = (action: 'rerun' | 'commit' | 'push', task: Task, optional: { body?: string } = {}) => {
      assert.ok(task.review);
      return {
        action,
        requestId: randomUUID(),
        version: task.version,
        revision: task.review.revision,
        ...optional,
      };
    };
    const refresh = await second.call<Task>(path, operation('rerun', after));
    const checked = await second.wait(refresh.id);
    assert.ok(checked.review);
    assert.equal(checked.review.checks[0].status, 'passed');
    assert.equal(checked.review.files.length, 1);
    const commit = operation('commit', checked, { body: 'Verify protected recovery' });
    await delay(Math.max(0, issuedAt + 61200 - Date.now()));
    await second.call('/code/capabilities', undefined, token);
    await deny(second.call(path, commit, token));
    await deny(call(path, commit));
    const fresh = await request();
    const saved = await fresh.call<Task>(path, commit);
    assert(saved.commitSha && !saved.pushed);
    assert.equal((await fresh.call<Task>(path, commit)).commitSha, saved.commitSha);
    const push = operation('push', saved);
    await deny(second.call(path, push, token));
    const published = await fresh.call<Task>(path, push);
    assert.equal(published.pushed, saved.commitSha);
    assert.equal((await fresh.call<Task>(path, push)).version, published.version);
    assert.equal(
      execute('git', '--git-dir=' + join(root, 'test-remote.git'), 'rev-parse', 'refs/heads/' + saved.branch),
      saved.commitSha,
    );
    console.log(
      'Expired approvals denied on human and paired sessions. Fresh login committed and pushed exactly once on recovered volume.',
    );

    await stop();
  };
}

const uuid = randomUUID().slice(0, 8),
  pw = randomUUID();
const execute = (cmd: 'git' | 'docker', ...args: string[]) =>
  execFileSync(hostExecutable(cmd, root), args, {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
const docker = (...args: string[]) => execute('docker', ...args);
const root = mkdtempSync(join(tmpdir(), 'gaia-code-lab-'));
const network = 'code-recovery-' + uuid,
  primary = 'code-active-' + uuid,
  secondary = 'code-standby-' + uuid,
  replacement = 'code-replacement-' + uuid;
const image = replicatedIdentity ? 'pgvector/pgvector:pg17' : 'postgres:17-alpine';

process.env.GAIA_CODE_REPLICA_KEY = randomBytes(32).toString('hex');
process.env.POSTGRES_PASSWORD = pw;
process.env.PGPASSWORD = pw;

const sql = (server: string, statement: string) =>
  docker('exec', server, 'psql', '-U', 'postgres', '-XAt', '-c', statement);

async function until(test: () => boolean | Promise<boolean>, title: string) {
  for (let i = 0; i < 80; i++) {
    try {
      if (await test()) return;
    } catch {
      // The replica can be unavailable while it restarts. Retry until the deadline.
    }
    await delay(400);
  }
  throw new Error(title);
}

const address = (server: string) => {
  const port = docker('port', server, '5432/tcp').split(':').at(-1);
  process.env.GAIA_CODE_COORDINATOR_URL = 'postgresql://postgres:' + pw + '@127.0.0.1:' + port + '/postgres';
};

async function seedStandby(leader: string, standby: string) {
  docker(
    'run',
    '--name',
    standby,
    '--network',
    network,
    '--memory',
    '280m',
    '-d',
    '-e',
    'PGDATA=/tmp/pg-recovery',
    '-e',
    'PGPASSWORD',
    '--user',
    'postgres',
    '-p',
    '127.0.0.1::5432',
    '--entrypoint',
    'sh',
    image,
    '-c',
    'pg_basebackup -h "$1" -U postgres -D "$PGDATA" -R -X stream -c fast && exec postgres -D "$PGDATA"',
    'sh',
    leader,
  );

  await until(() => sql(standby, 'select pg_is_in_recovery()') === 't', 'streaming standby');
}

function promote(server: string) {
  docker('exec', '--user', 'postgres', server, 'sh', '-c', 'pg_ctl -D "$PGDATA" promote -w -t 15');
  address(server);
}

// Set synchronous policy after each backup. A promoted standby cannot rely on
// the previous leader’s in-memory settings for the next generation of writes.
async function requireReplay(primary: string, secondary: string) {
  sql(primary, "ALTER SYSTEM SET synchronous_standby_names='FIRST 1 (*)'");
  sql(primary, "ALTER SYSTEM SET synchronous_commit='remote_apply'");
  sql(primary, 'SELECT pg_reload_conf()');
  await until(
    () =>
      sql(
        primary,
        "SELECT count(*) FROM pg_stat_replication WHERE state='streaming' AND sync_state='sync'",
      ) === '1',
    'synchronous standby',
  );
  assert.equal(sql(primary, 'SHOW synchronous_commit'), 'remote_apply');
  const client = new pg.Client({
    connectionString: process.env.GAIA_CODE_COORDINATOR_URL,
    application_name: 'ack_probe',
    query_timeout: 45000,
  });
  await client.connect();
  try {
    await client.query('DROP TABLE IF EXISTS ack_probe');
    await client.query('CREATE TABLE ack_probe (seq INTEGER PRIMARY KEY)');
    sql(secondary, 'SELECT pg_wal_replay_pause()');
    let acknowledged = false;
    const insert = client.query('INSERT INTO ack_probe VALUES(1)').then(() => {
      acknowledged = true;
    });
    try {
      await until(
        () =>
          sql(primary, "SELECT wait_event FROM pg_stat_activity WHERE application_name='ack_probe'") ===
          'SyncRep',
        'commit waiting for replay',
      );
      assert.equal(acknowledged, false);
      assert.equal(sql(secondary, 'SELECT count(*) FROM ack_probe'), '0');
    } finally {
      sql(secondary, 'SELECT pg_wal_replay_resume()');
      await insert;
    }
    assert.equal(sql(secondary, 'SELECT count(*) FROM ack_probe'), '1');
    console.log('Synchronous commit waited for standby replay, then acknowledged');
  } finally {
    await client.end();
  }
}

const tryMount = (volume: string, enabled = true) =>
  Coordinator.acquire('lab', join(root, volume), () => {}, enabled);
const subnetOption = process.env.GAIA_TEST_DOCKER_SUBNET;
let networkCreated = false;
try {
  docker('network', 'create', ...(subnetOption ? ['--subnet', subnetOption] : []), network);
  networkCreated = true;
  docker(
    'run',
    '--name',
    primary,
    '--network',
    network,
    '--memory',
    replicatedIdentity ? '768m' : '280m',
    '--rm',
    '-d',
    '-e',
    'POSTGRES_PASSWORD',
    '-p',
    '127.0.0.1::5432',
    image,
  );
  await until(
    () => docker('exec', primary, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres').includes('accepting'),
    'primary',
  );
  const subnet = docker('network', 'inspect', network, '--format', '{{(index .IPAM.Config 0).Subnet}}');
  assert.match(subnet, /^[.\d]+\/\d+$/);
  docker(
    'exec',
    primary,
    'sh',
    '-c',
    'echo "host replication postgres $1 scram-sha-256" >> "$PGDATA/pg_hba.conf"',
    'sh',
    subnet,
  );
  sql(primary, 'select pg_reload_conf()');
  await seedStandby(primary, secondary);
  address(primary);
  if (synchronous) await requireReplay(primary, secondary);
  if (replicatedIdentity) sql(primary, 'CREATE DATABASE code_identity');
  const approval = 'approved-' + randomUUID();
  const devicePolicy = { enabled: true, idleDays: 90, allowUntilRemoved: true };
  let paired: { id: string; token: string; challenge: string } | undefined;
  let verify;
  if (withApi) verify = await provision();
  else {
    const first = await tryMount('disk-a');
    const j = new Journal(join(root, 'disk-a'));
    const { replica } = first;
    assert.ok(replica);
    await replica.attach(j.db);

    await replica.write(async () => {
      if (large) checksum = populate(join(root, 'disk-a', 'large.git'));
      const initial = j.issue('owner', 'access', 'fixture', 'parent');
      const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const { x, y } = publicKey.export({ format: 'jwk' });
      const bytes = Buffer.concat([Buffer.from([4]), Buffer.from(x!, 'base64url'), Buffer.from(y!, 'base64url')]);
      const { id, verificationCode } = j.trusted.enroll('owner', digest(initial.token),
        { platform: 'macos', label: 'Replica', publicKey: bytes.toString('base64url') }, devicePolicy);
      j.trusted.approve('owner', { id, verificationCode, untilRemoved: true },
        { session: 'parent', authenticatedAt: new Date(), authority: 'fixture', scope: [] }, devicePolicy);
      paired = { id, ...j.trusted.proofs.challenge(id, false),
        token: j.issue('owner', 'access', 'fixture', 'device:' + id, 3600, new Date(), { deviceId: id }).token };
      j.reserve('owner', 'draft', approval, 'session');
      const release = replica.retain();
      await replica.write(() => j.finish('owner', 'draft', { revision: uuid }));
      assert.equal(sql(primary, 'select dirty from gaia_code_replicas'), 't');
      await release();
    });
    j.close();
    await first.close();
  }
  const lsn = sql(primary, 'select pg_current_wal_flush_lsn()');
  await until(
    () => sql(secondary, "select pg_last_wal_replay_lsn() >= '" + lsn + "'::pg_lsn") === 't',
    'WAL',
  );
  assert.equal(sql(secondary, "select dirty from gaia_code_replicas where cluster='lab'"), 'f');
  await stop();
  if (synchronous) docker('kill', primary);
  else docker('stop', '-t', '1', primary);
  promote(secondary);
  if (synchronous) {
    const deniedDirectory = join(root, 'unprotected');
    await assert.rejects(
      Coordinator.acquire('lab', deniedDirectory, () => {}, true, true),
      /requires a synchronous physical standby/,
    );
    assert(!existsSync(deniedDirectory));
    console.log('Strict mode refused the promoted primary before synchronous replay was configured');
    await seedStandby(secondary, replacement);
    await requireReplay(secondary, replacement);
    console.log('Replacement standby acknowledges replay before GAIA accepts new writes');
    let fenced = false;
    const probe = await Coordinator.acquire(
      'lab',
      join(root, 'disk-a'),
      () => {
        fenced = true;
      },
      true,
      true,
    );
    try {
      probe.assertActive();
      await probe.verifyLeadership();
      sql(secondary, "ALTER SYSTEM SET synchronous_commit='on'");
      sql(secondary, 'SELECT pg_reload_conf()');
      await until(() => sql(secondary, 'SHOW synchronous_commit') === 'on', 'unsafe policy loaded');
      await assert.rejects(probe.verifyLeadership(), /coordinator unavailable/);
      assert.equal(fenced, true);
      assert.throws(() => probe.assertActive(), /unavailable/);
      console.log('Strict coordinator stopped after replay policy downgrade');
    } finally {
      await probe.close();
      sql(secondary, "ALTER SYSTEM SET synchronous_commit='remote_apply'");
      sql(secondary, 'SELECT pg_reload_conf()');
      await until(
        () => sql(secondary, 'SHOW synchronous_commit') === 'remote_apply',
        'replay policy restored',
      );
    }
  }
  await assert.rejects(tryMount('disk-b', false), /replication is required/);
  if (verify) await verify();
  else {
    const second = await tryMount('disk-b');
    const restored = new Journal(join(root, 'disk-b'));
    assert.deepEqual(restored.prior('owner', 'draft', approval), {
      id: 'session',
      result: { revision: uuid },
    });
    if (large) {
      const recovered = join(root, 'disk-b', 'large.git');
      assert.equal(readdirSync(recovered).length, fileCount + 1);
      assert.equal(digestAt(join(recovered, 'asset.bin')), checksum);
      for (let i = 0; i < fileCount; i++)
        assert.equal(readFileSync(join(recovered, 'item-' + i + '.txt'), 'utf8'), 'file ' + i + '\n');
      const count = sql(secondary, "select count(*) from gaia_code_replica_chunks where cluster='lab'");
      console.log('Restored and verified 72 MiB binary and', fileCount, 'files with', count, 'chunks');
    }
    assert.ok(second.replica);
    await second.replica.attach(restored.db);
    assert.ok(paired);
    const { id, token, challenge } = paired;
    const active = restored.trusted.get(id, devicePolicy);
    assert.equal(active.untilRemoved, true);
    assert.equal(restored.credential(token, 'access').deviceId, id);
    assert.throws(() => restored.trusted.proofs.consume(id, active.publicKey,
      { challenge, signature: 'a'.repeat(86) }, false), { status: 409 });
    await second.replica.write(() => restored.trusted.remove('owner', id));
    restored.close();
    await second.close();
  }
  const marker = join(root, 'disk-b', 'replica.epoch');
  renameSync(marker, marker + '.pending');
  writeFileSync(marker, randomUUID());
  console.log('Promoted physical standby and restored protected receipt to fresh disk');
  await assert.rejects(tryMount('disk-a'), /generation/);

  const resumed = await Coordinator.acquire('lab', join(root, 'disk-b'), () => {}, true, synchronous);
  const journal = new Journal(join(root, 'disk-b'));
  assert.ok(resumed.replica);
  await resumed.replica.attach(journal.db);
  if (paired) {
    const { id, token } = paired;
    assert.throws(() => journal.trusted.get(id, devicePolicy), { status: 401 });
    assert.throws(() => journal.credential(token, 'access'), { status: 401 });
    console.log('Remembered device survived promotion. Removal invalidated the grant and access token across restarts.');
  }
  let dirtyEpoch: string | undefined;
  await resumed.replica.write(async () => {
    dirtyEpoch = readFileSync(join(root, 'disk-b', 'replica.epoch'), 'utf8');
    await assert.rejects(tryMount('disk-c'), /active/);
    journal.issue('qa', 'pair');
    if (synchronous) {
      journal.reserve('qa', 'post-promotion', approval, 'new-work');
      journal.finish('qa', 'post-promotion', { revision: uuid });
    }
  });
  assert.notEqual(readFileSync(join(root, 'disk-b', 'replica.epoch'), 'utf8'), dirtyEpoch);
  const blocked = resumed.replica.write(async () => {
    journal.issue('qa', 'pair');
    await resumed.close();
  });
  await assert.rejects(blocked);
  journal.close();
  await assert.rejects(tryMount('disk-c'), /stale/);
  const recovered = await tryMount('disk-b');
  const j2 = new Journal(join(root, 'disk-b'));
  assert.ok(recovered.replica);
  await recovered.replica.attach(j2.db);
  j2.close();
  await recovered.close();
  console.log('Concurrent admission denied, interrupted generation recovered on original volume');
  const full = await tryMount('disk-b');
  const journal3 = new Journal(join(root, 'disk-b'));
  assert.ok(full.replica);
  await full.replica.attach(journal3.db);
  const transient = join(root, 'disk-b', 'incomplete.git');
  await assert.rejects(
    full.replica.write(() => writeFileSync(transient, 'invalid')),
    /incomplete/,
  );
  rmSync(transient);
  await assert.rejects(
    full.replica.write(() => assert.fail('reopened failed checkpoint')),
    /Restart/,
  );
  journal3.close();
  await full.close();
  await assert.rejects(tryMount('disk-c'), /stale/);
  const healthy = await tryMount('disk-b');
  const journal4 = new Journal(join(root, 'disk-b'));
  assert.ok(healthy.replica);
  await healthy.replica.attach(journal4.db);
  journal4.close();
  await healthy.close();
  console.log('Incomplete checkpoint blocked subsequent changes until operator recovery');
  let active = secondary;
  if (synchronous) {
    assert.equal(sql(replacement, "SELECT dirty FROM gaia_code_replicas WHERE cluster='lab'"), 'f');
    docker('kill', secondary);
    promote(replacement);
    active = replacement;
    const successor = await tryMount('disk-after-second-loss');
    try {
      const restored = new Journal(join(root, 'disk-after-second-loss'));
      try {
        assert.deepEqual(restored.prior('qa', 'post-promotion', approval), {
          id: 'new-work',
          result: { revision: uuid },
        });
      } finally {
        restored.close();
      }
    } finally {
      await successor.close();
    }
    console.log('Second primary loss restored the post-promotion receipt on a new volume');
  }
  const key = process.env.GAIA_CODE_REPLICA_KEY;
  process.env.GAIA_CODE_REPLICA_KEY = randomBytes(32).toString('hex');
  await assert.rejects(tryMount('bad-key'), /generation/);
  process.env.GAIA_CODE_REPLICA_KEY = key;
  sql(active, 'update gaia_code_replicas set dirty=true');
  await assert.rejects(tryMount('absent'), /stale/);
  sql(
    active,
    'update gaia_code_replicas set dirty=false,snapshot=set_byte(snapshot,1,255-get_byte(snapshot,1))',
  );
  await assert.rejects(tryMount('corrupt'));
  assert(!existsSync(join(root, 'corrupt')));
  console.log('Stale volume, missing active generation, wrong key, corrupt backup all refused');
} finally {
  await stop();
  if (networkCreated) {
    for (const id of [primary, secondary, replacement])
      try {
        docker('stop', '-t', '1', id);
      } catch {
        // Continue cleanup if a container has already stopped.
      }
    for (const id of [secondary, replacement]) {
      try {
        docker('rm', '-v', id);
      } catch {
        // A previous recovery step may have removed the container.
      }
    }
  }
  try {
    if (networkCreated) docker('network', 'rm', network);
  } finally {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
    } catch (error) {
      console.error(
        'Fixture cleanup failed',
        error instanceof Error && 'code' in error ? error.code : 'unknown',
      );
      process.exitCode = 1;
    }
  }
}
