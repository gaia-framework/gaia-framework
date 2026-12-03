import assert from 'node:assert/strict';
import { test } from 'node:test';
import { win32 } from 'node:path';
import { lstat } from 'node:fs/promises';
// Destination: packages/backend-core/test/unit/workspaces/machines/installation/MachineRunPreparedWindowsInspection.test.ts
import { preparedWindowsInspection } from '../../../../acceptance/runs/machines/MachineRunPreparedCompatibility.ts';
import { prepareMachineRunEnvironmentWithWindowsInspection, loadPreparedMachineRunEnvironmentWithWindowsInspection }
  from '../../../../acceptance/runs/machines/MachineRunPreparedEnvironment.ts';
import type { PreparedWindowsInspectionInput } from '../../../../acceptance/runs/machines/MachineRunPreparedCompatibility.ts';

const directory = win32.join('E:/gq/compatible-reader-real-windows-aed1f650-a210-4c03-9a4d-c3518708e202',
  'fresh-service-f477e521-5a0b-4a81-832c-76f5219963ae/api-input');
const workspaceId = 'f4240397-c3b2-4c54-957d-f2581941e600';
const root = win32.join(win32.dirname(directory), 'runtime-workspaces', workspaceId, 'inspection');
const scaffold = ['', 'profile', 'profile/AppData', 'profile/AppData/Local', 'profile/AppData/Roaming', 'temp'];
const request = () => ({ workspaceId, directories: scaffold.map((name, index) => ({
  path: win32.join(root, name), identity: ['123456789', String(281474976710656n + BigInt(index))],
})) });

test('explicit preparation tools derive the exact controlled environment without inherited values', () => {
  const value = preparedWindowsInspection(directory, request()), profile = win32.join(root, 'profile');
  assert.deepEqual(value.environment, { SystemRoot: 'C:\\Windows', WINDIR: 'C:\\Windows', PATH: 'C:\\Windows\\System32',
    HOME: profile, USERPROFILE: profile, HOMEDRIVE: 'E:', HOMEPATH: profile.slice(2),
    APPDATA: win32.join(profile, 'AppData/Roaming'), LOCALAPPDATA: win32.join(profile, 'AppData/Local'),
    TEMP: win32.join(root, 'temp'), TMP: win32.join(root, 'temp'),
    PSModulePath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules' });
  assert(Object.isFrozen(value) && Object.isFrozen(value.environment) && Object.isFrozen(value.directories));
  assert.deepEqual(value.directories.map(row => row.identity), request().directories.map(row => row.identity));
});

const invalid = [
  { name: 'caller environment', change: (v: ReturnType<typeof request>) => ({ ...v, environment: { HOME: 'C:\\foreign' } }) },
  { name: 'caller profile', change: (v: ReturnType<typeof request>) => ({ ...v, profile: 'C:\\Users\\someone' }) },
  { name: 'directory field', change: (v: ReturnType<typeof request>) => ({ ...v, directory: root }) },
  { name: 'unknown field', change: (v: ReturnType<typeof request>) => ({ ...v, bypass: true }) },
  { name: 'invalid UUID', change: (v: ReturnType<typeof request>) => ({ ...v, workspaceId: '../foreign' }) },
  { name: 'missing directory', change: (v: ReturnType<typeof request>) => ({ ...v, directories: v.directories.slice(1) }) },
  { name: 'reordered directories', change: (v: ReturnType<typeof request>) => ({ ...v, directories: [...v.directories].reverse() }) },
  { name: 'foreign path', change: (v: ReturnType<typeof request>) => ({ ...v, directories: v.directories.map(row => ({ ...row, path: 'E:\\foreign' })) }) },
  { name: 'numeric identity', change: (v: ReturnType<typeof request>) => ({ ...v, directories: v.directories.map(row => ({ ...row, identity: [123, 456] })) }) },
  { name: 'zero identity', change: (v: ReturnType<typeof request>) => ({ ...v, directories: v.directories.map(row => ({ ...row, identity: ['0', '1'] })) }) },
  { name: 'extra identity field', change: (v: ReturnType<typeof request>) => ({ ...v, directories: v.directories.map(row => ({ ...row, mode: 'private' })) }) },
] as const;
for (const row of invalid) test('explicit preparation tools refuse ' + row.name, () => {
  assert.throws(() => preparedWindowsInspection(directory, row.change(request())), /authority is unavailable/);
});
test('explicit preparation tools refuse a noncanonical input directory', () => {
  assert.throws(() => preparedWindowsInspection(directory + '\\..\\api-input', request()), /authority is unavailable/);
});
test('explicit preparation tools refuse a C profile-derived fixture directory', () => {
  assert.throws(() => preparedWindowsInspection(directory.replace(/^E:/, 'C:'), request()), /authority is unavailable/);
});

const windows = { skip: process.platform === 'win32' ? false : 'UNSUPPORTED_NOT_PASS: actual Windows entrypoint required' };
const authority = { operationId: 'f477e521-5a0b-4a81-832c-76f5219963ae', sourceRevision: 'a'.repeat(40) };
test('actual controlled cold-load entrypoint rejects a caller environment before private ACL/body access', windows, async () => {
  const supplied = { ...request(), environment: { HOME: 'C:\\foreign' } } as unknown as PreparedWindowsInspectionInput;
  await assert.rejects(loadPreparedMachineRunEnvironmentWithWindowsInspection({ ...authority, directory, receiptSha256: 'a'.repeat(64) }, supplied),
    /Prepared machine run environment is unavailable/);
});
test('actual controlled preparation entrypoint rejects a caller environment before creating API files or secrets', windows, async () => {
  const supplied = { ...request(), environment: { HOME: 'C:\\foreign' } } as unknown as PreparedWindowsInspectionInput;
  await assert.rejects(lstat(directory), { code: 'ENOENT' });
  await assert.rejects(prepareMachineRunEnvironmentWithWindowsInspection({ directory, apiPort: 60981, authority: '127.0.0.1:60982',
    certificate: 'This invalid certificate never reaches the configuration builder', image: 'sha256:' + '1'.repeat(64),
    infrastructure: { DATABASE_TYPE: 'pg', POSTGRES_DATABASE_URL: '127.0.0.1', POSTGRES_USER: 'gaia_acceptance',
      POSTGRES_DATABASE_SSL_ENABLED: 'false', REDIS_ENABLED: 'true', REDIS_PASSWORD: '', REDIS_MODE: 'standalone',
      QUEUE_PROVIDER: 'bullmq', RUNS_QUEUE_ENABLED: 'true', RUNS_RECOVERY_QUEUE_ENABLED: 'true',
      GAIA_DEPLOYMENT_MODE: 'standalone', GAIA_PROCESS_ROLE: 'combined', GAIA_ROUTING_PROVIDER: 'redis',
      GAIA_RATE_LIMIT_PROVIDER: 'memory', GAIA_AUTONOMOUS_SOAK_ACCEPTANCE: 'true', POSTGRES_PORT: '60983',
      POSTGRES_PASSWORD: 'a'.repeat(64), POSTGRES_DATABASE_NAME: 'gaia_fresh_' + authority.operationId.replaceAll('-', ''),
      DATABASE_MIGRATIONS_MODE: 'validate', REDIS_URL: 'redis://127.0.0.1:60984' } }, authority, supplied),
    /Prepared machine run environment is unavailable/);
  await assert.rejects(lstat(directory), { code: 'ENOENT' });
});
