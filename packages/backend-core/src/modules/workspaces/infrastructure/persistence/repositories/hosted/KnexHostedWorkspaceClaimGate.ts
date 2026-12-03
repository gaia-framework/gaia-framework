import type { Knex } from 'knex';
import type { WorkspaceToolClaimGate } from '../../../../../../shared/infrastructure/persistence/WorkspaceToolClaimGate.js';
import type { WorkspaceExecutionProfiles } from '../../../../domain/ports/providers/WorkspaceExecutionProfiles.js';
import { KnexComputerRepository } from '../KnexComputerRepository.js';

export class KnexHostedWorkspaceClaimGate implements WorkspaceToolClaimGate {
  constructor(private readonly profiles: WorkspaceExecutionProfiles) {}

  async defer(trx: Knex.Transaction, runId: string, authorized: readonly string[]): Promise<boolean> {
    const gui = authorized.includes('workspace_gui_run_start');
    if (!gui && !authorized.includes('workspace_run_start')) return false;
    const selected = await trx('run_execution_snapshots as s').join('runs as r', 'r.id', 's.runId')
      .where('r.id', runId).first('r.userId', trx.raw("s.payload->>'computerId' AS id"));
    if (!selected?.id) return false;
    const computer = await trx('workspace_computers').where({ id: selected.id, userId: selected.userId })
      .forUpdate().first('id', 'userId', 'defaultProfileId', 'placement', 'revision', 'status');
    if (!computer || !['stopped', 'starting'].includes(computer.status)) return false;
    const profile = this.profiles.resolvePlacement(computer.placement);
    if (!profile.enabled || !profile.hosted || !profile.machine || profile.id !== computer.defaultProfileId || (gui && !profile.capabilities.gui)) return false;
    await new KnexComputerRepository(trx).requestHostedStart(computer.userId, computer.id, runId);

    return true;
  }
}
