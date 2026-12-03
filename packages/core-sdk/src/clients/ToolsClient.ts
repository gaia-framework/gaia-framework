import { ToolsResponse } from "../models/tools/responses/ToolsResponses";
import { Transport } from "../transport/Transport";
import { RequestOptions } from "../types";

export class ToolsClient {
  constructor(private readonly transport: Transport) { }

  async listTools(options?: RequestOptions): Promise<ToolsResponse> {
    const response = await this.transport.request('/tools', {
      method: 'GET'
    }, options?.token);

    if (!response.ok) {
      throw new Error(`Failed to get tools: ${response.status} ${response.statusText}`);
    }

    return response.json();
  }

  async getToolCount(options?: RequestOptions): Promise<number> {
    const response = await this.listTools(options);
    return response.totalResults;
  }
}