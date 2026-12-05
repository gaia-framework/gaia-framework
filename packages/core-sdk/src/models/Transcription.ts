export interface TranscriptionContext {
  prompt?: string;
  keywords?: string[];
  languages?: string[];
  mode?: "verbatim" | "smart";
  diarization?: boolean;
  timestamps?: boolean;
}

export interface TranscriptionResult {
  text: string;
  segments?: TranscriptSegment[];
  languages?: { code: string }[];
  words?: { text: string; speaker?: string; startSeconds?: number; endSeconds?: number }[];
}

export interface TranscriptSegment {
  id: string;
  text: string;
  speaker?: string;
  startSeconds?: number;
  endSeconds?: number;
}

export type TranscriptionEvent =
  | { type: "transcript.delta"; delta: string }
  | { type: "transcript.snapshot"; result: TranscriptionResult }
  | { type: "transcript.completed"; result: TranscriptionResult };

export type TranscriptionDelay = "minimal" | "low" | "medium" | "high" | "xhigh";
export interface TranscriptionModelCapability {
  id: string;
  providerModel: string;
  displayName: string;
  modes: ("file" | "file-stream" | "live")[];
  settings: (keyof TranscriptionContext)[];
  languageHintMode?: "single" | "multiple";
  languageHintFormat?: "bcp47";
  maxKeywords?: number;
  maxAudioSeconds?: number;
  maxAnnotatedAudioSeconds?: number;
  maxSessionMs?: number;
  diarizationRequiresTimestamps?: boolean;
  annotationExcludesKeywords?: boolean;
  annotationsWithSmart?: boolean;
  /** Speaker labels or timestamps require non-streamed file transcription. */
  annotationsRequireCompletedFile?: boolean;
  timestampGranularity?: "word" | "turn";
  supportedLanguages?: { code: string; name: string }[];
  formats: string[];
  maxUploadBytes?: number;
  delays?: TranscriptionDelay[];
  liveBehavior?: "continuous" | "committed-turn";
  turnDetections?: ("server_vad" | "manual")[];
}

export interface TranscriptionProviderCapability {
  id: string;
  configured: boolean;
  access: "unverified";
  models: TranscriptionModelCapability[];
}

export interface TranscriptionCapabilities {
  providers: TranscriptionProviderCapability[];
  defaults: { file?: string; live?: string };
  limits: { sessionMs: number; idleMs: number; finalizationMs: number; maxFrameBytes: number };
}

export interface LiveTranscriptionConfiguration extends TranscriptionContext {
  model?: string;
  delay?: TranscriptionDelay;
  turnDetection?: "server_vad" | "manual";
}

export type LiveTranscriptionCommand =
  | { type: "transcription.configure"; config: LiveTranscriptionConfiguration }
  | { type: "transcription.audio"; audio: string }
  | { type: "transcription.commit" | "transcription.stop" | "transcription.cancel" };

export type LiveTranscriptionEvent = {
  sessionId: string;
  sequence: number;
} & (
  | { type: "transcription.configured"; model: string; limits: TranscriptionCapabilities["limits"] }
  | { type: "transcription.partial"; itemId: string; previousItemId?: string | null; text: string }
  | { type: "transcription.final"; itemId: string; previousItemId?: string | null; text: string; languages?: { code: string }[]; speaker?: string; startSeconds?: number; endSeconds?: number }
  | { type: "transcription.committed"; itemId: string; previousItemId: string | null }
  | { type: "transcription.stopped"; complete: boolean }
  | { type: "transcription.failure"; code: string; message: string }
);
