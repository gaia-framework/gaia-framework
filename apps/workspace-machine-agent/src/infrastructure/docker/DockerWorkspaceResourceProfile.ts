import type Docker from 'dockerode';
import { WorkspaceLifecycleError } from '../../workspaces/WorkspaceLifecycleContracts.js';
import { supportsGuiWorkspaceReservation } from '@gaia-framework/workspace-machine-protocol';

export const GUI_CONTAINER_RESOURCE_PROFILE = 'gui-v1';

/** A fresh Firefox profile on a cold gallery disk can take tens of seconds to acknowledge input. */
export function workloadReadinessTimeoutMs(spec: { gui?: boolean | undefined }): number {
  return spec.gui ? 60_000 : 15_000;
}

export {
  GUI_WORKSPACE_MINIMUM_CPU_MILLIS as GUI_MINIMUM_WORKSPACE_CPU_MILLIS,
  GUI_WORKSPACE_MINIMUM_MEMORY_BYTES as GUI_MINIMUM_WORKSPACE_MEMORY_BYTES,
} from '@gaia-framework/workspace-machine-protocol';

interface WorkspaceResources { cpuMillis: number; memoryBytes: number; gui?: boolean | undefined }
type Role = 'supervisor' | 'workload';
export interface WorkspaceContainerResources {
  readonly nanoCpus: number;
  readonly memoryBytes: number;
  readonly pidsLimit: number;
  readonly init: boolean;
}
interface ObservedContainerResources extends Pick<Docker.HostConfig, 'NanoCpus' | 'Memory' | 'PidsLimit'> {
  Init?: boolean | null | undefined;
}

/** The reservation remains the whole workspace; both roles retain the original equal CPU/RAM split.
 * GUI includes Firefox's processes AND threads. Its bounded task budget and an orphan-reaping init
 * are part of the supported profile, rather than a change to sandbox permissions or headless limits.
 */
export function workspaceContainerResources(spec: WorkspaceResources, role: Role): Readonly<WorkspaceContainerResources> {
  if (!['supervisor', 'workload'].includes(role) || !Number.isSafeInteger(spec.cpuMillis) || spec.cpuMillis < 1
    || !Number.isSafeInteger(spec.memoryBytes) || spec.memoryBytes < 2
    || spec.gui !== undefined && typeof spec.gui !== 'boolean'
    || spec.gui && !supportsGuiWorkspaceReservation(spec)) {
    throw new WorkspaceLifecycleError('capacity_unavailable');
  }
  const nanoCpus = Math.floor(spec.cpuMillis * 1_000_000 / 2), memoryBytes = Math.floor(spec.memoryBytes / 2);
  if (!Number.isSafeInteger(nanoCpus) || nanoCpus < 1) throw new WorkspaceLifecycleError('capacity_unavailable');
  const guiWorkload = Boolean(spec.gui) && role === 'workload';

  return Object.freeze({ nanoCpus, memoryBytes, pidsLimit: guiWorkload ? 512 : 128, init: guiWorkload });
}

/** Predicate over an actual Docker readback; this value alone grants no ownership or admission. */
export function assertGuiContainerResources(spec: WorkspaceResources, role: Role, actual: ObservedContainerResources): void {
  if (!spec.gui) return;
  const expected = workspaceContainerResources(spec, role);
  const initMatches = expected.init ? actual.Init === true : actual.Init === false || actual.Init === null || actual.Init === undefined;
  if (actual.NanoCpus !== expected.nanoCpus || actual.Memory !== expected.memoryBytes
    || actual.PidsLimit !== expected.pidsLimit || !initMatches) {
    throw new Error('GUI container resource or init profile differs');
  }
}
