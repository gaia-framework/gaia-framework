import { posix } from 'node:path';
import { parseGuiRuntimePolicy, type GuiRuntimePolicy } from './GuiRuntimePolicy.js';
import { createHash } from 'node:crypto';
import { assertDiskConfig, type RetainedDataDiskConfig } from '../storage/RetainedDataDisk.js';
import { pinnedImage, type MachineImagePolicy } from '../infrastructure/docker/DockerMachinePreflight.js';
import type { MachineWorkspaceCapacity } from '../workspaces/WorkspaceLifecycleContracts.js';

export interface MachineAgentConfig {
  version: 1;
  endpoint: string;
  caPem?: string;
  disk: RetainedDataDiskConfig;
  images: MachineImagePolicy;
  capacity: MachineWorkspaceCapacity;
  pendingCapacityPolicyHandoff?: true;
  nativeCapacityPolicySha256?: string;
  guiDelivery?: GuiRuntimePolicy;
}

/** Local operator configuration; management frames cannot change paths, images or capacity. */
export function parseMachineAgentConfig(contents: string): MachineAgentConfig {
  try {
    const value: unknown = JSON.parse(contents);
    const config = object(value, ['version', 'endpoint', 'caPem', 'disk', 'images', 'capacity', 'pendingCapacityPolicyHandoff', 'guiDelivery', 'nativeCapacityPolicySha256']);
    if (config.version !== 1 || typeof config.endpoint !== 'string') throw new Error('Invalid agent configuration version or endpoint type');
    const endpoint = new URL(config.endpoint);
    if (endpoint.protocol !== 'wss:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error('Machine endpoint must be a protected WebSocket URL');
    const caPem = certificate(config.caPem);
    const disk = dataDisk(config.disk), images = imagePolicy(config.images), capacity = machineCapacity(config.capacity);
    const nativeCapacityPolicySha256 = nativePolicyReference(config.nativeCapacityPolicySha256);
    if (nativeCapacityPolicySha256 !== undefined && (config.pendingCapacityPolicyHandoff !== true || config.guiDelivery !== undefined)) throw new Error('Native capacity requires a pending headless handoff');
    return { version: 1, endpoint: config.endpoint, ...(caPem ? { caPem } : {}), disk, images, capacity, ...pendingHandoffCapability(config.pendingCapacityPolicyHandoff),
      ...(nativeCapacityPolicySha256 === undefined ? {} : { nativeCapacityPolicySha256 }),
      ...(config.guiDelivery === undefined ? {} : { guiDelivery: parseGuiRuntimePolicy(config.guiDelivery) }) };
  } catch { throw new Error('Machine agent configuration is invalid'); }
}

/** Fingerprint public protected operator configuration; enrollment/run secrets are not config fields. */
export function machineAgentConfigDigest(config: MachineAgentConfig): string {
  if (config.nativeCapacityPolicySha256 !== undefined && (config.pendingCapacityPolicyHandoff !== true || config.guiDelivery !== undefined)) throw new Error('Unsupported native machine configuration');
  return createHash('sha256').update(JSON.stringify({ version: config.version, endpoint: config.endpoint, caPem: config.caPem ?? null,
    disk: { mountpoint: config.disk.mountpoint, filesystemUuid: config.disk.filesystemUuid, minimumAvailableBytes: config.disk.minimumAvailableBytes },
    images: { architecture: config.images.architecture, allowed: { supervisor: [...config.images.allowed.supervisor], workload: [...config.images.allowed.workload] } },
    capacity: { cpuMillis: config.capacity.cpuMillis, memoryBytes: config.capacity.memoryBytes },
    ...(config.pendingCapacityPolicyHandoff === true ? { pendingCapacityPolicyHandoff: true } : {}),
    ...(config.nativeCapacityPolicySha256 === undefined ? {} : { nativeCapacityPolicySha256: nativePolicyReference(config.nativeCapacityPolicySha256) }),
    ...(config.guiDelivery === undefined ? {} : { guiDelivery: parseGuiRuntimePolicy(config.guiDelivery) }) })).digest('hex');
}

export function machineStatePath(config: MachineAgentConfig): string {
  return posix.join(config.disk.mountpoint, 'machine-agent');
}

function pendingHandoffCapability(value: unknown): { pendingCapacityPolicyHandoff?: true } {
  if (value === undefined) return {};
  if (value !== true) throw new Error('Invalid pending capacity handoff capability');
  return { pendingCapacityPolicyHandoff: true };
}

function dataDisk(value: unknown): RetainedDataDiskConfig {
  const disk = object(value, ['mountpoint', 'filesystemUuid', 'minimumAvailableBytes']);
  if (typeof disk.mountpoint !== 'string' || typeof disk.filesystemUuid !== 'string' || typeof disk.minimumAvailableBytes !== 'number') throw new Error('Invalid retained DATA disk settings');
  const config = { mountpoint: disk.mountpoint, filesystemUuid: disk.filesystemUuid, minimumAvailableBytes: disk.minimumAvailableBytes };
  assertDiskConfig(config);
  return config;
}

function imagePolicy(value: unknown): MachineImagePolicy {
  const images = object(value, ['architecture', 'allowed']);
  if (images.architecture !== 'linux/amd64' && images.architecture !== 'linux/arm64') throw new Error('Unsupported machine image architecture');
  const allowed = object(images.allowed, ['supervisor', 'workload']);
  return { architecture: images.architecture,
    allowed: { supervisor: roleImages(allowed.supervisor), workload: roleImages(allowed.workload) } };
}

function roleImages(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 8 || new Set(value).size !== value.length
    || !value.every(image => typeof image === 'string' && pinnedImage(image))) throw new Error('Invalid machine image allowlist');
  return value;
}

function machineCapacity(value: unknown): MachineWorkspaceCapacity {
  const capacity = object(value, ['cpuMillis', 'memoryBytes']);
  if (!positiveInteger(capacity.cpuMillis) || !positiveInteger(capacity.memoryBytes)) throw new Error('Machine capacity must use positive integer units');
  if (capacity.cpuMillis < 100 || capacity.memoryBytes < 134_217_728) throw new Error('Machine capacity is below the workspace minimum');
  return { cpuMillis: capacity.cpuMillis, memoryBytes: capacity.memoryBytes };
}

function positiveInteger(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value > 0; }

function certificate(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > 65_536 || value.includes('PRIVATE KEY')
    || !/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\s*$/.test(value)) throw new Error('Invalid machine endpoint CA certificate');
  return value;
}

function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw new Error('Invalid machine configuration fields');
  return value as Record<string, unknown>;
}

function nativePolicyReference(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new Error('Invalid native policy reference');
  return value;
}
