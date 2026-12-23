import { setTimeout as delay } from 'node:timers/promises';
import type { LocalWorkspaceUpgrade, WorkspaceStorageBinding } from '../../../domain/ports/providers/WorkspaceRunnerProviderService.js';
import type { WorkspaceDockerClient } from './DockerWorkspaceRunnerProviderService.js';
import { assertIsolatedImage, inspectContainer, missing, volume, workspaceIdFromVolume } from './LocalDockerPair.js';

export async function requireIdleStorage(docker: WorkspaceDockerClient, storage: WorkspaceStorageBinding) {
  // Docker would otherwise silently create a new empty volume for a missing mount.
  for (const name of [storage.workspace, storage.state]) {
    await docker.getVolume(name).inspect();
    const attached = await docker.listContainers({ filters: { volume: [name] } });
    if (attached.length) throw new Error('Workspace storage is still in use. Stop the previous executor first.');
  }
}

const marker = 'org.gaia.workspace.upgrade';
const archive = 'org.gaia.workspace.previous-state';

async function releaseUpgradeHelper(docker: WorkspaceDockerClient, runId: string) {
  const name = 'gaia-workspace-upgrade-' + runId;
  const previous = await inspectContainer(docker, name);
  if (previous) {
    if (previous.Config.Labels?.[marker] !== runId || previous.State.Running) throw new Error('Workspace upgrade already in progress');
    await docker.getContainer(previous.Id).remove().catch(error => { if (!missing(error)) throw error; });
  }
  return name;
}

// Explicit deletion can arrive on either side of the database transaction.
// Only remove an extra volume when its upgrade labels bind it to this exact workspace.
export async function deleteUpgradeStorage(docker: WorkspaceDockerClient, storage: WorkspaceStorageBinding) {
  const runId = workspaceIdFromVolume(storage.workspace);
  if (!runId) return;
  const oldState = 'gaia-workspace-state-' + runId;
  const newState = 'gaia-workspace-private-' + runId;
  if (storage.state !== oldState && storage.state !== newState) return;
  if (storage.state === oldState) await releaseUpgradeHelper(docker, runId);
  try {
    const labels = (await docker.getVolume(newState).inspect()).Labels;
    if (labels?.[marker] !== runId || labels[archive] !== oldState) return;
    await docker.getVolume(storage.state === newState ? oldState : newState).remove();
  } catch (error) {
    if (!missing(error)) throw error;
  }
}

/** Prepare the new private journal before changing either persisted storage binding. */
export async function prepareLocalUpgrade(docker: WorkspaceDockerClient, request: LocalWorkspaceUpgrade, signal: AbortSignal) {
  const { runId, storage, privateState, gui } = request;
  signal.throwIfAborted();
  if (workspaceIdFromVolume(storage.workspace) !== runId || storage.state !== 'gaia-workspace-state-' + runId ||
      privateState !== 'gaia-workspace-private-' + runId) throw new Error('Invalid workspace upgrade storage');
  const image = await docker.getImage(request.image).inspect();
  assertIsolatedImage(image, gui);
  const name = await releaseUpgradeHelper(docker, runId);
  await requireIdleStorage(docker, storage);
  const labels = { 'gaia.workspace.storage': 'retained', [marker]: runId, [archive]: storage.state };
  const state = await docker.createVolume({ Name: privateState, Labels: labels });
  const existing = (await state.inspect()).Labels;
  if (Object.entries(labels).some(([key, value]) => existing?.[key] !== value)) throw new Error('Unexpected private journal volume');
  await requireIdleStorage(docker, { workspace: storage.workspace, state: privateState });
  signal.throwIfAborted();
  const helper = await docker.createContainer({
    name, Image: image.Id, Labels: { [marker]: runId }, WorkingDir: '/app',
    Cmd: ['node', '/app/apps/workspace-executor/dist/isolated/local/migrate.js'],
    HostConfig: {
      NetworkMode: 'none', CapDrop: ['ALL'], CapAdd: gui ? ['DAC_OVERRIDE'] : [],
      SecurityOpt: ['no-new-privileges:true'], ReadonlyRootfs: true,
      Mounts: [volume(storage.workspace, '/workspace', true), volume(storage.state, '/previous-state', true),
        volume(privateState, '/workspace-state')],
    },
  });
  try {
    await helper.start();
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
    for (;;) {
      await delay(150, undefined, { signal: timeout });
      const result = (await helper.inspect()).State;
      if (result.Running) continue;
      if (result.Status !== 'exited' || result.ExitCode !== 0) throw new Error('Workspace journal upgrade failed. Original volumes were preserved.');
      return image.Id;
    }
  } finally {
    await helper.remove({ force: true }).catch(error => { if (!missing(error)) throw error; });
  }
}
