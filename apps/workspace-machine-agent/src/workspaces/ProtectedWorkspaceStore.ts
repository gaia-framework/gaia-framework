import { readdir } from 'node:fs/promises';
import { MachineOperationSchema } from '@gaia-framework/workspace-machine-protocol';
import type { ManagedWorkspace, ManagedWorkspaceStore } from './WorkspaceLifecycleContracts.js';
import { ProtectedStateDirectory } from '../state/ProtectedStateDirectory.js';
import { WorkspaceAdmissionFences } from './capacity/WorkspaceAdmissionFences.js';
import type { WorkspaceBinding } from '@gaia-framework/workspace-machine-protocol';

/** Lifecycle metadata only. Run and machine credentials have separate private storage. */
export class ProtectedWorkspaceStore implements ManagedWorkspaceStore {
  private readonly fences: WorkspaceAdmissionFences;

  constructor(private readonly state: ProtectedStateDirectory) { this.fences = new WorkspaceAdmissionFences(state); }

  assertAdmission(binding: WorkspaceBinding): Promise<void> { return this.fences.assertAdmission(binding); }

  fenceAdmission(binding: WorkspaceBinding, action: 'stop' | 'delete'): Promise<void> { return this.fences.fence(binding, action); }

  async find(workspaceId: string): Promise<ManagedWorkspace | undefined> {
    const contents = await this.state.read('workspaces', `${workspaceId}.json`);
    return contents ? parseStoredManagedWorkspace(contents, workspaceId) : undefined;
  }

  async list(): Promise<ManagedWorkspace[]> {
    const names = await readdir(await this.state.directory('workspaces'));
    return this.readRecords(names, workspaceId => this.find(workspaceId));
  }

  async listExisting(): Promise<ManagedWorkspace[]> {
    const records = await this.state.readExistingDirectory('workspaces', (names, readRecord) =>
      this.readRecords(names, async workspaceId =>
        parseStoredManagedWorkspace(await readRecord(`${workspaceId}.json`), workspaceId)));
    return records ?? [];
  }

  async readForReconciliation<T>(observe: (workspaces: readonly ManagedWorkspace[]) => Promise<T>): Promise<T> {
    const observed = await this.state.readExistingDirectory('workspaces', async (names, readRecord) => {
      const records = await this.strictReservationRecords(names, readRecord), original = JSON.stringify(records);
      const value = await observe(records);
      if (JSON.stringify(await this.strictReservationRecords(names, readRecord)) !== original) throw new Error('Reservation records changed during observation');
      return { value };
    });
    if (observed !== undefined) return observed.value;
    const value = await observe(Object.freeze([]));
    const appeared = await this.state.readExistingDirectory('workspaces', () => true);
    if (appeared !== undefined) throw new Error('Absent reservation namespace appeared during observation');

    return value;
  }

  private async strictReservationRecords(names: readonly string[], readRecord: (name: string) => Promise<string>) {
    if (names.some(name => !/^[a-f0-9-]{36}\.json$/i.test(name))) throw new Error('Incomplete reservation namespace requires recovery');
    const records = await this.readRecords(names, async workspaceId =>
      parseStoredManagedWorkspace(await readRecord(`${workspaceId}.json`), workspaceId));
    return Object.freeze(records.map(record => Object.freeze({ ...record,
      binding: Object.freeze({ ...record.binding }), spec: Object.freeze({ ...record.spec }) })));
  }

  private async readRecords(names: readonly string[], read: (workspaceId: string) => Promise<ManagedWorkspace | undefined>): Promise<ManagedWorkspace[]> {
    const records: ManagedWorkspace[] = [];
    for (const name of names) {
      if (/^[a-f0-9-]{36}\.json\.[a-f0-9-]{36}\.pending$/i.test(name)) continue;
      if (!/^[a-f0-9-]{36}\.json$/i.test(name)) throw new Error('Unexpected workspace state entry');
      const record = await read(name.slice(0, -5));
      if (!record) throw new Error('Workspace reservation disappeared');
      records.push(record);
    }
    return records;
  }

  async save(workspace: ManagedWorkspace): Promise<void> {
    const text = JSON.stringify(workspace);
    parseStoredManagedWorkspace(text, workspace.binding.workspaceId);
    await this.state.replace('workspaces', `${workspace.binding.workspaceId}.json`, text);
  }
}

export function parseStoredManagedWorkspace(text: string, workspaceId: string): ManagedWorkspace {
  const value: unknown = JSON.parse(text);
  const fields = workspaceFields(value);
  const operation = MachineOperationSchema.parse({ version: 1, id: fields.operationId, kind: 'workspace.ensure',
    binding: fields.binding, spec: fields.spec, requestDigest: '0'.repeat(64) });
  if (operation.kind !== 'workspace.ensure' || operation.binding.workspaceId !== workspaceId
    || !['provisioning', 'running', 'stopped', 'deleted', 'outcome_unknown'].includes(String(fields.state))
    || typeof fields.updatedAt !== 'string' || !Number.isFinite(Date.parse(fields.updatedAt))) throw new Error('Invalid workspace state binding');

  return { binding: operation.binding, spec: operation.spec, operationId: operation.id,
    state: fields.state as ManagedWorkspace['state'], updatedAt: fields.updatedAt };
}

function workspaceFields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid workspace state');
  const fields = value as Record<string, unknown>;
  const keys = ['binding', 'spec', 'operationId', 'state', 'updatedAt'];
  if (Object.keys(fields).length !== keys.length || !Object.keys(fields).every(key => keys.includes(key))) throw new Error('Invalid workspace state fields');
  return fields;
}
