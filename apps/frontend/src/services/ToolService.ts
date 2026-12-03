import { GaiaFrameworkClient } from "@gaia-framework/browser-sdk";
import type { ToolsResponse, ToolInfo } from "@gaia-framework/browser-sdk";

export class ToolService {
  constructor(private readonly client: GaiaFrameworkClient) {
  }

  async listTools(): Promise<ToolInfo[]> {
    const response: ToolsResponse = await this.client.tools.listTools();
    return response.tools;
  }
}