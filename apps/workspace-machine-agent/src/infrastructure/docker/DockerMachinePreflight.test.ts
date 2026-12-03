import assert from 'node:assert/strict';
import test from 'node:test';
import { DockerMachinePreflight, type MachineDockerPreflightClient } from './DockerMachinePreflight.js';

const image = `sha256:${'1'.repeat(64)}`;
const disk = { mountpoint: '/srv/gaia-data', filesystemUuid: '3c6e84c9-2968-421d-8ce9-b602175d437f',
  mountId: 42, device: '8:16', availableBytes: 1024n ** 3n, observedAt: new Date().toISOString() };
const policy = { architecture: 'linux/amd64' as const, allowed: { supervisor: [image], workload: [image] } };
function engine(): MachineDockerPreflightClient {
  return { async info() { return { ID: 'daemon-one', OSType: 'linux', Architecture: 'x86_64', NCPU: 4, MemTotal: 8 * 1024 ** 3 }; },
    async version() { return { ApiVersion: '1.52', Version: '29.1.3' }; },
    getImage() { return { async inspect() { return { Id: image, Os: 'linux', Architecture: 'amd64' }; } }; } };
}

test('reports verified disk, exact role images and physical totals without claiming reservation availability', async () => {
  const result = await new DockerMachinePreflight(engine(), { async verify() { return disk; } }, policy).inspect({ supervisor: image, workload: image });
  assert.equal(result.daemonId, 'daemon-one'); assert.equal(result.disk.filesystemUuid, disk.filesystemUuid);
  assert.deepEqual(result.physicalCapacity, { cpuMillis: 4000, memoryBytes: 8 * 1024 ** 3 });
  assert.equal(result.images.length, 2); assert.equal(result.architecture, 'linux/amd64');
  assert(!('availableCpuMillis' in result));
});

test('rejects invalid CPU counts before reporting available hardware', async () => {
  for (const NCPU of [1.5, Number.MAX_SAFE_INTEGER]) {
    const docker = engine();
    const info = await docker.info();
    docker.info = async () => ({ ...info, NCPU });
    const preflight = new DockerMachinePreflight(docker, { async verify() { return disk; } }, policy);
    await assert.rejects(preflight.inspect({ supervisor: image, workload: image }), /docker_unavailable/);
  }
});

test('fails before Docker observation when the retained disk is unavailable and never echoes its path', async () => {
  let observed = false; const docker = engine(); docker.info = async () => { observed = true; throw Error('Must not observe'); };
  await assert.rejects(new DockerMachinePreflight(docker, { async verify() { throw Error('PRIVATE_STORAGE_PATH'); } }, policy).inspect({ supervisor: image, workload: image }),
    error => error instanceof Error && error.message === 'storage_unavailable');
  assert.equal(observed, false);
});

test('rejects unavailable, unpinned, unauthorized and incompatible images before admission', async () => {
  const diskPort = { async verify() { return disk; } };
  const preflight = new DockerMachinePreflight(engine(), diskPort, policy);
  for (const reference of ['image:latest', `sha256:${'2'.repeat(64)}`]) await assert.rejects(preflight.inspect({ supervisor: reference, workload: image }), /image_rejected/);
  const docker = engine(); docker.getImage = () => ({ async inspect() { return { Id: image, Os: 'linux', Architecture: 'arm64' }; } });
  await assert.rejects(new DockerMachinePreflight(docker, diskPort, policy).inspect({ supervisor: image, workload: image }), /image_unavailable/);
  docker.version = async () => ({ ApiVersion: '1.41', Version: '20' });
  await assert.rejects(new DockerMachinePreflight(docker, diskPort, policy).inspect({ supervisor: image, workload: image }), /docker_unavailable/);
  const rootless = engine(), info = await rootless.info();
  rootless.info = async () => ({ ...info, SecurityOptions: ['name=rootless'] });
  await assert.rejects(new DockerMachinePreflight(rootless, diskPort, policy).inspect({ supervisor: image, workload: image }), /docker_mode_unsupported/);
});
