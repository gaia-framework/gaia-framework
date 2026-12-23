import type Docker from 'dockerode';
import type { WorkspaceRunnerStartRequest } from '../../../domain/ports/providers/WorkspaceRunnerProviderService.js';
import type { WorkspaceDockerClient } from './DockerWorkspaceRunnerProviderService.js';

export const pairLabel = 'org.gaia.workspace.pair';
export const supervisorLabel = 'org.gaia.workspace.supervisor';
const roleLabel = 'org.gaia.workspace.role';
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const workspaceVolume = new RegExp(`^gaia-workspace-(${uuid})$`);

export function workspaceIdFromVolume(name: string): string | undefined {
  return workspaceVolume.exec(name)?.[1];
}

const pairName = new RegExp(`^gaia-workspace-${uuid}-[1-9][0-9]*$`);

export function isPairName(id: string): boolean {
  return pairName.test(id);
}

export function missing(error: unknown): boolean {
  return (error as { statusCode?: number })?.statusCode === 404;
}

export function volume(source: string, target: string, readOnly = false): Docker.MountSettings {
  return { Type: 'volume', Source: source, Target: target, ReadOnly: readOnly };
}

export function assertIsolatedImage(image: Docker.ImageInspectInfo, gui?: boolean): void {
  const labels = image.Config.Labels;
  if (labels?.['org.gaia.workspace.local-isolation'] !== '1' ||
    (gui !== undefined && (labels['org.gaia.workspace.gui'] === '1') !== gui)) {
    throw new Error('Install matching GAIA executor images with Local Docker isolation before starting the workspace');
  }
}

export function pairOptions(args: WorkspaceRunnerStartRequest, image: string) {
  const generation = args.env.RUN_GENERATION ?? '1';
  const name = `gaia-workspace-${args.runId}-${generation}`;
  if (!isPairName(name) || args.env.RUN_ID !== args.runId) throw new Error('Invalid workspace generation');
  if (args.storage && (args.storage.workspace !== 'gaia-workspace-' + args.runId ||
      args.storage.state !== 'gaia-workspace-private-' + args.runId || !args.env.RUN_GENERATION)) {
    throw new Error('Upgrade retained Local Docker storage before starting the workspace');
  }
  const gui = Boolean(args.env.VNC_PASSWORD);
  const files = args.storage?.workspace ?? name + '-files';
  const mounts = [volume(files, '/workspace'), volume(name + '-action', '/run/gaia-action'),
    volume(name + '-git', '/run/gaia-git', true)];
  // Xvfb requires its standard Unix socket directory. Mount a private per-generation
  // Docker volume there. Only the workload writes it. Neither container shares host /tmp.
  if (gui) mounts.push(volume(name + '-display', '/tmp/.X11-unix'));
  const supervisorMounts: Docker.MountSettings[] = mounts.map(mount => ({ ...mount, ReadOnly: !mount.ReadOnly }));
  if (args.storage) supervisorMounts.push(volume(args.storage.state, '/workspace-state'));

  const workload: Docker.ContainerCreateOptions = {
    name: name + '-workload', Image: image, Labels: { [pairLabel]: name, [roleLabel]: 'workload' },
    Env: ['GAIA_ISOLATED_WORKLOAD=true', 'GAIA_LOCAL_DOCKER=true',
      'GAIA_WORKSPACE_ID=' + args.runId, 'GAIA_WORKSPACE_GENERATION=' + generation],
    HostConfig: { Mounts: mounts },
  };
  const supervisor: Docker.ContainerCreateOptions = {
    name, Image: image, Labels: { [pairLabel]: name, [roleLabel]: 'supervisor' },
    Cmd: ['node', '/app/apps/workspace-executor/dist/isolated/local/main.js'], WorkingDir: '/app',
    Env: ['GAIA_LOCAL_DOCKER=true', ...Object.entries(args.env).map(([key, value]) => key + '=' + value)],
    ExposedPorts: args.ports?.exposedPorts ?? {},
    HostConfig: {
      PortBindings: args.ports?.portBindings ?? {}, Mounts: supervisorMounts,
      CapDrop: ['ALL'], CapAdd: gui ? ['DAC_OVERRIDE', 'SETUID', 'SETGID'] : [],
      SecurityOpt: ['no-new-privileges:true'],
    },
  };
  const scratch = mounts.map(mount => mount.Source!).filter(id => id !== args.storage?.workspace);
  return { name, workload, supervisor, scratch };
}

export async function inspectContainer(docker: WorkspaceDockerClient, id: string) {
  try { return await docker.getContainer(id).inspect(); }
  catch (error) {
    if (!missing(error)) throw error;
    return undefined;
  }
}

async function stopContainer(docker: WorkspaceDockerClient, state: Docker.ContainerInspectInfo): Promise<void> {
  const container = docker.getContainer(state.Id);
  try {
    if (state.State.Running) await container.stop().catch((error: { statusCode?: number }) => {
      if (error.statusCode !== 304) throw error;
    });
    await container.remove({ force: true });
  } catch (error) {
    if (!missing(error)) throw error;
  }
}

// The deterministic supervisor name is persisted before launch. It also locates a
// surviving workload after a daemon restart, partial start or missing supervisor.
export async function stopLocalRunner(docker: WorkspaceDockerClient, id: string, candidateName?: string): Promise<void> {
  const supervisor = await inspectContainer(docker, id);
  let name = isPairName(id) ? id : supervisor?.Config.Labels?.[pairLabel];
  if (!supervisor && !name) {
    // An out-of-band removal of the supervisor must not leave its writer running.
    const survivors = await docker.listContainers({ all: true, filters: { label: [supervisorLabel + '=' + id] } });
    if (survivors.length > 1) throw new Error('Ambiguous local workspace ownership');
    name = survivors[0]?.Labels?.[pairLabel];
    // The recorded container ID can disappear before its labelled volumes do.
    if (!name && candidateName && isPairName(candidateName) && !await inspectContainer(docker, candidateName)) name = candidateName;
  }
  if (!name) {
    // Original local executors had a single Docker container ID.
    if (supervisor) await stopContainer(docker, supervisor);
    return;
  }
  if (!isPairName(name)) throw new Error('Invalid workspace pair');
  // A pre-upgrade backend may have persisted the candidate name before it
  // recorded the container ID. Only adopt that single runner for shutdown
  // if both of its old volume bindings match this workspace.
  if (supervisor && isPairName(id) && !supervisor.Config.Labels?.[pairLabel]) {
    const files = name.slice(0, name.lastIndexOf('-'));
    const priorState = files.replace(/^gaia-workspace-/, 'gaia-workspace-state-');
    const mounted = (target: string, source: string) => supervisor.Mounts.some(
      mount => mount.Type === 'volume' && mount.Name === source && mount.Destination === target,
    );
    if (mounted('/workspace', files) && mounted('/workspace-state', priorState)) {
      await stopContainer(docker, supervisor);
      return;
    }
  }
  const workload = await inspectContainer(docker, name + '-workload');
  const expectedSupervisor = isPairName(id) ? supervisor?.Id : id;
  if (workload && expectedSupervisor && workload.Config.Labels?.[supervisorLabel] !== expectedSupervisor) {
    throw new Error('Workspace workload belongs to a different supervisor');
  }
  for (const [state, role] of [[supervisor, 'supervisor'], [workload, 'workload']] as const) {
    if (state && (state.Config.Labels?.[pairLabel] !== name || state.Config.Labels?.[roleLabel] !== role)) {
      throw new Error('Docker container ownership does not match the workspace generation');
    }
  }
  if (supervisor) await stopContainer(docker, supervisor);
  if (workload) await stopContainer(docker, workload);
  for (const suffix of ['action', 'display', 'git', 'files']) {
    const scratch = docker.getVolume(name + '-' + suffix);
    try {
      if ((await scratch.inspect()).Labels?.[pairLabel] === name) await scratch.remove();
    } catch (error) {
      if (!missing(error)) throw error;
    }
  }
}
