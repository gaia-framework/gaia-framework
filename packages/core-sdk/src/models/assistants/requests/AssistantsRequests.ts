import { ToolReference } from "../../tools";
import type { DelegationSettings } from '../../subagents/DelegationSettings.js';

export interface CreateAssistantParams {
  voiceDelegationMode?: 'client' | 'responses';
  delegation?: DelegationSettings;
  name: string;
  description: string;
  model: string;
  instructions: string;
  tools?: ToolReference[];
}

export type UpdateAssistantParams = Partial<Omit<CreateAssistantParams, 'voiceDelegationMode' | 'tools'>> & {
  voiceDelegationMode?: 'client' | 'responses' | null;
  tools?: ToolReference[] | null;
};
