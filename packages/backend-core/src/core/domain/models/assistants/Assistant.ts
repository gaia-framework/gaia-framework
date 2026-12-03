import type { DelegationSettings } from '../subagents/DelegationSettings.js';
import { ToolReference } from "../tools/ToolReference.js";

export interface Assistant {
  voiceDelegationMode?: 'client' | 'responses';
  delegation?: DelegationSettings;
  id: string;
  name: string;
  description: string;
  model: string;
  instructions: string;
  instructionsId?: string;
  createdAt: string;
  externalId?: string;
  createdBy: string;
  tools?: ToolReference[] | null;
}
