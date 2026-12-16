import { BaseModelInfo } from "../models/BaseModelInfo.js";
import { LLMSettings, ReasoningEffort } from "./LLMSettings.js";

export type ModelModality = 'text' | 'image' | 'audio';

export type VideoExecutionMode = 'client' | 'server';
export type VideoReviewMode = 'auto' | 'full' | 'range';

export interface VideoUnderstandingCapabilities {
  allowedExecutionModes: VideoExecutionMode[];
  defaultExecutionMode: VideoExecutionMode;
  reviewModes: VideoReviewMode[];
  maxHostedVideoBytes?: number;
  hostedFileExpirySeconds?: number;
  /** With GAIA functions enabled, a separate hosted request supplies video observations. */
  hostedToolStrategy?: 'separate_review';
}

export interface AudioUnderstandingOptions {
  review: 'range';
  startSeconds: number;
  endSeconds: number;
}

export interface VideoUnderstandingOptions {
  execution?: VideoExecutionMode;
  review?: VideoReviewMode;
  startSeconds?: number;
  endSeconds?: number;
}

/** Optional limits for chat inputs. Missing fields indicate unknown limits. */
export interface ModelInputLimits {
  /** Total attachments on a new message, including saved references. */
  maxAttachments?: number;
  maxImages?: number;
  /** Per MP4 multipart upload to the private library. */
  uploadPartBytes?: number;
  maxAudioUploadBytes?: number;
  maxAudioRecordingSeconds?: number;
  audioSegmentSeconds?: number;
  maxVideoUploadBytes?: number;
  maxVideos?: number;
  maxAudioFiles?: number;
  /** Combined length of inline data URLs, including their prefixes and base64 padding. */
  maxInlineBytes?: number;
  maxAudioDurationSeconds?: number;
  /** Provider budget across the request, including history and soundtrack excerpts. */
  maxDecodedAudioBytes?: number;
}

// Bound upload fan-out per turn and leave room for the prompt in the 25 MiB JSON envelope.
// Only providers with verified multi-attachment support opt in.
export const chatAttachmentLimits = {
  maxAttachments: 20,
  maxInlineBytes: 24 * 1024 * 1024,
} as const;

export interface LLMInfo extends BaseModelInfo {
  type: 'llm';
  supportsTools?: boolean;
  /** Named tools executed by the provider independently of GAIA function calling. */
  supportedHostedTools?: string[];
  supportsConversationalImageEditing?: boolean;
  supportsInstructions?: boolean;
  supportsReasoning?: boolean;
  supportedReasoningEfforts?: readonly ReasoningEffort[];
  maxContextLength?: number;
  /** Provider input ceiling even when the requested response uses fewer tokens. */
  maxInputTokens?: number;
  maxOutputTokens?: number;
  supportsAgenticVideo?: boolean;
  inputModalities?: string[];
  supportsFastMode?: boolean;
  videoUnderstanding?: VideoUnderstandingCapabilities;
  inputLimits?: ModelInputLimits;
  outputModalities?: ModelModality[];
  defaultSettings?: LLMSettings;
  disabled?: boolean;
  deprecated?: boolean;
}
