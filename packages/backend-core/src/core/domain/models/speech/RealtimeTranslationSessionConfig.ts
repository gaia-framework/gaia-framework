export interface RealtimeTranslationSessionConfig {
  targetLanguage: string;
  sourceLanguage?: string;
  model?: string;
  noiseReductionEnabled?: boolean;
}