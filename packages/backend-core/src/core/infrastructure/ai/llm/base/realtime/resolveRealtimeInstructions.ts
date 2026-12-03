import { GaiaPromptTemplates } from "../../../../../domain/models/prompts/GaiaPromptTemplates.js";

export function resolveRealtimeInstructions(
  instructions: string | null | undefined,
  promptTemplates: GaiaPromptTemplates,
): string {
  return instructions?.trim() || promptTemplates.defaultSystemMessage;
}
