import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import {
  configureMachineRun, createMachineRunConfiguration, verifyMachineRunConfiguration,
  type MachineRunEnvironmentInput,
} from '../../../../acceptance/runs/machines/MachineRunEnvironment.ts';
import {
  loadPreparedMachineRunEnvironment, prepareMachineRunEnvironment, type PreparedMachineRunReference,
} from '../../../../acceptance/runs/machines/MachineRunPreparedEnvironment.ts';

import { WorkspaceMachinesSchema } from '../../../../../src/config/WorkspaceMachinesConfig.js';

const PUBLIC_TEST_CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIBZzCCARmgAwIBAgIUU99p1eWrKYxm9PD9Itpw9EWHeFYwBQYDK2VwMCkxJzAl
BgNVBAMMHmdhaWEtcHJlcGFyZWQtY29uZmlnLXVuaXQtdGVzdDAeFw0yNjEwMjUx
ODM5MTdaFw0zNjEwMjIxODM5MTdaMCkxJzAlBgNVBAMMHmdhaWEtcHJlcGFyZWQt
Y29uZmlnLXVuaXQtdGVzdDAqMAUGAytlcAMhACZicUOFn+zqBzscTKidWsexTE55
/My/QEt2+/i6j1T8o1MwUTAdBgNVHQ4EFgQUxQy1mio2uJc2SyE9xQZPfG2nWXgw
HwYDVR0jBBgwFoAUxQy1mio2uJc2SyE9xQZPfG2nWXgwDwYDVR0TAQH/BAUwAwEB
/zAFBgMrZXADQQBRg0CPCny+yQ+0+mgBSsfnTXxxs57YDBqH81iN/ADLklG4g1FP
edFKSobOr/gEwXoBAgE1OTKY8Jo+NpaveHoH
-----END CERTIFICATE-----
`;

const run = promisify(execFile);
const REVISION = 'fdd3ff60d2952096ff2413b6de17bf49c55766d2';
const FILES = ['machine-run-preparation.json', 'machine-run-environment.private.json', 'config.yaml', 'machine-run-prepared.json'];
const MESSAGE = 'Prepared machine run environment is unavailable';
interface Fixture { parent: string; input: MachineRunEnvironmentInput; reference: PreparedMachineRunReference }

function sha(value: Buffer | string): string { return createHash('sha256').update(value).digest('hex'); }

function bytes(value: unknown): Buffer { return Buffer.from(JSON.stringify(value) + '\n'); }

async function input(): Promise<{ parent: string; input: MachineRunEnvironmentInput }> {
  const parent = await mkdtemp(join(tmpdir(), 'gaia-prepared-'));
  return { parent, input: { directory: join(parent, 'api'), apiPort: 43121, authority: '192.0.2.2:43122',
    certificate: PUBLIC_TEST_CERTIFICATE,
    image: 'sha256:' + '1'.repeat(64), infrastructure: {
      DATABASE_TYPE: 'pg', POSTGRES_DATABASE_URL: '127.0.0.1', POSTGRES_PORT: '43123',
      POSTGRES_USER: 'gaia_acceptance', POSTGRES_PASSWORD: '2'.repeat(64),
      POSTGRES_DATABASE_NAME: 'gaia_fresh_' + '3'.repeat(32), POSTGRES_DATABASE_SSL_ENABLED: 'false',
      DATABASE_MIGRATIONS_MODE: 'auto', REDIS_ENABLED: 'true', REDIS_URL: 'redis://127.0.0.1:43124',
      REDIS_PASSWORD: '', REDIS_MODE: 'standalone', QUEUE_PROVIDER: 'bullmq', RUNS_QUEUE_ENABLED: 'true',
      RUNS_RECOVERY_QUEUE_ENABLED: 'true', GAIA_DEPLOYMENT_MODE: 'standalone', GAIA_PROCESS_ROLE: 'combined',
      GAIA_ROUTING_PROVIDER: 'redis', GAIA_RATE_LIMIT_PROVIDER: 'memory', GAIA_AUTONOMOUS_SOAK_ACCEPTANCE: 'true',
    } } };
}

async function fixture(): Promise<Fixture> {
  const fresh = await input();
  const reference = await prepareMachineRunEnvironment(fresh.input, { operationId: randomUUID(), sourceRevision: REVISION });
  return { ...fresh, reference };
}

async function snapshot(directory: string): Promise<string> {
  const rows = [];
  for (const name of (await readdir(directory)).sort()) {
    const stat = await lstat(join(directory, name));
    rows.push([name, sha(await readFile(join(directory, name))), stat.ino, stat.size, stat.mtimeMs]);
  }
  return sha(JSON.stringify(rows));
}

async function refused(reference: PreparedMachineRunReference): Promise<void> {
  await assert.rejects(loadPreparedMachineRunEnvironment(reference), error => error instanceof Error && error.message === MESSAGE);
}

async function saved(f: Fixture): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(f.input.directory, FILES[1]), 'utf8')) as Record<string, unknown>;
}

async function rebind(f: Fixture, file: string, contents: Buffer): Promise<PreparedMachineRunReference> {
  await writeFile(join(f.input.directory, file), contents);
  const receiptPath = join(f.input.directory, FILES[3]);
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8')) as Record<string, unknown>;
  const fields: Record<string, string> = { [FILES[0]]: 'intentSha256', [FILES[1]]: 'environmentSha256', [FILES[2]]: 'configurationSha256' };
  receipt[fields[file]] = sha(contents);
  const encoded = bytes(receipt);
  await writeFile(receiptPath, encoded);

  return { ...f.reference, receiptSha256: sha(encoded) };
}

describe('prepared MachineRunEnvironment (local preparation only; no services)', function () {
  this.timeout(120_000); // Windows exercises real DACL verification through fixed PowerShell calls.
  it('uses the actual builder without changing process.env or creating the directory', async () => {
    const f = await input(), before = sha(JSON.stringify(process.env));
    const built = await createMachineRunConfiguration(f.input);
    assert.ok(sha(JSON.stringify(process.env)) === before);
    await assert.rejects(lstat(f.input.directory), { code: 'ENOENT' });
    await verifyMachineRunConfiguration(f.input, built.environment, built.configuration);
    assert.ok(built.environment.GAIA_FRAMEWORK_CONFIG_DIR === f.input.directory);
    assert.ok(built.configuration.includes('workspace-machines:'));
  });
  it('keeps the existing configure wrapper usable with an existing directory', async () => {
    const f = await input(), old = { ...process.env };
    try {
      const result = await configureMachineRun({ ...f.input, directory: f.parent });
      assert.ok(process.env.WORKSPACE_EXECUTOR_JWT_SECRET === result.WORKSPACE_EXECUTOR_JWT_SECRET);
      assert.ok(process.env.GAIA_PROCESS_ROLE === 'combined');
      await verifyMachineRunConfiguration({ ...f.input, directory: f.parent }, result,
        await readFile(join(f.parent, 'config.yaml'), 'utf8'));
    } finally {
      for (const name of Object.keys(process.env)) delete process.env[name];
      Object.assign(process.env, old);
    }
  });
  it('prepares all four private files and reloads the exact complete configuration', async () => {
    const f = await fixture(), before = await snapshot(f.input.directory);
    const loaded = await loadPreparedMachineRunEnvironment(f.reference);
    assert.ok(sha(loaded.configuration) === sha(await readFile(join(f.input.directory, 'config.yaml'))));
    assert.ok(loaded.environment.AUTH_ACCESS_TOKEN_PRIVATE_KEY_PEM_BASE64.length > 0);
    assert.ok(loaded.environment.POSTGRES_PASSWORD === f.input.infrastructure.POSTGRES_PASSWORD);
    assert.ok((await snapshot(f.input.directory)) === before);
    assert.deepEqual((await readdir(f.input.directory)).sort(), [...FILES].sort());
  });
  it('generates independent purpose secrets and a password unrelated to the public owner email', async () => {
    const f = await fixture(), loaded = await loadPreparedMachineRunEnvironment(f.reference), env = loaded.environment;
    const names = ['PASSWORD_RESET_TOKEN_HMAC_KEY', 'EMAIL_CONFIRMATION_TOKEN_HMAC_KEY', 'IDENTITY_LINK_TOKEN_HMAC_KEY',
      'TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY', 'BLOB_STORAGE_DELIVERY_SIGNING_KEY',
      'VOICE_MEDIA_LIVEKIT_API_SECRET', 'WORKSPACE_EXECUTOR_JWT_SECRET'];
    const values = names.map(name => env[name]), emailNonce = env.INITIAL_OWNER_EMAIL.slice(8, -13);
    assert.ok(new Set(values).size === names.length);
    assert.ok(values.every(value => /^[a-f0-9]{64}$/.test(value) && !env.INITIAL_OWNER_EMAIL.includes(value)));
    assert.ok(!env.INITIAL_OWNER_PASSWORD.includes(emailNonce));
    assert.ok(env.AUTH_REFRESH_TOKEN_HMAC_KEY !== env.AUTH_CSRF_HMAC_KEY);
  });
  it('keeps mutable runtime outside the exact immutable bundle and never creates it during preparation/load', async () => {
    const f = await fixture(), runtime = join(f.parent, 'machine-run-runtime');
    const loaded = await loadPreparedMachineRunEnvironment(f.reference);
    assert.ok(loaded.environment.BLOB_STORAGE_FILESYSTEM_ROOT === join(runtime, 'blobs'));
    await assert.rejects(lstat(runtime), { code: 'ENOENT' });
    const before = await snapshot(f.input.directory);
    await mkdir(runtime, { mode: 0o700 });
    await writeFile(join(runtime, 'mutable-fixture'), 'later runtime content', { mode: 0o600 });
    await loadPreparedMachineRunEnvironment(f.reference);
    assert.ok((await snapshot(f.input.directory)) === before);
  });
  it('refuses a preexisting mutable runtime or a caller-selected outside runtime', async () => {
    const f = await input();
    await mkdir(join(f.parent, 'machine-run-runtime'));
    await assert.rejects(prepareMachineRunEnvironment(f.input, { operationId: randomUUID(), sourceRevision: REVISION }));
    await assert.rejects(lstat(f.input.directory), { code: 'ENOENT' });
    const other = await input();
    await assert.rejects(prepareMachineRunEnvironment({ ...other.input, runtimeDirectory: other.parent },
      { operationId: randomUUID(), sourceRevision: REVISION }));
    await assert.rejects(lstat(other.input.directory), { code: 'ENOENT' });
  });
  it('refuses an existing target and leaves the prepared configuration unchanged', async () => {
    const f = await fixture(), before = await snapshot(f.input.directory);
    await assert.rejects(prepareMachineRunEnvironment(f.input, { operationId: randomUUID(), sourceRevision: REVISION }),
      error => error instanceof Error && error.message === MESSAGE);
    assert.ok((await snapshot(f.input.directory)) === before);
  });
  for (const name of FILES) {
    it('refuses a missing ' + name + ' without recreating it', async () => {
      const f = await fixture(), path = join(f.input.directory, name);
      await rename(path, join(f.parent, 'retained-' + name));
      await refused(f.reference);
      await assert.rejects(lstat(path), { code: 'ENOENT' });
    });
  }
  it('refuses an extra file rather than adopting a partial or expanded inventory', async () => {
    const f = await fixture();
    await writeFile(join(f.input.directory, 'unknown.json'), '{}', { mode: 0o600 });
    await refused(f.reference);
  });
  it('requires the independently retained receipt hash and exact operation/revision', async () => {
    const f = await fixture();
    await refused({ ...f.reference, receiptSha256: '0'.repeat(64) });
    await refused({ ...f.reference, operationId: randomUUID() });
    await refused({ ...f.reference, sourceRevision: '0'.repeat(40) });
  });
  it('refuses changed configuration even when its outer digest and receipt are rebound', async () => {
    const f = await fixture(), original = await readFile(join(f.input.directory, 'config.yaml'));
    await refused(await rebind(f, 'config.yaml', Buffer.concat([original, Buffer.from('# changed\n')])));
  });
  for (const mutation of ['extra', 'missing', 'type', 'value'] as const) {
    it('refuses ' + mutation + ' saved environment fields after rebinding the outer hashes', async () => {
      const f = await fixture(), envelope = await saved(f), env = envelope.environment as Record<string, unknown>;
      if (mutation === 'extra') env.NODE_OPTIONS = '--require forbidden';
      if (mutation === 'missing') delete env.AUTH_CSRF_HMAC_KEY;
      if (mutation === 'type') env.PORT = 43121;
      if (mutation === 'value') env.WORKSPACE_EXECUTOR_ENABLED = 'false';
      await refused(await rebind(f, FILES[1], bytes(envelope)));
    });
  }
  it('refuses a changed source provenance even with an exact new receipt hash', async () => {
    const f = await fixture(), path = join(f.input.directory, FILES[3]);
    const receipt = JSON.parse(await readFile(path, 'utf8')) as { sources: Record<string, string> };
    receipt.sources.builder = '0'.repeat(64);
    const encoded = bytes(receipt);
    await writeFile(path, encoded);
    await refused({ ...f.reference, receiptSha256: sha(encoded) });
  });
  it('refuses intent provenance changes even when the receipt is rebound', async () => {
    const f = await fixture(), intent = JSON.parse(await readFile(join(f.input.directory, FILES[0]), 'utf8')) as { requestSha256: string };
    intent.requestSha256 = '0'.repeat(64);
    await refused(await rebind(f, FILES[0], bytes(intent)));
  });
  it('refuses extra receipt fields and noncanonical JSON', async () => {
    const f = await fixture(), path = join(f.input.directory, FILES[3]);
    const receipt = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
    receipt.extra = true;
    const encoded = bytes(receipt);
    await writeFile(path, encoded);
    await refused({ ...f.reference, receiptSha256: sha(encoded) });
    delete receipt.extra;
    const padded = Buffer.from(JSON.stringify(receipt, null, 2) + '\n');
    await writeFile(path, padded);
    await refused({ ...f.reference, receiptSha256: sha(padded) });
  });
  it('refuses a hard-linked retained environment file', async () => {
    const f = await fixture();
    await link(join(f.input.directory, FILES[1]), join(f.parent, 'retained-environment-alias'));
    await refused(f.reference);
  });
  it('refuses a file symlink on POSIX without following its retained target', async function () {
    if (process.platform === 'win32') return this.skip();
    const f = await fixture(), path = join(f.input.directory, FILES[1]), target = join(f.parent, 'retained-environment');
    await rename(path, target);
    await symlink(target, path);
    const before = sha(await readFile(target));
    await refused(f.reference);
    assert.ok(sha(await readFile(target)) === before);
  });
  it('requires 0700 directory and 0600 files on POSIX', async function () {
    if (process.platform === 'win32') return this.skip();
    const f = await fixture();
    await chmod(join(f.input.directory, FILES[1]), 0o644);
    await refused(f.reference);
    await chmod(join(f.input.directory, FILES[1]), 0o600);
    await chmod(f.input.directory, 0o755);
    await refused(f.reference);
  });
  it('refuses an ancestor symlink or junction before creating the target', async () => {
    const f = await input(), target = join(f.parent, 'target'), alias = join(f.parent, 'alias');
    await mkdir(target);
    await symlink(target, alias, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(prepareMachineRunEnvironment({ ...f.input, directory: join(alias, 'api') },
      { operationId: randomUUID(), sourceRevision: REVISION }));
    await assert.rejects(lstat(join(target, 'api')), { code: 'ENOENT' });
  });
  it('refuses a Windows file DACL expanded to Everyone', async function () {
    if (process.platform !== 'win32') return this.skip();
    const f = await fixture();
    const script = [
      "$ErrorActionPreference='Stop'",
      '$target=$env:GAIA_TEST_PRIVATE_PATH',
      '$acl=Get-Acl -LiteralPath $target',
      "$id=New-Object System.Security.Principal.SecurityIdentifier('S-1-1-0')",
      "$rule=New-Object System.Security.AccessControl.FileSystemAccessRule($id,'Read','Allow')",
      '$acl.AddAccessRule($rule);Set-Acl -LiteralPath $target -AclObject $acl',
    ].join('\n');
    await run('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, maxBuffer: 4096, env: { SystemRoot: 'C:\\Windows', WINDIR: 'C:\\Windows',
        GAIA_TEST_PRIVATE_PATH: join(f.input.directory, FILES[1]) } });
    await refused(f.reference);
  });
  it('refuses unexpected infrastructure keys before creating the preparation directory', async () => {
    const f = await input();
    f.input.infrastructure.NODE_OPTIONS = '--require forbidden';
    await assert.rejects(prepareMachineRunEnvironment(f.input, { operationId: randomUUID(), sourceRevision: REVISION }));
    await assert.rejects(lstat(f.input.directory), { code: 'ENOENT' });
  });
  it('does not include malformed secret content in an error', async () => {
    const f = await fixture(), envelope = await saved(f), env = envelope.environment as Record<string, string>;
    env.AUTH_ACCESS_TOKEN_PRIVATE_KEY_PEM_BASE64 = Buffer.from('SENSITIVE-SYNTHETIC-INVALID-KEY').toString('base64');
    await refused(await rebind(f, FILES[1], bytes(envelope)));
  });
  it('rejects malformed public certificate text through the actual machine configuration schema', () => {
    const result = WorkspaceMachinesSchema.safeParse({ callbackCaPem: '-----BEGIN CERTIFICATE-----\nfixture-only-not-a-real-certificate\n-----END CERTIFICATE-----\n' });
    assert.ok(!result.success);
  });
  it('cold loads without generation or parent configuration and validates the actual backend schema', async () => {
    const f = await fixture();
    const moduleUrl = new URL('../../../../acceptance/runs/machines/MachineRunPreparedEnvironment.ts', import.meta.url).href;
    const configUrl = new URL('../../../../../src/config/config.ts', import.meta.url).href;
    const program = [
      "import crypto from 'node:crypto'; import { syncBuiltinESMExports } from 'node:module';",
      'let generationCalls=0; const denied=()=>{generationCalls++;throw new Error("generation forbidden");};',
      'crypto.randomBytes=denied; crypto.generateKeyPairSync=denied; syncBuiltinESMExports();',
      'console.error=()=>{};',
      'try {',
      'const api=await import(' + JSON.stringify(moduleUrl) + ');',
      'const reference=' + JSON.stringify(f.reference) + ';',
      'const loaded=await api.loadPreparedMachineRunEnvironment(reference);',
      'const {readFile}=await import("node:fs/promises");const {join}=await import("node:path");',
      'const saved=JSON.parse(await readFile(join(reference.directory,"machine-run-environment.private.json"),"utf8"));',
      'Object.assign(process.env,loaded.environment);',
      'const {createConfigServiceFromFiles}=await import(' + JSON.stringify(configUrl) + ');',
      'createConfigServiceFromFiles({basePath:reference.directory,argv:[]});',
      'try{await api.prepareMachineRunEnvironment(saved.input,{operationId:reference.operationId,sourceRevision:reference.sourceRevision});throw new Error("duplicate accepted");}',
      'catch(error){if(error.message!=="' + MESSAGE + '")throw error;}',
      'if(generationCalls!==0)throw new Error("generation attempted");',
      'process.stdout.write(JSON.stringify({loaded:true,configurationValid:true,generationCalls}));',
      '}catch{process.stderr.write("cold prepared configuration verification failed");process.exitCode=1;}',
    ].join('\n');
    const result = await run(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', program], {
      maxBuffer: 4096, windowsHide: true, env: {
        SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: process.env.PATH,
        TEMP: process.env.TEMP, TMP: process.env.TMP,
      },
    });
    assert.equal(result.stderr, '');
    assert.deepEqual(JSON.parse(result.stdout), { loaded: true, configurationValid: true, generationCalls: 0 });
  });
});
