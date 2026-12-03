import type { WorkspaceKubernetesProfile } from '../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import type { ComputerComputeProvider } from '../../../domain/ports/providers/computers/ComputerComputeProvider.js';
import { KubernetesWorkspaceClient } from './KubernetesWorkspaceClient.js';

/** Starting a pooled Computer opens admission against infrastructure owned by its operator. */
export class KubernetesComputerComputeProvider implements ComputerComputeProvider {
  constructor(
    private readonly options: WorkspaceKubernetesProfile,
    private readonly client: Pick<KubernetesWorkspaceClient, 'get'> = new KubernetesWorkspaceClient(options),
  ) {}

  async ensureReady(): Promise<void> {
    const account = await this.client.get('serviceaccounts', 'gaia-workspace');
    if (account?.metadata.namespace !== this.options.namespace || account.metadata.name !== 'gaia-workspace'
      || account.metadata.deletionTimestamp || account.automountServiceAccountToken !== false) {
      throw new Error('The Kubernetes workspace service account is unavailable or misconfigured');
    }
  }

  async stop(): Promise<void> {
    // Per-Computer admission closes in the same lifecycle as other shared compute providers.
  }
}
