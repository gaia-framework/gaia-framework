import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { win32 } from 'node:path';
import {
  readRootPreparedReaderAuthority, preparedReaderWindowsChildEnvironment,
  type RootPreparedReaderAuthority, type PreparedReaderPublicReference
} from '../../../../acceptance/runs/machines/MachineRunPreparedCompatibility.ts';
const j = win32.join;
const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const json = (value: unknown): Buffer => Buffer.from(JSON.stringify(value) + String.fromCharCode(10));
function fixture() {
  const root = j('E:/GAIA-qualification/computers', '55555555-5555-4555-8555-555555555555');
  const parent = j(root, 'fresh-service-66666666-6666-4666-8666-666666666666');
  const reference = {
    operationId: '66666666-6666-4666-8666-666666666666', sourceRevision: 'a'.repeat(40),
    directory: j(parent, 'api-input'), receiptSha256: 'b'.repeat(64)
  };
  const readerPath = j('E:/gq/synthetic-reader-source', 'MachineRunPreparedEnvironment.ts');
  const helperPath = j('E:/gq/synthetic-reader-source', 'MachineRunPreparedCompatibility.ts');
  const bodies = new Map<string, Buffer>(), events: string[] = [];
  const ref = (path: string, bytes: Buffer) => {
    bodies.set(path, bytes);
    return { path, sha256: sha(bytes), bytes: bytes.length };
  };
  const producerRoot = j(root, 'retained-prepared-producer-source');
  const sourceNames = ['template', 'builder', 'authFactory', 'preparation'] as const;
  const files = ['config.yaml', 'MachineRunEnvironment.ts', 'acceptanceAuthEnvironment.ts', 'MachineRunPreparedEnvironment.ts'];
  const producerSources = Object.fromEntries(sourceNames.map((name, index) => [name,
    ref(j(producerRoot, files[index]), Buffer.from('SYNTHETIC old producer ' + name))])) as Record<(typeof sourceNames)[number], PreparedReaderPublicReference>;
  const currentSources = { template: producerSources.template.sha256, builder: producerSources.builder.sha256, authFactory: producerSources.authFactory.sha256 };
  const inspectionDirectory = j(parent, 'runtime-workspaces', '77777777-7777-4777-8777-777777777777', 'inspection');
  const scaffold = ['', 'profile', 'profile/AppData', 'profile/AppData/Local', 'profile/AppData/Roaming', 'temp'];
  const directories = scaffold.map((path, index) => ({ path: j(inspectionDirectory, path), identity: ['738997853', String(100 + index)] }));
  const profile = j(inspectionDirectory, 'profile'), temporary = j(inspectionDirectory, 'temp');
  const environment = {
    SystemRoot: j('C:/Windows'), WINDIR: j('C:/Windows'), PATH: j('C:/Windows/System32'),
    HOME: profile, USERPROFILE: profile, HOMEDRIVE: 'E:', HOMEPATH: profile.slice(2),
    APPDATA: j(profile, 'AppData/Roaming'), LOCALAPPDATA: j(profile, 'AppData/Local'), TEMP: temporary, TMP: temporary,
    PSModulePath: j('C:/Windows/System32/WindowsPowerShell/v1.0/Modules')
  };
  const document = {
    version: 1, kind: 'ROOT_REVIEWED_PREPARED_MACHINE_RUN_COMPATIBILITY', reference,
    producerSources, successor: { version: 1, entrypoint: 'loadCompatiblePreparedMachineRunEnvironment', readerPath, helperPath },
    inspection: { workspaceId: '77777777-7777-4777-8777-777777777777', directory: inspectionDirectory, directories, environment }
  };
  const authority: RootPreparedReaderAuthority = {
    compatibility: ref(j(root, 'reviewed-prepared-reader-compatibility.json'), json(document)),
    executionSources: {
      reader: ref(readerPath, Buffer.from('SYNTHETIC new execution reader, not historical producer')),
      compatibility: ref(helperPath, Buffer.from('SYNTHETIC new compatibility helper'))
    }
  };
  const identities = new Map(directories.map(row => [row.path, row.identity]));
  const members = [...files];
  const ports = {
    read: async (row: { path: string }) => {
      events.push('read:' + row.path);
      const value = bodies.get(row.path);
      assert(value);
      return Buffer.from(value);
    },
    names: async (path: string) => {
      assert.equal(path, producerRoot);
      events.push('members');
      return [...members];
    },
    inspect: async (path: string) => {
      events.push('inspect:' + path);
      const value = identities.get(path);
      assert(value);
      return [...value];
    }
  };
  const execution = { readerPath, helperPath, currentSources };

  return {
    reference, document, authority, execution, ports, bodies, members, identities, events,
    resealRootPolicy() {
      const bytes = json(document);
      bodies.set(authority.compatibility.path, bytes);
      authority.compatibility.sha256 = sha(bytes);
      authority.compatibility.bytes = bytes.length;
    },
    read() { return readRootPreparedReaderAuthority(reference, authority, execution, ports); }
  };
}
const refuses = async (f: ReturnType<typeof fixture>): Promise<void> => { await assert.rejects(f.read(), /compatibility authority is unavailable/); };
test('explicit independent authority retains historical preparation distinct from new execution hash', async () => {
  const f = fixture(), before = structuredClone(f.document), result = await f.read();
  assert.equal(result.historicalSources.preparation, f.document.producerSources.preparation.sha256);
  assert.notEqual(result.historicalSources.preparation, f.authority.executionSources.reader.sha256);
  assert.deepEqual(f.document, before);
  assert.equal(f.events.filter(value => value.startsWith('inspect:')).length, 6);
  assert(Object.isFrozen(result) && Object.isFrozen(result.inspection.environment));
});
test('forged compatibility bytes cannot replace the independently pinned outer digest', async () => {
  const f = fixture();
  f.document.reference.receiptSha256 = 'c'.repeat(64);
  f.bodies.set(f.authority.compatibility.path, json(f.document));
  await refuses(f);
  assert(!f.events.includes('members'));
});
test('wrong successor reader pin refuses before policy or private data', async () => {
  const f = fixture();
  f.authority.executionSources.reader.sha256 = '0'.repeat(64);
  await refuses(f);
  assert.deepEqual(f.events, ['read:' + f.execution.readerPath]);
});
test('wrong successor helper pin refuses before policy or private data', async () => {
  const f = fixture();
  f.authority.executionSources.compatibility.sha256 = '0'.repeat(64);
  await refuses(f);
  assert.deepEqual(f.events, ['read:' + f.execution.readerPath, 'read:' + f.execution.helperPath]);
});
test('candidate historical hash property is not a supported authority input', async () => {
  const f = fixture();
  Object.assign(f.authority, { historicalPreparationSha256: 'e'.repeat(64) });
  await refuses(f);
  assert.deepEqual(f.events, []);
});
test('a different original reference refuses even with a separately sealed incompatible root policy', async () => {
  const f = fixture();
  f.document.reference = { ...f.reference, receiptSha256: 'd'.repeat(64) };
  f.resealRootPolicy();
  await refuses(f);
});
test('wrong compatible entrypoint refuses', async () => {
  const f = fixture();
  f.document.successor.entrypoint = 'loadPreparedMachineRunEnvironment';
  f.resealRootPolicy();
  await refuses(f);
});
test('unsupported compatibility version refuses', async () => {
  const f = fixture();
  f.document.version = 2;
  f.resealRootPolicy();
  await refuses(f);
});
test('changed retained preparation bytes refuse rather than trusting receipt claimed provenance', async () => {
  const f = fixture();
  f.bodies.set(f.document.producerSources.preparation.path, Buffer.from('changed producer'));
  await refuses(f);
});
test('unchanged current builder must match the independently retained producer', async () => {
  const f = fixture();
  f.execution.currentSources.builder = 'f'.repeat(64);
  await refuses(f);
  assert(!f.events.some(value => value.startsWith('inspect:')));
});
test('extra retained source member refuses the source inventory', async () => {
  const f = fixture();
  f.members.push('unreviewed.ts');
  await refuses(f);
});
test('retained source path cannot move outside the fixed historical inventory', async () => {
  const f = fixture();
  f.document.producerSources.preparation.path = j('E:/elsewhere', 'MachineRunPreparedEnvironment.ts');
  f.resealRootPolicy();
  await refuses(f);
});
test('missing APPDATA refuses instead of inheriting Windows profile defaults', async () => {
  const f = fixture();
  Reflect.deleteProperty(f.document.inspection.environment, 'APPDATA');
  f.resealRootPolicy();
  await refuses(f);
});
test('wrong LOCALAPPDATA refuses', async () => {
  const f = fixture();
  f.document.inspection.environment.LOCALAPPDATA = j('C:/unowned');
  f.resealRootPolicy();
  await refuses(f);
});
test('wrong system-module location refuses', async () => {
  const f = fixture();
  f.document.inspection.environment.PSModulePath = j('E:/unreviewed/modules');
  f.resealRootPolicy();
  await refuses(f);
});
test('inspection inode replacement refuses before the child boundary', async () => {
  const f = fixture(), row = f.document.inspection.directories[3];
  f.identities.set(row.path, ['738997853', '999']);
  await refuses(f);
});
test('actual new-path spawn environment contains only explicit inspection/system/target values', async () => {
  const f = fixture(), context = await f.read();
  const environment = preparedReaderWindowsChildEnvironment(context.inspection, f.reference.directory, false);
  assert.deepEqual(environment, { ...f.document.inspection.environment, GAIA_MACHINE_RUN_PRIVATE_PATH: f.reference.directory, GAIA_MACHINE_RUN_PRIVATE_CREATE: 'false' });
  assert.equal(environment.APPDATA, j(environment.HOME, 'AppData/Roaming'));
  assert.equal(environment.LOCALAPPDATA, j(environment.HOME, 'AppData/Local'));
  assert.equal(environment.HOMEDRIVE + environment.HOMEPATH, environment.HOME);
  for (const name of ['NODE_OPTIONS', 'NODE_PATH', 'DOCKER_HOST', 'PATH_FROM_PARENT']) assert(!Object.hasOwn(environment, name));
});
