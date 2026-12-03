import type { MachineAssignment, WorkspacePerformanceSample } from '@gaia-framework/workspace-machine-protocol';
import type { ManagedWorkspace, ManagedWorkspaceStore } from './WorkspaceLifecycleContracts.js';

interface Counters { identity: string; cpuNs: number; memoryBytes: number; supports60: boolean; interactiveDrag?: boolean; orderedPointer?: boolean; hoverGesture?: boolean }

/** One bounded observation in flight. Sampling can never delay admission or a heartbeat. */
export class WorkspacePerformanceSampler {
  private pending = false;
  private latest?: { assignment: string; samples: WorkspacePerformanceSample[] };
  private previous = new Map<string, { cpuNs: number; at: number }>();

  constructor(private readonly store: Pick<ManagedWorkspaceStore, 'listExisting'>,
    private readonly read: (workspace: ManagedWorkspace) => Promise<Counters | undefined>) {}

  snapshot(assignment: MachineAssignment): WorkspacePerformanceSample[] {
    const key = JSON.stringify([assignment.machineId, assignment.computerId, assignment.userId, assignment.assignmentGeneration]);
    if (!this.pending) {
      this.pending = true;
      void this.collect(assignment).then(samples => { this.latest = { assignment: key, samples }; })
        .catch(() => { this.latest = undefined; }).finally(() => { this.pending = false; });
    }
    return this.latest?.assignment === key ? this.latest.samples.filter(s => Date.now() - s.observedAt <= 35_000) : [];
  }

  private async collect(assignment: MachineAssignment): Promise<WorkspacePerformanceSample[]> {
    const workspaces = (await this.store.listExisting()).filter(({ binding, state, spec }) =>
      state === 'running' && spec.gui && binding.machineId === assignment.machineId && binding.userId === assignment.userId &&
      binding.computerId === assignment.computerId && binding.assignmentGeneration === assignment.assignmentGeneration);
    const next = new Map<string, { cpuNs: number; at: number }>();
    const samples: WorkspacePerformanceSample[] = [];
    for (const workspace of workspaces.slice(0, 32)) {
      const counters = await this.read(workspace).catch(() => undefined);
      if (!counters || !Number.isSafeInteger(counters.memoryBytes) || counters.memoryBytes < 0 || !Number.isFinite(counters.cpuNs)) continue;
      const at = performance.now(), previous = this.previous.get(counters.identity);
      next.set(counters.identity, { at, cpuNs: counters.cpuNs });
      if (!previous || at - previous.at < 100 || at - previous.at > 60_000 || counters.cpuNs < previous.cpuNs) continue;
      const cpuMillis = Math.round((counters.cpuNs - previous.cpuNs) / ((at - previous.at) * 1000));
      if (cpuMillis > 128_000 || counters.memoryBytes > 2 ** 40) continue;
      samples.push({ workspaceId: workspace.binding.workspaceId, generation: workspace.binding.workspaceGeneration,
        observedAt: Date.now(), cpuMillis, memoryBytes: counters.memoryBytes, supports60: counters.supports60,
        ...(counters.hoverGesture && counters.orderedPointer && { hoverGesture: true as const }),
        ...(counters.orderedPointer && { orderedPointer: true as const }),
        ...(counters.interactiveDrag && { interactiveDrag: true as const }),
        cpuLimitMillis: workspace.spec.cpuMillis, memoryLimitBytes: workspace.spec.memoryBytes });
    }
    this.previous = next;

    return samples;
  }
}
