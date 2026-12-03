export type OpenAIRealtimeTranslationServerEvent = {
  type?: string;
  error?: unknown;
  delta?: string;
  transcript?: string;
  [key: string]: unknown;
};