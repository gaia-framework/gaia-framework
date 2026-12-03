import { WorkspaceBindingSchema, type WorkspaceBinding } from '@gaia-framework/workspace-machine-protocol';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { WorkspaceLifecycleError } from '../WorkspaceLifecycleContracts.js';

interface AdmissionFence { binding: WorkspaceBinding; deleted: boolean }

/** Persisted under the installation lock/lifecycle serialization. This blocks starts; it is not writer-stop proof. */
export class WorkspaceAdmissionFences {
  constructor(private readonly state: ProtectedStateDirectory) {}

  async assertAdmission(input: WorkspaceBinding): Promise<void> {
    const binding = WorkspaceBindingSchema.parse(input), saved = await this.read(binding.workspaceId);
    if (!saved) return;
    assertOwner(binding, saved.binding);
    if (saved.deleted) throw new WorkspaceLifecycleError('operation_conflict');
    if (binding.workspaceGeneration <= saved.binding.workspaceGeneration) throw new WorkspaceLifecycleError('stale_generation');
  }

  async fence(input: WorkspaceBinding, action: 'stop' | 'delete'): Promise<void> {
    const binding = WorkspaceBindingSchema.parse(input), saved = await this.read(binding.workspaceId);
    if (saved) {
      assertOwner(binding, saved.binding);
      if (binding.workspaceGeneration < saved.binding.workspaceGeneration) throw new WorkspaceLifecycleError('stale_generation');
    }
    await this.state.replace('workspace-admission-fences', `${binding.workspaceId}.json`, JSON.stringify({
      binding, deleted: Boolean(saved?.deleted || action === 'delete'),
    }));
  }

  private async read(id: string): Promise<AdmissionFence | undefined> {
    const text = await this.state.read('workspace-admission-fences', `${id}.json`);
    if (!text) return undefined;
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== 'object' || !('binding' in value) || !('deleted' in value)
      || Object.keys(value).length !== 2 || typeof value.deleted !== 'boolean') throw new Error('Invalid workspace admission fence');
    const binding = WorkspaceBindingSchema.parse(value.binding);
    if (binding.workspaceId !== id) throw new Error('Workspace admission fence identity conflict');

    return { binding, deleted: value.deleted };
  }
}

function assertOwner(one: WorkspaceBinding, two: WorkspaceBinding): void {
  if (one.workspaceId !== two.workspaceId || one.machineId !== two.machineId || one.computerId !== two.computerId
    || one.userId !== two.userId || one.assignmentGeneration !== two.assignmentGeneration) throw new WorkspaceLifecycleError('binding_conflict');
}
