import Docker from "dockerode";
import { injectable, unmanaged } from "inversify";
import type { WorkspaceRunnerProviderService, WorkspaceRunnerStartRequest, WorkspaceRunnerStartResult } from "../../../domain/ports/providers/WorkspaceRunnerProviderService.js";
import type { WorkspaceProviderSelection } from '../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';

export interface WorkspaceDockerClient {
  createContainer(options: Docker.ContainerCreateOptions): Promise<Docker.Container>;
  createVolume(options: Docker.VolumeCreateOptions): Promise<Docker.Volume>;
  getContainer(id: string): Docker.Container;
  getVolume(id: string): Docker.Volume;
  getImage(id: string): Docker.Image;
}

@injectable()
export class DockerWorkspaceRunnerProviderService implements WorkspaceRunnerProviderService {
  constructor(@unmanaged() private readonly docker: WorkspaceDockerClient = new Docker()) {}

  async startWorkspace(args: WorkspaceRunnerStartRequest): Promise<WorkspaceRunnerStartResult> {
    args.abortSignal?.throwIfAborted();
    const portBindings = args.ports?.portBindings || {};
    const exposedPorts = args.ports?.exposedPorts || {};
    const envArr = Object.entries(args.env).map(([k, v]) => `${k}=${v}`);

    let container;
    try {
      if (args.storage) {
        await this.docker.getVolume(args.storage.workspace).inspect();
        await this.docker.getVolume(args.storage.state).inspect();
      }
      container = await this.docker.createContainer({
        ...(args.storage ? { name: `gaia-workspace-${args.runId}-${args.env.RUN_GENERATION}` } : {}),
        Image: args.runnerImage,
        Env: envArr,
        HostConfig: {
          PortBindings: portBindings,
          ...(args.storage ? { Mounts: [
            { Type: 'volume' as const, Source: args.storage.workspace, Target: '/workspace' },
            { Type: 'volume' as const, Source: args.storage.state, Target: '/workspace-state' },
          ] } : {}),
        },
        ExposedPorts: exposedPorts
      });
      args.abortSignal?.throwIfAborted();
      await container.start();

      await wait(2000, args.abortSignal);
      const inspect = await container.inspect();

      let vncHostPort: string | undefined;
      if (portBindings["5900/tcp"]) {
        vncHostPort = inspect.NetworkSettings.Ports["5900/tcp"]?.[0]?.HostPort;
      }

      if (inspect.State.Status === "exited" || inspect.State.Status === "dead") {
        return {
          runnerId: container.id,
          status: "failed",
          startedAt: new Date(),
          vncHostPort,
          error: "Workspace runner exited before becoming ready"
        };
      }

      return {
        runnerId: container.id,
        status: "running",
        startedAt: new Date(),
        vncHostPort
      };
    } catch {
      if (args.abortSignal?.aborted) {
        if (container) await container.remove({ force: true }).catch(() => undefined);
        throw args.abortSignal.reason instanceof Error ? args.abortSignal.reason : new Error('Workspace startup cancelled');
      }
      return {
        runnerId: "",
        status: "failed",
        startedAt: new Date(),
        error: "Workspace runner failed to start"
      };
    }
  }

  async stopWorkspace(runnerId: string): Promise<void> {
    const container = this.docker.getContainer(runnerId);
    try {
      const state = await container.inspect();
      if (state.State.Running) await container.stop();
    } catch (error: any) {
      if (error?.statusCode !== 404) throw error;
      return;
    }
    await container.remove({ force: true }).catch((error: any) => {
      if (error?.statusCode !== 404) throw error;
    });
  }

  async inspectWorkspace(runnerId: string): Promise<any> {
    const container = this.docker.getContainer(runnerId);
    return await container.inspect();
  }

  async resolveImage(image: string): Promise<string> {
    const inspected = await this.docker.getImage(image).inspect();
    return inspected.Id;
  }

  async prepareStorage(storage: { workspace: string; state: string }): Promise<void> {
    for (const name of [storage.workspace, storage.state]) {
      await this.docker.createVolume({ Name: name, Labels: { 'gaia.workspace.storage': 'retained' } });
    }
  }

  async deleteStorage(storage: { workspace: string; state: string }, _placement?: WorkspaceProviderSelection): Promise<void> {
    for (const name of [storage.workspace, storage.state]) {
      try {
        await this.docker.getVolume(name).remove();
      } catch (error) {
        if ((error as { statusCode?: number }).statusCode !== 404) throw error;
      }
    }
  }

  async isWorkspaceRunning(runnerId: string): Promise<boolean> {
    try {
      return (await this.docker.getContainer(runnerId).inspect()).State.Running;
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 404) return false;
      throw error;
    }
  }
}

async function wait(delayMs: number, signal?: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const finish = () => {
      signal?.removeEventListener('abort', abort);
      resolve();
    };
    const timeout = setTimeout(finish, delayMs);
    const abort = () => {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      reject(signal?.reason instanceof Error ? signal.reason : new Error('Workspace startup cancelled'));
    };
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });
}
