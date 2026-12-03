import 'reflect-metadata';
import { installationFixture } from './RecoverySourceConfigurationClient.test.fixture.js';
import assert from 'node:assert/strict';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import type { ClientRequest } from 'node:http';
import sinon from 'sinon';
import fs, { type BigIntStats } from 'node:fs';
import { createConfigService } from '../../../../src/config/config.js';
import {
  RecoverySourceConfigurationClient, coldAuthorityAddressLookup, prepareRecoveryOwnedConfigurationStartup,
  assertOriginalRecoveryOwnedConfigurationStartup
} from '../../../../src/shared/runtime/RecoverySourceConfigurationClient.js';
import { ColdConfigurationIssuerPayloadV2Schema, coldConfigurationIssuerV2Bytes } from '@gaia-framework/workspace-machine-protocol';
describe('RecoverySourceConfigurationClient qualified protected installation', () => {
  it('refuses every legacy version and recipient role without classification or admission transport', () => {
    for (const changed of [1, 2, 3, 'recipient'] as const) {
      const f = installationFixture();
      try {
        f.replace(changed === 'recipient' ? { ...f.input, startup: { ...f.input.startup, role: 'recipient' } }
          : { ...f.input, version: changed });
        assert.throws(() => RecoverySourceConfigurationClient.fromProtectedInstallation());
        assert.equal(f.opened.callCount, 1);
        assert.equal(f.close.callCount, 1);
      } finally { f.restore(); }
    }
  });
  it('reads the same complete original file and sole close before constructing the normal10001 client', () => {
    const f = installationFixture();
    try {
      const client = RecoverySourceConfigurationClient.fromProtectedInstallation();
      assert.equal(f.opened.callCount, 1);
      assert.equal(f.fstat.callCount, 2);
      assert.equal(f.close.callCount, 1);
      assert.equal(f.clear.callCount, 1);
      assert.deepEqual(f.cadences, [250]);
      assert.equal(f.close.firstCall.calledAfter(f.read.lastCall), true);
      assert.equal(client.custodyObservation().activeOriginalRequests, 0);
      client.closeObservations();
    } finally { f.restore(); }
  });
  it('rejects unsafe file/parent/type/principal and extra-input differences without a fallback endpoint', () => {
    for (const change of [
      (f: ReturnType<typeof installationFixture>) => { f.file.mode = 0o100644n; },
      (f: ReturnType<typeof installationFixture>) => { f.file.uid = 10001n; },
      (f: ReturnType<typeof installationFixture>) => { f.file.gid = 10002n; },
      (f: ReturnType<typeof installationFixture>) => { f.file.nlink = 2n; },
      (f: ReturnType<typeof installationFixture>) => { f.directory.mode = 0o40777n; },
      (f: ReturnType<typeof installationFixture>) => { f.replace({ ...f.input, servicePrincipal: { uid: 0, gid: 0 } }); },
      (f: ReturnType<typeof installationFixture>) => { f.replace({ ...f.input, legacyFallback: true }); },
      (f: ReturnType<typeof installationFixture>) => { f.replace(f.input, ''); },
    ]) {
      const f = installationFixture();
      try {
        change(f);
        assert.throws(() => RecoverySourceConfigurationClient.fromProtectedInstallation());
        assert(f.opened.callCount <= 1);
        assert.equal(f.close.callCount, f.opened.callCount);
      }
      finally { f.restore(); }
    }
  });
  it('preserves first actual read error identity after its positive sole original close', () => {
    const f = installationFixture(), first = new Error('CONTROLLED_PUBLIC_READ_FAILURE');
    try {
      f.read.callsFake(() => { throw first; });
      assert.throws(() => RecoverySourceConfigurationClient.fromProtectedInstallation(), error => error === first);
      assert.equal(f.opened.callCount, 1);
      assert.equal(f.close.callCount, 1);
      assert.equal(f.clear.callCount, 1);
    } finally { f.restore(); }
  });
  it('retains a private parser failure without emitting its input excerpt or a public raw cause', () => {
    const f = installationFixture();
    try {
      f.replaceRaw('{"tls":{"key":"SYNTHETIC_SECRET_NOT_FOR_LOGGING"},"version":INVALID}\n');
      assert.throws(() => RecoverySourceConfigurationClient.fromProtectedInstallation(), error => {
        assert(error instanceof Error);
        assert.equal(error.message, 'Protected independent issuer configuration refused');
        assert.equal(Object.hasOwn(error, 'cause'), false);
        assert.equal(JSON.stringify(error).includes('SYNTHETIC_SECRET_NOT_FOR_LOGGING'), false);
        assert.equal('originalErrorRetained' in error && error.originalErrorRetained, true);
        return true;
      });
      assert.equal(f.close.callCount, 1);
      assert.equal(f.clear.callCount, 1);
    } finally { f.restore(); }
  });
  it('retains an unacknowledged original close without retrying it or accepting its closed-looking metadata', () => {
    const f = installationFixture(), first = new Error('CONTROLLED_PUBLIC_CLOSE_FAILURE');
    try {
      f.close.callsFake(() => { throw first; });
      assert.throws(() => RecoverySourceConfigurationClient.fromProtectedInstallation(), error => error === first);
      assert.equal(f.opened.callCount, 1);
      assert.equal(f.close.callCount, 1);
      assert.equal(f.clear.callCount, 0);
      assert.deepEqual(f.cadences, [250]);
    } finally { f.restore(); }
  });
  it('refuses an original file replacement despite unchanged content length and closes only the actual returned fd', () => {
    const f = installationFixture();
    try {
      f.named.callsFake(((path: unknown) => ({
        ...(path === '/etc/gaia/recovery-owned-machine-authority.json'
          ? { ...f.file, ino: 99n } : f.directory)
      }) as BigIntStats) as typeof fs.lstatSync);
      assert.throws(() => RecoverySourceConfigurationClient.fromProtectedInstallation(), /identity/);
      assert.equal(f.opened.callCount, 1);
      assert.equal(f.close.callCount, 1);
      assert.equal(f.clear.callCount, 1);
    } finally { f.restore(); }
  });
});

describe('protected A-only issuer route selection', () => {
  it('retains the enrolled hostname while resolving only the first protected IP without DNS/failover', () => {
    const addresses = ['10.21.0.4', '10.21.0.5'], lookup = coldAuthorityAddressLookup('a.example.test', addresses);
    addresses[0] = '10.90.0.1';
    const values: unknown[][] = [];
    lookup('a.example.test', { family: 4 }, (...args) => { values.push(args); });
    lookup('a.example.test', { family: 4, all: true }, (...args) => { values.push(args); });
    assert.deepEqual(values, [[null, '10.21.0.4', 4], [null, [{ address: '10.21.0.4', family: 4 }]]]);
    lookup('foreign.example.test', { family: 4 }, error => { assert(error instanceof Error); });
    lookup('a.example.test', { family: 6 }, error => { assert(error instanceof Error); });
  });
  it('refuses missing/malformed/duplicate/loopback/link-local and unsorted routes before any transport', () => {
    for (const addresses of [[], ['127.0.0.1'], ['169.254.169.254'], ['224.0.0.1'], ['10.21.0.04'],
    ['10.21.0.4', '10.21.0.4'], ['10.21.0.5', '10.21.0.4']]) {
      assert.throws(() => coldAuthorityAddressLookup('a.example.test', addresses));
    }
  });
});

describe('source V4 genuine FIRST native-context producer', () => {
  for (const fault of [undefined, 'manager-before-request', 'boot-after-challenge', 'stdio-after-ACTIVE', 'delayed-upload-close'] as const) it('keeps original context and transport custody ' + String(fault), async () => {
    const f = installationFixture(), issuer = generateKeyPairSync('ed25519'), enrollmentId = '22222222-2222-4222-8222-222222222222',
      deploymentId = '11111111-1111-4111-8111-111111111111', sourceVmId = '33333333-3333-4333-8333-333333333333',
      input = { ...f.input, version: 4, deploymentId, enrollmentId, issuerPublicKey: issuer.publicKey.export({ format: 'jwk' }).x!, startup: { role: 'source', sourceVmId } },
      names = ['INVOCATION_ID', 'SYSTEMD_EXEC_PID', 'JOURNAL_STREAM'] as const, prior = new Map(names.map(name => [name, process.env[name]])),
      extra = new Map(['geteuid', 'getegid'].map(name => [name, Object.getOwnPropertyDescriptor(process, name)]));
    let link: sinon.SinonStub | undefined, transport: sinon.SinonStub | undefined, calls = 0, closed = 0, shiftBoot = false, shiftStdio = false;
    let originalTask: Promise<void> | undefined;
    let releaseUpload: (() => void) | undefined, enteredUpload!: () => void;
    const uploadHeld = new Promise<void>(resolve => { enteredUpload = resolve; });
    const closeFds: number[] = [], paths: string[] = [], uploads: Array<{ record: { process: { pid: number }; environment: Array<{ name: string; value: string }> }; executionContext: { nodeTask: { pid: number }; stdout: { dev: string; ino: string }; stderr: { dev: string; ino: string }; bootId: string; backendRecordSha256: string } }> = [];
    try {
      for (const name of ['geteuid', 'getegid']) Object.defineProperty(process, name, { value: () => 10001, configurable: true, writable: true });
      process.env.INVOCATION_ID = '1'.repeat(32);
      process.env.SYSTEMD_EXEC_PID = String(process.pid + (fault === 'manager-before-request' ? 1 : 0));
      delete process.env.JOURNAL_STREAM;
      f.replace(input);
      const installationBytes = Buffer.from(JSON.stringify(input) + '\n'), fds = new Map<unknown, number>([
        ['/etc/gaia/recovery-owned-machine-authority.json', 35], ['/proc/self/stat', 36], ['/proc/self/cgroup', 37], ['/proc/sys/kernel/random/boot_id', 38]]);
      const body = (fd: number): Buffer => fd === 35 ? installationBytes : fd === 36 ? Buffer.from(String(process.pid) + ' (synthetic current source) ' +
        ['R', String(process.ppid), ...Array.from({ length: 17 }, () => '0'), '12345'].join(' ') + '\n') :
        fd === 37 ? Buffer.from('0::/system.slice/gaia-backend.service\n') : Buffer.from((shiftBoot ? '44444444-4444-4444-8444-444444444444' : sourceVmId) + '\n');
      f.opened.callsFake(((path: unknown, flags: unknown) => {
        assert(fds.has(path), 'Only the fixed original installation and SELF paths may open');
        paths.push(String(path));
        assert.equal(flags, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        return fds.get(path)!;
      }) as typeof fs.openSync);
      f.read.callsFake(((fd: number, target: Buffer, offset: number, length: number, position: number) => {
        assert(fd >= 35 && fd <= 38);
        const bytes = body(fd), count = Math.max(0, Math.min(length, bytes.length - position));
        bytes.copy(target, offset, position, position + count);
        return count;
      }) as typeof fs.readSync);
      f.fstat.callsFake(((fd: number) => fd === 35 ? { ...f.file } : fd === 1 || fd === 2 ? {
        ...f.file, dev: 1n, ino: BigInt(fd === 1 ? 70 : shiftStdio ? 72 : 71),
        isFile: () => false, isFIFO: () => true, isSocket: () => false
      } : { ...f.file, dev: 9n, ino: BigInt(fd), mode: 0o100444n, size: 0n, isFile: () => true }) as typeof fs.fstatSync);
      f.close.callsFake(fd => {
        assert(fd >= 35 && fd <= 38, 'Original stdout/stderr are observed but never adopted/closed');
        closeFds.push(fd);
      });
      link = sinon.stub(fs, 'readlinkSync').callsFake(((path: unknown) => {
        assert(path === '/proc/self/fd/1' || path === '/proc/self/fd/2');
        return 'pipe:[' + (path === '/proc/self/fd/1' ? 70 : shiftStdio ? 72 : 71) + ']';
      }) as typeof fs.readlinkSync);
      transport = sinon.stub(https, 'request').callsFake(((options: https.RequestOptions) => {
        const request = new EventEmitter(), socket = new EventEmitter();
        Object.assign(request, {
          end(bytes: Buffer) {
            calls++;
            const original = JSON.parse(bytes.toString()), now = Date.now(),
              common = { version: 2, deploymentId, enrollmentId, sourceVmId, issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 30000).toISOString() },
              upload = options.path === '/v1/cold-authority/configuration-upload';
            if (upload) uploads.push(original);
            const contextSha = upload ? createHash('sha256').update(JSON.stringify(original.executionContext) + '\n').digest('hex') : original.executionContextSha256,
              payload = upload ? {
                ...common, profile: 'gaia-source-configuration-active-v2', uploadNonce: original.nonce,
                configurationRecordSha256: createHash('sha256').update(JSON.stringify(original.record) + '\n').digest('hex'), executionContextSha256: contextSha,
                validatedSha256: original.record.validatedSha256, sourceRuntimeInputSha256: '8'.repeat(64), enrollmentSha256: '7'.repeat(64), authorityRevision: 1, authorityEtag: '"actual-original-active"'
              } :
                { ...common, profile: 'gaia-source-configuration-challenge-v2', requestNonce: original.requestNonce, uploadNonce: '9'.repeat(64), configurationRecordSha256: original.configurationRecordSha256, executionContextSha256: contextSha },
              checked = ColdConfigurationIssuerPayloadV2Schema.parse(payload), raw = Buffer.from(JSON.stringify({ payload: checked, signature: sign(null, coldConfigurationIssuerV2Bytes(checked), issuer.privateKey).toString('base64url') }) + '\n'),
              response = Object.assign(new EventEmitter(), { statusCode: 200, complete: true, headers: { 'content-type': 'application/json', 'content-length': String(raw.length) } });
            queueMicrotask(() => {
              request.emit('socket', socket);
              request.emit('response', response);
              if (calls === 1 && fault === 'boot-after-challenge') shiftBoot = true;
              if (calls === 2 && fault === 'stdio-after-ACTIVE') shiftStdio = true;
              response.emit('data', raw);
              response.emit('end');
              response.emit('close');
              request.emit('close');
              if (calls === 2 && fault === 'delayed-upload-close') {
                releaseUpload = () => {
                  socket.emit('close');
                  closed++;
                };
                enteredUpload();
              } else {
                socket.emit('close');
                closed++;
              }
            });
          }
        });
        return request as ClientRequest;
      }) as typeof https.request);
      const config = createConfigService({
        objectStorage: {
          enabled: true, provider: 'azure', azure: {
            mode: 'recovery-owned', accountName: 'sourceacct', accountKey: 'SYNTHETIC_TEST_ONLY', container: 'media', recoveryOwned: {
              sourceAccount: 'sourceacct', recipientAccount: 'recipientacct', role: 'source',
              enrollmentId, generation: '1', writerOrigin: 'https://writer.example.test', readOrigin: 'https://read.example.test', containers: 'media', allowedReadOrigins: 'https://app.example.test',
              serverCertificateSha256: 'a'.repeat(64), tlsCa: 'synthetic-ca', tlsCertificate: 'synthetic-cert', tlsPrivateKey: 'synthetic-key'
            }
          }
        }
      }), original = prepareRecoveryOwnedConfigurationStartup(config);
      originalTask = original;
      if (fault === 'delayed-upload-close') {
        await uploadHeld;
        assert.equal(closed, 1);
        assert.throws(() => assertOriginalRecoveryOwnedConfigurationStartup(config), /SAME genuine/);
        assert.strictEqual(prepareRecoveryOwnedConfigurationStartup(config), original);
        assert(releaseUpload);
        const release = releaseUpload;
        releaseUpload = undefined;
        release();
        await original;
        assertOriginalRecoveryOwnedConfigurationStartup(config);
        assert.equal(closed, 2);
      } else if (fault) {
        await assert.rejects(original, /Original recovery-owned configuration startup refused/);
        assert.strictEqual(prepareRecoveryOwnedConfigurationStartup(config), original);
      }
      else {
        await original;
        assertOriginalRecoveryOwnedConfigurationStartup(config);
        assert.equal(uploads.length, 1);
        assert.equal(uploads[0].executionContext.nodeTask.pid, process.pid);
        assert.equal(uploads[0].executionContext.backendRecordSha256, createHash('sha256').update(JSON.stringify(uploads[0].record) + '\n').digest('hex'));
        assert.equal(uploads[0].executionContext.stdout.ino, '70');
        assert.equal(uploads[0].executionContext.stderr.ino, '71');
      }
      assert.equal(calls, fault === 'manager-before-request' ? 0 : fault === 'boot-after-challenge' ? 1 : 2);
      assert.equal(closed, calls);
      assert.equal(closeFds.length, f.opened.callCount);
      assert.equal(f.clear.callCount, f.opened.callCount + calls);
      assert.equal(f.timers.length, f.clear.callCount);
      assert.deepEqual(new Set(f.clear.getCalls().map(call => call.args[0])), new Set(f.timers));
      assert(paths.every(path => fds.has(path)));
      assert(closeFds.every(fd => fd >= 35 && fd <= 38));
    } finally {
      if (releaseUpload) {
        const release = releaseUpload;
        releaseUpload = undefined; // eslint-disable-line no-useless-assignment -- Clear the one-use release callback before invoking original cleanup.
        release();
      }
      if (originalTask) await originalTask.catch(() => undefined);
      transport?.restore();
      link?.restore();
      f.restore();
      for (const [name, descriptor] of extra) { if (descriptor) Object.defineProperty(process, name, descriptor); else Reflect.deleteProperty(process, name); }
      for (const name of names) {
        const value = prior.get(name);
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
    }
  });
});
