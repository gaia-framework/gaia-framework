import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type Docker from 'dockerode';
import type { WorkspaceRunnerStartRequest } from '../../../domain/ports/providers/WorkspaceRunnerProviderService.js';
import { DockerWorkspaceRunnerProviderService, type WorkspaceDockerClient } from './DockerWorkspaceRunnerProviderService.js';
import { assertIsolatedImage, pairOptions, stopLocalRunner } from './LocalDockerPair.js';
import { deleteUpgradeStorage } from './LocalDockerUpgrade.js';

const runId = randomUUID();
const workspace = 'gaia-workspace-' + runId;
const state = 'gaia-workspace-state-' + runId;
const journal = 'gaia-workspace-private-' + runId;
const request: WorkspaceRunnerStartRequest = {
  runId, runnerImage: 'test:headless', runnerProvider: 'docker',
  env: { RUN_ID: runId, RUN_TOKEN: 'fixture', GAIA_LOCAL_ARTIFACT_TOTAL_BYTES: '12345', BACKEND_WS_URL: 'ws://backend/runner' },
};
const retained = {
  ...request, storage: { workspace, state: journal },
  env: { ...request.env, RUN_GENERATION: '4', RUN_REFRESH_TOKEN: 'renewal', VNC_PASSWORD: 'fixture-password' },
};

describe('Local Docker container ownership', () => {
  it('limits the temporary workload to its identity and generation and only shares scratch data', () => {
    const { name, workload, supervisor, scratch } = pairOptions(request, 'image');
    assert.deepEqual(workload.Env, ['GAIA_ISOLATED_WORKLOAD=true', 'GAIA_LOCAL_DOCKER=true',
      'GAIA_WORKSPACE_ID=' + runId, 'GAIA_WORKSPACE_GENERATION=1']);
    assert.deepEqual(scratch, [name + '-files', name + '-action', name + '-git']);
    assert(supervisor.Env?.includes('GAIA_LOCAL_ARTIFACT_TOTAL_BYTES=12345'));
    assert(!supervisor.HostConfig?.Mounts?.some(m => m.Target === '/workspace-state'));
  });

  it('keeps durable state and desktop credentials private across replacements', () => {
    const { name, workload, supervisor, scratch } = pairOptions(retained, 'image');
    assert.deepEqual(scratch, [name + '-action', name + '-git', name + '-display']);
    assert(!workload.Env?.some(v => /^(RUN_|VNC_|BACKEND_|GAIA_LOCAL_ARTIFACT_)/.test(v)));
    assert(!workload.HostConfig?.Mounts?.some(m => m.Source === journal));
    const mounts = supervisor.HostConfig!.Mounts!;
    assert.equal(mounts.find(m => m.Source === journal)?.ReadOnly, false);
    assert.equal(mounts.find(m => m.Source === workspace)?.ReadOnly, true);
    assert.equal(mounts.find(m => m.Target === '/tmp/.X11-unix')?.ReadOnly, true);
    assert(supervisor.Env?.includes('VNC_PASSWORD=fixture-password'));
    const next = pairOptions({ ...retained, env: { ...retained.env, RUN_GENERATION: '5' } }, 'image');
    assert(!next.scratch.some(id => scratch.includes(id)));
  });

  it('requires an upgraded image and the correct private storage before launch', () => {
    const image = { Config: { Labels: {} } } as Docker.ImageInspectInfo;
    assert.throws(() => assertIsolatedImage(image), /matching/);
    image.Config.Labels = { 'org.gaia.workspace.local-isolation': '1' };
    assertIsolatedImage(image, false);
    assert.throws(() => assertIsolatedImage(image, true), /matching/);
    assert.throws(() => pairOptions({ ...retained, storage: { workspace, state } }, 'image'), /Upgrade/);
    assert.throws(() => pairOptions({ ...retained, runId: randomUUID() }, 'image'), /generation/);
  });

  it('leaves cleanup to the lifecycle owner after losing a lease during launch', async () => {
    const controller = new AbortController();
    let attemptedCleanup = false;
    const docker = {
      getImage: () => ({ inspect: async () => ({ Id: 'image', Config: { Labels: {
        'org.gaia.workspace.local-isolation': '1', 'org.gaia.workspace.gui': '1',
      } } }) }),
      getVolume: () => ({ inspect: async () => ({}) }),
      listContainers: async () => [],
      createVolume: async ({ Labels }: Docker.VolumeCreateOptions) => ({ inspect: async () => ({ Labels }) }),
      createContainer: async () => { controller.abort(new Error('lease lost')); return { id: 'new-supervisor' }; },
      getContainer: () => { attemptedCleanup = true; throw new Error('Unexpected cleanup'); },
    } as unknown as WorkspaceDockerClient;
    const provider = new DockerWorkspaceRunnerProviderService(docker);
    await assert.rejects(provider.startWorkspace({
      ...retained, lifecycle: { lease: { workspaceId: runId, generation: 4, owner: 'previous' } },
      abortSignal: controller.signal,
    }), /lease lost/);
    assert.equal(attemptedCleanup, false);
  });

  it('can stop an older single container still recorded by its candidate name only with matching bindings', async () => {
    let stopped = false;
    const mounts = [{ Type: 'volume', Name: workspace, Destination: '/workspace' },
      { Type: 'volume', Name: 'different', Destination: '/workspace-state' }];
    const name = workspace + '-1';
    const docker = { getContainer: (id: string) => ({
      inspect: async () => {
        if (id !== name) throw Object.assign(new Error('missing'), { statusCode: 404 });
        return { Id: 'old', Config: {}, Mounts: mounts, State: { Running: false } };
      },
      remove: async () => { assert.equal(id, 'old'); stopped = true; },
    }) } as unknown as WorkspaceDockerClient;
    await assert.rejects(stopLocalRunner(docker, name), /ownership/);
    assert(!stopped);
    mounts[1].Name = state;
    await stopLocalRunner(docker, name);
    assert(stopped);
  });

  it('removes only retiring scratch volumes after both containers vanish, including on retries', async () => {
    const name = workspace + '-4', next = workspace + '-5';
    const volumes = new Map([[workspace, name], [journal, name], [next + '-action', next], [name + '-display', 'unrelated'],
      [name + '-action', name], [name + '-git', name]]);
    const missing = () => { throw Object.assign(new Error('not found'), { statusCode: 404 }); };
    let busy = true;
    const docker = {
      listContainers: async () => [],
      getContainer: () => ({ inspect: async () => missing() }),
      getVolume: (id: string) => ({
        inspect: async () => ({ Labels: { 'org.gaia.workspace.pair': volumes.get(id) ?? missing() } }),
        remove: async () => {
          if (busy && id === name + '-git') throw new Error('Docker volume busy');
          volumes.delete(id);
        },
      }),
    } as unknown as WorkspaceDockerClient;
    const provider = new DockerWorkspaceRunnerProviderService(docker);
    const lease = { workspaceId: runId, generation: 5, owner: 'fixture' };
    await assert.rejects(provider.stopWorkspace('vanished', undefined, { lease }, name), /Docker volume busy/);
    busy = false;
    await provider.stopWorkspace(name, undefined, { lease });
    await provider.stopWorkspace(name, undefined, { lease });
    assert.deepEqual([...volumes.keys()], [workspace, journal, next + '-action', name + '-display']);
  });

  it('only deletes a verified staged or archived journal, including after interrupted upgrades', async () => {
    const labels = { 'org.gaia.workspace.upgrade': 'someone-else', 'org.gaia.workspace.previous-state': state };
    const removed: string[] = [];
    const docker = {
      getContainer: () => ({ inspect: async () => { throw Object.assign(new Error('missing'), { statusCode: 404 }); } }),
      getVolume: (id: string) => ({ inspect: async () => ({ Labels: labels }), remove: async () => removed.push(id) }),
    } as unknown as WorkspaceDockerClient;
    await deleteUpgradeStorage(docker, { workspace, state });
    assert.deepEqual(removed, []);
    labels['org.gaia.workspace.upgrade'] = runId;
    await deleteUpgradeStorage(docker, { workspace, state });
    await deleteUpgradeStorage(docker, { workspace, state: journal });
    assert.deepEqual(removed, [journal, state]);
  });
});
