import { BaseSpeechProvider } from "./BaseSpeechProvider.js";
import { SpeechToTextModelInfo } from "../../models/speech/SpeechModelInfo.js";
import { TranscriptionContext, TranscriptionEvent, TranscriptionProviderCapability, TranscriptionResult } from "../../models/speech/Transcription.js";

export interface SpeechRecognitionOptions extends TranscriptionContext {
  fileName?: string;
  mimeType?: string;
  abortSignal?: AbortSignal | null;
}

/**
 * Interface for speech-to-text providers.
 *
 * Implementations of this interface are responsible for converting audio input into text,
 * optionally using a specified model.
 */
export interface SpeechToTextProvider extends BaseSpeechProvider {
  /**
   * The unique identifier for the speech-to-text provider.
   */
  id: string;

  /** Returns models that GAIA can explicitly select for this provider. */
  getModels?(): readonly SpeechToTextModelInfo[];
  getTranscriptionCapabilities?(): TranscriptionProviderCapability;
  transcribe?(audio: Buffer, model?: string, options?: SpeechRecognitionOptions): Promise<TranscriptionResult>;
  streamTranscription?(audio: Buffer, model?: string, options?: SpeechRecognitionOptions): AsyncIterable<TranscriptionEvent>;
  
  /**
   * Recognizes and transcribes speech from the provided audio buffer.
   *
   * @param audioBuffer - The audio data to transcribe, as a Buffer.
   * @param model - (Optional) The identifier of the speech recognition model to use. If not provided, a default model may be used.
   * @returns A promise that resolves to the recognized text.
   */
  recognizeSpeech(
    audioBuffer: Buffer,
    model?: string,
    options?: SpeechRecognitionOptions,
  ): Promise<string>;
}
