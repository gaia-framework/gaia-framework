import { assertGuiImages, type GuiRuntimePolicy } from '../../config/GuiRuntimePolicy.js';
import type { VerifiedDataDisk } from '../../storage/RetainedDataDisk.js';

export interface MachineDockerPreflightClient {
  info(): Promise<{ ID: string; OSType: string; Architecture: string; NCPU: number; MemTotal: number; SecurityOptions?: string[] }>;
  version(): Promise<{ ApiVersion: string; Version: string }>;
  getImage(reference: string): { inspect(): Promise<{ Id: string; Os: string; Architecture: string; RepoDigests?: string[]; Config?: { Labels?: Record<string, string> } }> };
}
type Role = 'supervisor' | 'workload';
export interface MachineImagePolicy {
  architecture: 'linux/amd64' | 'linux/arm64';
  allowed: Record<Role, readonly string[]>;
}

/** Observes physical totals only. Available capacity requires separate atomic reservations. */
export class DockerMachinePreflight {
  constructor(private readonly docker: MachineDockerPreflightClient,
    private readonly disk: { verify(): Promise<VerifiedDataDisk> }, private readonly policy: MachineImagePolicy, private readonly guiPolicy?: GuiRuntimePolicy) {}

  async inspect(images: Record<Role, string>, gui = false) {
    if (gui) { try { assertGuiImages(this.guiPolicy, images, this.policy.architecture); }
      catch { throw new MachinePreflightError('image_rejected'); } }
    const disk = await this.verifyDisk();
    const [engine, version] = await this.observeEngine();
    const architecture = linuxArchitecture(engine.OSType, engine.Architecture);
    if (architecture !== this.policy.architecture) throw new MachinePreflightError('architecture_unsupported');
    if (engine.SecurityOptions?.some(option => option.includes('rootless'))) throw new MachinePreflightError('docker_mode_unsupported');
    const resolved = await Promise.all((['supervisor', 'workload'] as const).map(role => this.verifyImage(role, images[role], architecture, gui)));

    return { daemonId: engine.ID, dockerVersion: version.Version, dockerApiVersion: version.ApiVersion, architecture,
      physicalCapacity: { cpuMillis: engine.NCPU * 1000, memoryBytes: engine.MemTotal },
      disk: { ...disk, availableBytes: disk.availableBytes.toString() }, images: resolved, observedAt: new Date().toISOString() };
  }

  private async verifyDisk(): Promise<VerifiedDataDisk> {
    try { return await this.disk.verify(); }
    catch { throw new MachinePreflightError('storage_unavailable'); }
  }

  private async observeEngine() {
    try {
      const [engine, version] = await Promise.all([this.docker.info(), this.docker.version()]);
      const api = /^1\.(\d+)$/.exec(version.ApiVersion);
      if (!engine.ID || !api || Number(api[1]) < 45 || !Number.isSafeInteger(engine.NCPU) || engine.NCPU < 1 || !Number.isSafeInteger(engine.NCPU * 1000)
        || !Number.isSafeInteger(engine.MemTotal) || engine.MemTotal < 1) throw new Error('Invalid Docker engine capacity or API version');
      return [engine, version] as const;
    } catch { throw new MachinePreflightError('docker_unavailable'); }
  }

  private async verifyImage(role: Role, reference: string, architecture: string, gui: boolean) {
    if (!pinnedImage(reference) || !this.policy.allowed[role].includes(reference)) throw new MachinePreflightError('image_rejected');
    try {
      const image = await this.docker.getImage(reference).inspect();
      if (gui && image.Config?.Labels?.['org.gaia.gui-delivery.version'] !== '1') throw new Error('GUI image feature differs');
      const bound = reference.startsWith('sha256:') ? image.Id === reference : image.RepoDigests?.includes(reference);
      if (!bound || !/^sha256:[a-f0-9]{64}$/.test(image.Id) || linuxArchitecture(image.Os, image.Architecture) !== architecture) throw new Error('Docker image digest or architecture differs from policy');
      return { role, reference, imageId: image.Id, architecture };
    } catch { throw new MachinePreflightError('image_unavailable'); }
  }
}

function linuxArchitecture(os: string, architecture: string): 'linux/amd64' | 'linux/arm64' {
  if (os !== 'linux') throw new MachinePreflightError('architecture_unsupported');
  if (['amd64', 'x86_64'].includes(architecture)) return 'linux/amd64';
  if (['arm64', 'aarch64'].includes(architecture)) return 'linux/arm64';
  throw new MachinePreflightError('architecture_unsupported');
}

export function pinnedImage(value: string): boolean { return /^(?:[a-zA-Z0-9./:_-]+@)?sha256:[a-f0-9]{64}$/.test(value); }

export class MachinePreflightError extends Error {
  constructor(readonly code: 'storage_unavailable' | 'docker_unavailable' | 'docker_mode_unsupported' | 'architecture_unsupported' | 'image_rejected' | 'image_unavailable') { super(code); }
}
