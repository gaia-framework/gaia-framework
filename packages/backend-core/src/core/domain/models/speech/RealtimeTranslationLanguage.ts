export interface RealtimeTranslationLanguage {
  code: string;
  label: string;
}
export interface RealtimeTranslationProviderCapability {
  id: string;
  configured: boolean;
  models: readonly { id: string; label: string }[];
  targetLanguages: readonly RealtimeTranslationLanguage[];
  supportsNoiseReduction: boolean;
}
