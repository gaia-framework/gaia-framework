import { VoicePlatform } from "../../models/speech/SpeechVoices.js";
import { BaseSpeechProvider } from "./BaseSpeechProvider.js";
import { TextToSpeechModelInfo } from "../../models/speech/SpeechModelInfo.js";
import type { SpeechSynthesisOptions, SpeechSynthesisResult } from '../../models/speech/SpeechSynthesis.js';

export interface ProviderSynthesisOptions extends SpeechSynthesisOptions {
  /** Set by the domain service only after resolving an authenticated owner's saved voice. */
  ownedVoice?: { externalVoiceId: string };
}

/**
 * Interface for text-to-speech (TTS) providers.
 *
 * Implementations of this interface are responsible for converting text into speech audio
 * using various voices and models. Providers may support different sets of voices, models,
 * and additional synthesis instructions.
 */
export interface TextToSpeechProvider extends BaseSpeechProvider {
  /**
   * Unique identifier for the text-to-speech provider.
   */
  id: string;
  readonly supportsPersonalAndSystemVoices?: boolean;

  /** Returns models that GAIA can explicitly select for this provider. */
  getModels?(): readonly TextToSpeechModelInfo[];

  /**
   * Synthesizes speech audio from the provided text.
   *
   * @param text - The text to convert to speech.
   * @param voiceName - (Optional) The name of the voice to use for synthesis. If not specified, the provider's default voice may be used.
   * @param model - (Optional) The identifier of the TTS model to use. If not specified, the provider's default model may be used.
   * @param instructions - (Optional) Additional instructions or parameters for speech synthesis (e.g., style, emotion).
   * @returns A promise that resolves to a Buffer containing the synthesized audio data.
   */
  synthesizeSpeech(
    text: string,
    voiceName?: string,
    model?: string,
    instructions?: string,
    options?: ProviderSynthesisOptions,
  ): Promise<Buffer>;

  /** Optional enhanced contract; buffer-only custom providers remain supported. */
  synthesizeSpeechResult?(
    text: string, voiceName?: string, model?: string, instructions?: string,
    options?: ProviderSynthesisOptions,
  ): Promise<SpeechSynthesisResult>;

  /**
   * Lists all available voices supported by this provider.
   *
   * @returns A promise that resolves to a VoicePlatform object containing available voices and related metadata.
   */
  listVoices(): Promise<VoicePlatform>;
}
