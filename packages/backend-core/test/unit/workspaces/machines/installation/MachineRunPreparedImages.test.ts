import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dump, load } from 'js-yaml';
import type { MachineRunEnvironmentInput } from '../../../../acceptance/runs/machines/MachineRunEnvironment.ts';
import { loadPreparedMachineRunEnvironment, prepareMachineRunEnvironment } from '../../../../acceptance/runs/machines/MachineRunPreparedEnvironment.ts';

// Existing retained PUBLIC unit certificate; no private material or network/generator is needed by the fixture input.
const certificate = `-----BEGIN CERTIFICATE-----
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
const sha = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex');
async function input(): Promise<MachineRunEnvironmentInput> {
  const parent = await mkdtemp(join(tmpdir(), 'gaia-prepared-images-'));
  return {
    directory: join(parent, 'api-input'), apiPort: 43121, authority: '192.0.2.2:43122', certificate,
    image: 'sha256:' + '1'.repeat(64), nativeMachineImage: 'sha256:' + '4'.repeat(64), infrastructure: {
      DATABASE_TYPE: 'pg', POSTGRES_DATABASE_URL: '127.0.0.1', POSTGRES_PORT: '43123', POSTGRES_USER: 'gaia_acceptance',
      POSTGRES_PASSWORD: '2'.repeat(64), POSTGRES_DATABASE_NAME: 'gaia_fresh_' + '3'.repeat(32), POSTGRES_DATABASE_SSL_ENABLED: 'false',
      DATABASE_MIGRATIONS_MODE: 'auto', REDIS_ENABLED: 'true', REDIS_URL: 'redis://127.0.0.1:43124', REDIS_PASSWORD: '',
      REDIS_MODE: 'standalone', QUEUE_PROVIDER: 'bullmq', RUNS_QUEUE_ENABLED: 'true', RUNS_RECOVERY_QUEUE_ENABLED: 'true',
      GAIA_DEPLOYMENT_MODE: 'standalone', GAIA_PROCESS_ROLE: 'combined', GAIA_ROUTING_PROVIDER: 'redis', GAIA_RATE_LIMIT_PROVIDER: 'memory',
      GAIA_AUTONOMOUS_SOAK_ACCEPTANCE: 'true',
    }
  };
}

async function fileHashes(directory: string): Promise<string> {
  return sha(JSON.stringify(await Promise.all((await readdir(directory)).sort().map(async name => [name, sha(await readFile(join(directory, name)))]))));
}

function profile(configuration: string): Record<string, unknown> {
  const config = load(configuration) as Record<string, { profiles: Record<string, { machine: Record<string, unknown> }> }>;
  return config['workspace-execution'].profiles['native-vm'].machine;
}
describe('prepared distinct native profile image (real owning APIs, no resources)', function() {
  this.timeout(120000);
  it('cold-loads distinct saved host/guest image bindings with all private configuration bytes unchanged', async () => {
    const request = await input();
    const reference = await prepareMachineRunEnvironment(request, { operationId: randomUUID(), sourceRevision: 'a'.repeat(40) });
    const before = await fileHashes(request.directory);
    const first = await loadPreparedMachineRunEnvironment(reference), second = await loadPreparedMachineRunEnvironment(reference);
    assert.equal(first.environment.WORKSPACE_EXECUTOR_IMAGE, request.image);
    assert.equal(first.environment.WORKSPACE_EXECUTOR_GUI_IMAGE, request.image);
    assert.equal(profile(first.configuration).supervisorImage, request.nativeMachineImage);
    assert.equal(profile(first.configuration).workloadImage, request.nativeMachineImage);
    assert.equal(sha(second.configuration), sha(first.configuration));
    assert.equal(sha(JSON.stringify(second.environment)), sha(JSON.stringify(first.environment)));
    assert.equal(await fileHashes(request.directory), before);
  });
  it('retains the legacy image default when nativeMachineImage is omitted', async () => {
    const request = await input();
    delete request.nativeMachineImage;
    const reference = await prepareMachineRunEnvironment(request, { operationId: randomUUID(), sourceRevision: 'a'.repeat(40) });
    const cold = await loadPreparedMachineRunEnvironment(reference);
    assert.equal(profile(cold.configuration).supervisorImage, request.image);
    assert.equal(profile(cold.configuration).workloadImage, request.image);
  });
  it('refuses a non-image native reference before preparing the private configuration directory', async () => {
    const request = await input();
    request.nativeMachineImage = 'latest';
    await assert.rejects(prepareMachineRunEnvironment(request, { operationId: randomUUID(), sourceRevision: 'a'.repeat(40) }),
      { message: 'Prepared machine run environment is unavailable' });
    await assert.rejects(lstat(request.directory), { code: 'ENOENT' });
  });
  it('refuses a rehashed config that changes the native profile after preparation', async () => {
    const request = await input();
    const reference = await prepareMachineRunEnvironment(request, { operationId: randomUUID(), sourceRevision: 'a'.repeat(40) });
    const path = join(request.directory, 'config.yaml');
    const config = load(await readFile(path, 'utf8')) as Record<string, { profiles: Record<string, { machine: Record<string, unknown> }> }>;
    config['workspace-execution'].profiles['native-vm'].machine.supervisorImage = request.image;
    const changed = dump(config);
    await writeFile(path, changed);
    const receiptPath = join(request.directory, 'machine-run-prepared.json');
    const receipt = JSON.parse(await readFile(receiptPath, 'utf8')) as Record<string, unknown>;
    receipt.configurationSha256 = sha(changed);
    const bytes = JSON.stringify(receipt) + '\n';
    await writeFile(receiptPath, bytes);
    await assert.rejects(loadPreparedMachineRunEnvironment({ ...reference, receiptSha256: sha(bytes) }),
      { message: 'Prepared machine run environment is unavailable' });
  });
});
