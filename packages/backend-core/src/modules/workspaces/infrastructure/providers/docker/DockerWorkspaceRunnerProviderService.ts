import Docker from 'dockerode';
import { setTimeout as delay } from 'node:timers/promises';
import { injectable, unmanaged } from 'inversify';
import type { LocalWorkspaceUpgrade, WorkspaceLifecycleContext, WorkspaceRunnerProviderService, WorkspaceRunnerStartRequest, WorkspaceRunnerStartResult } from '../../../domain/ports/providers/WorkspaceRunnerProviderService.js';
import type { WorkspaceProviderSelection } from '../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import { assertIsolatedImage, inspectContainer, missing, pairLabel, pairOptions, stopLocalRunner, supervisorLabel } from './LocalDockerPair.js';
import { deleteUpgradeStorage, prepareLocalUpgrade, requireIdleStorage } from './LocalDockerUpgrade.js';

export interface WorkspaceDockerClient {
  createContainer(options: Docker.ContainerCreateOptions): Promise<Docker.Container>;
  createVolume(options: Docker.VolumeCreateOptions): Promise<Docker.Volume>;
  listContainers(options: Docker.ContainerListOptions): Promise<Docker.ContainerInfo[]>;
  getContainer(id: string): Docker.Container;
  getVolume(id: string): Docker.Volume;
  getImage(id: string): Docker.Image;
}

@injectable()
export class DockerWorkspaceRunnerProviderService implements WorkspaceRunnerProviderService {
  constructor(@unmanaged() private readonly docker: WorkspaceDockerClient = new Docker()) {}

  async startWorkspace(args: WorkspaceRunnerStartRequest): Promise<WorkspaceRunnerStartResult> {
    const signal = args.abortSignal;
    signal?.throwIfAborted();
    const image = await this.docker.getImage(args.runnerImage).inspect();
    assertIsolatedImage(image, Boolean(args.env.VNC_PASSWORD));
    if (args.storage) await requireIdleStorage(this.docker, args.storage);
    const pair = pairOptions(args, image.Id);
    try {
      for (const name of pair.scratch) {
        signal?.throwIfAborted();
        const volume = await this.docker.createVolume({ Name: name, Labels: { [pairLabel]: pair.name } });
        if ((await volume.inspect()).Labels?.[pairLabel] !== pair.name) throw new Error('Unexpected workspace scratch volume');
      }
      const supervisor = await this.docker.createContainer(pair.supervisor);
      signal?.throwIfAborted();
      const workload = await this.docker.createContainer({
        ...pair.workload, Labels: { ...pair.workload.Labels, [supervisorLabel]: supervisor.id },
      });
      signal?.throwIfAborted();
      await workload.start();
      signal?.throwIfAborted();
      await supervisor.start();
      await delay(2000, undefined, { signal });
      const [control, execution] = await Promise.all([supervisor.inspect(), workload.inspect()]);
      if (!control.State.Running || !execution.State.Running) throw new Error('Workspace stopped during startup');
      return {
        runnerId: supervisor.id, status: 'running', startedAt: new Date(),
        vncHostPort: control.NetworkSettings.Ports['5900/tcp']?.[0]?.HostPort,
      };
    } catch {
      // The durable lifecycle owner revalidates its lease before stopping a
      // candidate. A replacement owner may already have adopted this pair.
      if (!args.lifecycle) await this.stopWorkspace(pair.name).catch(() => undefined);
      signal?.throwIfAborted();
      return { runnerId: pair.name, status: 'failed', startedAt: new Date(), error: 'Isolated workspace failed to start' };
    }
  }

  stopWorkspace(runnerId: string, _placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext, candidateName?: string): Promise<void> {
    const lease = lifecycle?.lease;
    return stopLocalRunner(this.docker, runnerId, candidateName ?? (lease && `gaia-workspace-${lease.workspaceId}-${lease.generation}`));
  }

  inspectWorkspace(runnerId: string) {
    return this.docker.getContainer(runnerId).inspect();
  }

  async resolveImage(image: string, _placement?: WorkspaceProviderSelection, gui?: boolean): Promise<string> {
    const inspected = await this.docker.getImage(image).inspect();
    assertIsolatedImage(inspected, gui);
    return inspected.Id;
  }

  prepareLocalUpgrade(upgrade: LocalWorkspaceUpgrade, _placement: WorkspaceProviderSelection, signal: AbortSignal): Promise<string> {
    return prepareLocalUpgrade(this.docker, upgrade, signal);
  }

  async prepareStorage(storage: { workspace: string; state: string }): Promise<void> {
    for (const name of [storage.workspace, storage.state]) {
      await this.docker.createVolume({ Name: name, Labels: { 'gaia.workspace.storage': 'retained' } });
    }
  }

  async deleteStorage(storage: { workspace: string; state: string }, _placement?: WorkspaceProviderSelection): Promise<void> {
    await deleteUpgradeStorage(this.docker, storage);
    for (const name of [storage.workspace, storage.state]) {
      try {
        await this.docker.getVolume(name).remove();
      } catch (error) {
        if (!missing(error)) throw error;
      }
    }
  }

  async isWorkspaceRunning(runnerId: string): Promise<boolean> {
    const supervisor = await inspectContainer(this.docker, runnerId);
    if (!supervisor?.State.Running) return false;
    const name = supervisor.Config.Labels?.[pairLabel];
    if (!name) return false;
    const workload = await inspectContainer(this.docker, name + '-workload');
    return workload?.Config.Labels?.[pairLabel] === name && workload.Config.Labels[supervisorLabel] === supervisor.Id &&
      workload.State.Running;
  }
}
