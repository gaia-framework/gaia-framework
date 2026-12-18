import { RealtimeSessionConfig } from "../../models/speech/RealtimeSessionConfig.js";
import { RealtimeTranslationLanguage, RealtimeTranslationProviderCapability } from "../../models/speech/RealtimeTranslationLanguage.js";
import { RealtimeTranslationSessionConfig } from "../../models/speech/RealtimeTranslationSessionConfig.js";
import type { RealtimeToolApprovalDecisionInput } from "../../ports/speech/RealtimeProvider.js";
import type { SpeechRecognitionOptions } from "../../ports/speech/SpeechToTextProvider.js";
import type { SpeechSynthesisOptions, SpeechSynthesisResult } from '../../models/speech/SpeechSynthesis.js';

export interface SpeechService {
  synthesizeSpeech(
    text: string,
    userId: string,
    voiceName?: string,
    platform?: string,
    model?: string,
    instructions?: string,
    options?: SpeechSynthesisOptions,
  ): Promise<Buffer>;

  synthesizeSpeechResult?(
    text: string, userId: string, voiceName?: string, platform?: string,
    model?: string, instructions?: string, options?: SpeechSynthesisOptions,
  ): Promise<SpeechSynthesisResult>;
  
  recognizeSpeech(
    audioBuffer: Buffer,
    platform?: string,
    model?: string,
    options?: SpeechRecognitionOptions,
  ): Promise<string>;

  processRealtimeTextData(
    text: string,
    connectionId: string,
    voiceName?: string,
    platform?: string,
    conversationId?: string
  ): Promise<void>;

  processRealtimeSpeechData(
    audioArray: Uint8Array,
    connectionId: string,
    platform?: string,
    conversationId?: string
  ): Promise<void>;

  submitRealtimeToolApprovalDecision(
    connectionId: string,
    platform: string | undefined,
    input: RealtimeToolApprovalDecisionInput
  ): Promise<void>;

  continueRealtimeResponseAfterClientPlayback(
    connectionId: string,
    platform: string | undefined,
    continuationId: string,
    cancelled?: boolean,
  ): Promise<void>;
  
  openConnectionToProvider(
    connectionId: string,
    platform: string | undefined,
    config?: RealtimeSessionConfig
  ): Promise<void>;

  openTranslationConnectionToProvider(
    connectionId: string,
    platform: string | undefined,
    config: RealtimeTranslationSessionConfig
  ): Promise<void>;

  listRealtimeTranslationCapabilities(): readonly RealtimeTranslationProviderCapability[];

  listRealtimeTranslationLanguages(
    platform: string | undefined
  ): readonly RealtimeTranslationLanguage[];

  processRealtimeTranslationSpeechData(
    audioArray: Uint8Array,
    connectionId: string,
    platform?: string
  ): Promise<void>;
}
