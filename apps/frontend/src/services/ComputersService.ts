import type { ComputerInventoryOptions, ComputerLifecycleAction, ComputerPageOptions, GaiaFrameworkClient, WorkspaceGuiClient } from '@gaia-framework/browser-sdk';

export class ComputersService {
  readonly gui: WorkspaceGuiClient;

  constructor(private readonly client: Pick<GaiaFrameworkClient, 'computers' | 'workspaceGui'>) { this.gui = client.workspaceGui; }

  list(options: ComputerInventoryOptions = {}) { return this.client.computers.list(options); }

  setPreference(id: string | null, conversationId?: string) { return this.client.computers.setPreference(id, conversationId); }

  inspect(id: string) { return this.client.computers.inspect(id); }

  workspaces(id: string, options: ComputerPageOptions = {}) { return this.client.computers.workspaces(id, options); }

  create(input: { name: string; profileId?: string }) { return this.client.computers.create(input); }

  operate(id: string, action: ComputerLifecycleAction, operationId: string) { return this.client.computers.operate(id, action, operationId); }
}
