import { RealtimeSessionConfig } from "../../../domain/models/speech/RealtimeSessionConfig.js";
import { RealtimeTranslationLanguage, RealtimeTranslationProviderCapability } from "../../../domain/models/speech/RealtimeTranslationLanguage.js";
import { RealtimeTranslationSessionConfig } from "../../../domain/models/speech/RealtimeTranslationSessionConfig.js";
import { RealtimeConversationContext } from "../realtime/RealtimeConversationContextService.js";
import type { RealtimeToolApprovalDecisionInput } from "../../../domain/ports/speech/RealtimeProvider.js";
import type { SpeechRecognitionOptions } from "../../../domain/ports/speech/SpeechToTextProvider.js";
import type { SpeechSynthesisOptions, SpeechSynthesisResult } from '../../../domain/models/speech/SpeechSynthesis.js';

export interface SpeechAppService {
  synthesize(
    text: string,
    userId: string,
    voiceName?: string,
    platform?: string,
    model?: string,
    instructions?: string,
    options?: SpeechSynthesisOptions,
  ): Promise<Buffer>;
  synthesizeResult?(
    text: string, userId: string, voiceName?: string, platform?: string,
    model?: string, instructions?: string, options?: SpeechSynthesisOptions,
  ): Promise<SpeechSynthesisResult>;
  recognize(
    audioBuffer: Buffer,
    platform?: string,
    model?: string,
    options?: SpeechRecognitionOptions,
  ): Promise<string>;
  openConnectionToProvider(
    connectionId: string,
    platform: string | undefined,
    userId: string,
    conversationId?: string,
    config?: RealtimeSessionConfig,
    abortSignal?: AbortSignal,
  ): Promise<RealtimeConversationContext>;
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
