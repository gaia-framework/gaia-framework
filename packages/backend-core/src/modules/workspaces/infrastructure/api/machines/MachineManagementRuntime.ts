import type { WebSocketUpgradeEndpoint } from '../../../../../shared/interfaces/WebSocketUpgradeEndpoint.js';
import type { MachineGateway } from './MachineGateway.js';
import type { MachineInvocationBridge } from './MachineInvocationBridge.js';

/** The upgrade owner drains accepted socket/SQL work before releasing bridge waiters. */
export class MachineManagementRuntime implements WebSocketUpgradeEndpoint {
  constructor(private readonly gateway: MachineGateway, private readonly bridge: MachineInvocationBridge) {}

  tryUpgrade(...args: Parameters<WebSocketUpgradeEndpoint['tryUpgrade']>): boolean {
    return this.gateway.tryUpgrade(...args);
  }

  async close(): Promise<void> {
    try { await this.gateway.close(); }
    finally { this.bridge.stop(); }
  }
}
