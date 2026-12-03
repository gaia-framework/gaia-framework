import type { ToolReference } from '../../../../domain/models/tools/ToolReference.js';

export interface UpdateAssistantDto {
  voiceDelegationMode?: 'client' | 'responses' | null;
  delegation?: { enabled: boolean };
  name?: string;
  description?: string;
  model?: string;
  instructions?: string;
  tools?: ToolReference[] | null;
}
