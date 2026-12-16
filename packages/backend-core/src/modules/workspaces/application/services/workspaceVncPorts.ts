import type { ConfigService } from '@gaia-framework/config';
import type { WorkspaceRunnerStartRequest } from '../../domain/ports/providers/WorkspaceRunnerProviderService.js';

/** Keep the host port ephemeral. An empty Docker HostIp would publish on all interfaces. */
export function workspaceVncPorts(config: ConfigService): NonNullable<WorkspaceRunnerStartRequest['ports']> {
  const hostIp = config.getOptionalString('workspace-executor.vncBindAddress')?.trim() || '127.0.0.1';
  return {
    portBindings: { '5900/tcp': [{ HostIp: hostIp, HostPort: '' }] },
    exposedPorts: { '5900/tcp': {} },
  };
}
