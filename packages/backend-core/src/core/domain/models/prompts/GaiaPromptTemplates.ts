export interface GaiaPromptTemplates {
  readonly defaultSystemMessage: string;
  readonly memoryMessagePrefix: string;
  readonly conversationRecapInstructions: string;
}

export interface GaiaPromptOverrides {
  readonly defaultSystemMessage?: string;
  readonly memoryMessagePrefix?: string;
  readonly conversationRecapInstructions?: string;
}
