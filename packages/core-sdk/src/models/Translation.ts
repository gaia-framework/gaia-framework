export interface TranslationProviderCapability {
  id: string;
  configured: boolean;
  models: { id: string; label: string }[];
  targetLanguages: { code: string; label: string }[];
  supportsNoiseReduction: boolean;
}

export interface TranslationCapabilities {
  providers: TranslationProviderCapability[];
}
