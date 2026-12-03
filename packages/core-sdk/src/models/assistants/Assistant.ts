import { ToolReference } from "../tools/ToolReference";
import type { DelegationSettings } from '../subagents/DelegationSettings.js';

export interface Assistant {
  voiceDelegationMode?: 'client' | 'responses';
  delegation?: DelegationSettings;
  id: string;
  name: string;
  description: string;
  model: string;
  instructions: string;
  instructionsId?: string;
  resolvedInstructions?: string | null;
  createdAt: string;
  externalId?: string;
  createdBy: string;
  tools?: ToolReference[];
}

/** Persisted optional fields can be null in HTTP responses. */
export type AssistantWire = Omit<Assistant, 'externalId' | 'tools'> & {
  externalId?: string | null;
  tools?: ToolReference[] | null;
};
