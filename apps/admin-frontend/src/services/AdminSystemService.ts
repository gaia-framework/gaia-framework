import type { GaiaFrameworkClient } from '@gaia-framework/browser-sdk';

export class AdminSystemService {
  constructor(private readonly client: GaiaFrameworkClient) {}

  getStatus() {
    return this.client.admin.getOperationsStatus();
  }
}
