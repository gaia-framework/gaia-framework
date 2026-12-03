import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import fs, { type BigIntStats, type Stats, type StatOptions } from 'node:fs';
import https from 'node:https';
import type { ClientRequest } from 'node:http';
import { EventEmitter } from 'node:events';
import sinon from 'sinon';
import { ColdConfigurationIssuerPayloadV2Schema, coldConfigurationIssuerV2Bytes } from '@gaia-framework/workspace-machine-protocol';
import { createConfigService } from '../../../../src/config/config.js';
import { prepareRecoveryOwnedConfigurationStartup, originalRecoveryOwnedConfigurationClient } from '../../../../src/shared/runtime/RecoverySourceConfigurationClient.js';
const uuid = (number: number) => '00000000-0000-0000-0000-' + String(number).padStart(12, '0');

/** Controlled file/timer boundaries exercise the actual reader, not real kernel ACL or event-loop qualification. */
export function installationFixture() {
  const issuer = generateKeyPairSync('ed25519');
  const input = {
    version: 4, startup: { role: 'source', sourceVmId: uuid(3) }, purpose: 'qualified-deployment-independent-machine-authority',
    servicePrincipal: { uid: 10001, gid: 10001 }, deploymentId: uuid(1), enrollmentId: uuid(2),
    origin: 'https://a.example.test:9443', addresses: ['10.21.0.4'], serverCertificateSha256: 'a'.repeat(64),
    issuerPublicKey: issuer.publicKey.export({ format: 'jwk' }).x!,
    tls: { ca: 'controlled-ca', cert: 'controlled-certificate', key: 'controlled-private-test-input' }
  };
  let bytes = Buffer.from(JSON.stringify(input) + '\n');
  const file: BigIntStats = {
    dev: 1n, ino: 2n, mode: 0o100440n, uid: 0n, gid: 10001n, nlink: 1n,
    size: BigInt(bytes.length), mtimeNs: 3n, ctimeNs: 4n,
    rdev: 0n, blksize: 4096n, blocks: 1n, atimeMs: 0n, mtimeMs: 0n, ctimeMs: 0n, birthtimeMs: 0n,
    atimeNs: 0n, birthtimeNs: 0n, atime: new Date(0), mtime: new Date(0), ctime: new Date(0), birthtime: new Date(0),
    isFile: () => true, isSymbolicLink: () => false, isDirectory: () => false,
    isBlockDevice: () => false, isCharacterDevice: () => false, isFIFO: () => false, isSocket: () => false
  };
  const directory = { ...file, mode: 0o40755n, gid: 0n, isFile: () => false, isDirectory: () => true };
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const [name, value] of Object.entries({
    platform: 'linux', getuid: (): number => 10001,
    getgid: (): number => 10001, getgroups: (): number[] => [10001]
  })) {
    descriptors.set(name, Object.getOwnPropertyDescriptor(process, name));
    Object.defineProperty(process, name, { value, configurable: true, writable: true });
  }
  const sandbox = sinon.createSandbox(), cadences: number[] = [], timers: object[] = [];
  sandbox.stub(globalThis, 'setInterval').callsFake(((_callback: unknown, delay: number) => {
    cadences.push(delay);
    const timer = { controlledOnly: true, id: timers.length };
    timers.push(timer);
    return timer;
  }) as unknown as typeof setInterval);
  const clear = sandbox.stub(globalThis, 'clearInterval');
  const opened = sandbox.stub(fs, 'openSync').callsFake(((path: unknown, flags: unknown) => {
    assert.equal(path, '/etc/gaia/recovery-owned-machine-authority.json');
    assert.equal(flags, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    return 35;
  }) as typeof fs.openSync);
  const read = sandbox.stub(fs, 'readSync').callsFake(((...args: unknown[]) => {
    assert.equal(args[0], 35);
    assert(Buffer.isBuffer(args[1]));
    const target = args[1], offset = Number(args[2]), size = Number(args[3]), position = Number(args[4]);
    assert(Number.isSafeInteger(position) && position >= 0);
    const count = Math.max(0, Math.min(size, bytes.length - position));
    bytes.copy(target, offset, position, position + count);
    return count;
  }) as typeof fs.readSync);
  function controlledFstat(fd: number, options?: StatOptions & { bigint?: false }): Stats;
  function controlledFstat(fd: number, options: StatOptions & { bigint: true }): BigIntStats; // eslint-disable-line no-redeclare -- TypeScript overloads match the native fstatSync signatures.
  function controlledFstat(fd: number, options?: StatOptions): Stats | BigIntStats; // eslint-disable-line no-redeclare -- TypeScript overloads match the native fstatSync signatures.
  function controlledFstat(fd: number, options?: StatOptions): Stats | BigIntStats { // eslint-disable-line no-redeclare -- TypeScript overloads match the native fstatSync signatures.
    assert.equal(fd, 35);
    assert.equal(options?.bigint, true);
    return { ...file };
  }
  const fstat = sandbox.stub(fs, 'fstatSync').callsFake(controlledFstat);
  const named = sandbox.stub(fs, 'lstatSync').callsFake(((path: unknown) => {
    return { ...(path === '/etc/gaia/recovery-owned-machine-authority.json' ? file : directory) } as BigIntStats;
  }) as typeof fs.lstatSync);
  const close = sandbox.stub(fs, 'closeSync').callsFake(fd => { assert.equal(fd, 35); });

  return {
    input, issuer, file, directory, opened, read, fstat, named, close, clear, cadences, timers,
    replace(value: unknown, suffix = '\n') {
      bytes = Buffer.from(JSON.stringify(value) + suffix);
      file.size = BigInt(bytes.length);
    },
    replaceRaw(value: string) {
      bytes = Buffer.from(value);
      file.size = BigInt(bytes.length);
    },
    restore() {
      sandbox.restore();
      for (const [name, descriptor] of descriptors) {
        if (descriptor) Object.defineProperty(process, name, descriptor);
        else Reflect.deleteProperty(process, name);
      }
    }
  };
}


/** Checked V4 fixture wiring; controlled native/HTTP ports never claim live authority. */
export async function preparedSourceConfigurationFixture(input: unknown) {
  const f = installationFixture(), names = ['INVOCATION_ID', 'SYSTEMD_EXEC_PID', 'JOURNAL_STREAM'] as const,
    prior = new Map(names.map(name => [name, process.env[name]])),
    extra = new Map(['geteuid', 'getegid'].map(name => [name, Object.getOwnPropertyDescriptor(process, name)]));
  let link: sinon.SinonStub | undefined, transport: sinon.SinonStub | undefined;
  const restore = () => {
    transport?.restore();
    link?.restore();
    f.restore();
    for (const [name, descriptor] of extra) { if (descriptor) Object.defineProperty(process, name, descriptor); else Reflect.deleteProperty(process, name); }
    for (const name of names) {
      const value = prior.get(name);
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  };
  try {
    for (const name of ['geteuid', 'getegid']) Object.defineProperty(process, name, { value: () => 10001, configurable: true, writable: true });
    process.env.INVOCATION_ID = '1'.repeat(32);
    process.env.SYSTEMD_EXEC_PID = String(process.pid);
    delete process.env.JOURNAL_STREAM;
    const config = createConfigService(input), enrollmentId = config.getString('objectStorage.azure.recoveryOwned.enrollmentId'),
      deploymentId = f.input.deploymentId, sourceVmId = f.input.startup.sourceVmId,
      installation = { ...f.input, enrollmentId };
    f.replace(installation);
    const installationBytes = Buffer.from(JSON.stringify(installation) + '\n'), fds = new Map<unknown, number>([
      ['/etc/gaia/recovery-owned-machine-authority.json', 35], ['/proc/self/stat', 36], ['/proc/self/cgroup', 37], ['/proc/sys/kernel/random/boot_id', 38]]);
    const body = (fd: number): Buffer => {
      if (fd === 35) return installationBytes;
      if (fd === 36) return Buffer.from(String(process.pid) + ' (synthetic current source) ' +
        ['R', String(process.ppid), ...Array.from({ length: 17 }, () => '0'), '12345'].join(' ') + '\n');
      if (fd === 37) return Buffer.from('0::/system.slice/gaia-backend.service\n');
      return Buffer.from(sourceVmId + '\n');
    };
    f.opened.callsFake(((path: unknown, flags: unknown) => {
      assert(fds.has(path));
      assert.equal(flags, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      return fds.get(path)!;
    }) as typeof fs.openSync);
    f.read.callsFake(((fd: number, target: Buffer, offset: number, length: number, position: number) => {
      const bytes = body(fd), count = Math.max(0, Math.min(length, bytes.length - position));
      bytes.copy(target, offset, position, position + count);
      return count;
    }) as typeof fs.readSync);
    f.fstat.callsFake(((fd: number) => {
      if (fd === 35) return { ...f.file };
      if (fd === 1 || fd === 2) return {
        ...f.file, dev: 1n, ino: BigInt(fd === 1 ? 70 : 71),
        isFile: () => false, isFIFO: () => true, isSocket: () => false
      };
      return { ...f.file, dev: 9n, ino: BigInt(fd), mode: 0o100444n, size: 0n, isFile: () => true };
    }) as typeof fs.fstatSync);
    f.close.callsFake(fd => { assert(fd >= 35 && fd <= 38); });
    link = sinon.stub(fs, 'readlinkSync').callsFake(((path: unknown) => {
      assert(path === '/proc/self/fd/1' || path === '/proc/self/fd/2');
      return 'pipe:[' + (path === '/proc/self/fd/1' ? 70 : 71) + ']';
    }) as typeof fs.readlinkSync);
    transport = sinon.stub(https, 'request').callsFake(((options: https.RequestOptions) => {
      const request = new EventEmitter(), socket = new EventEmitter();
      Object.assign(request, {
        end(bytes: Buffer) {
          const original = JSON.parse(bytes.toString()), now = Date.now(),
            common = { version: 2, deploymentId, enrollmentId, sourceVmId, issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 30000).toISOString() },
            upload = options.path === '/v1/cold-authority/configuration-upload', contextSha = upload ?
              createHash('sha256').update(JSON.stringify(original.executionContext) + '\n').digest('hex') : original.executionContextSha256,
            payload = upload ? {
              ...common, profile: 'gaia-source-configuration-active-v2', uploadNonce: original.nonce,
              configurationRecordSha256: createHash('sha256').update(JSON.stringify(original.record) + '\n').digest('hex'), executionContextSha256: contextSha,
              validatedSha256: original.record.validatedSha256, sourceRuntimeInputSha256: '8'.repeat(64), enrollmentSha256: '7'.repeat(64), authorityRevision: 1, authorityEtag: '"synthetic-original-active"'
            } :
              { ...common, profile: 'gaia-source-configuration-challenge-v2', requestNonce: original.requestNonce, uploadNonce: '9'.repeat(64), configurationRecordSha256: original.configurationRecordSha256, executionContextSha256: contextSha },
            checked = ColdConfigurationIssuerPayloadV2Schema.parse(payload), raw = Buffer.from(JSON.stringify({
              payload: checked,
              signature: sign(null, coldConfigurationIssuerV2Bytes(checked), f.issuer.privateKey).toString('base64url')
            }) + '\n'),
            response = Object.assign(new EventEmitter(), { statusCode: 200, complete: true, headers: { 'content-type': 'application/json', 'content-length': String(raw.length) } });
          queueMicrotask(() => {
            request.emit('socket', socket);
            request.emit('response', response);
            response.emit('data', raw);
            response.emit('end');
            response.emit('close');
            request.emit('close');
            socket.emit('close');
          });
        }
      });
      return request as ClientRequest;
    }) as typeof https.request);
    await prepareRecoveryOwnedConfigurationStartup(config);
    const client = originalRecoveryOwnedConfigurationClient(config);
    return {
      config, restore() {
        client.closeObservations();
        restore();
      }
    };
  } catch (error) {
    restore();
    throw error;
  }
}
