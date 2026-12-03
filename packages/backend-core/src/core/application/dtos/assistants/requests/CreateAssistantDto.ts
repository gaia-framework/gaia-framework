import type { ToolReference } from "../../../../domain/models/tools/ToolReference.js";

export interface CreateAssistantDto {
  voiceDelegationMode?: 'client' | 'responses';
  delegation?: { enabled: boolean };
  name: string;
  description: string;
  model: string;
  instructions: string;
  tools?: ToolReference[];
}
