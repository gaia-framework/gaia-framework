import type { VoiceCorrectedToolAnswer, VoiceFirstToolProposal } from './VoiceFirstToolProposal.js';
import type { ReasoningEffort } from '../llms/LLMSettings.js';
import type { RealtimeVoiceInfo } from '../speech/RealtimeProviderInfo.js';
import type { ToolReference } from '../tools/ToolReference.js';
import type { VoiceRequestContext, VoiceRequestTarget, VoiceRequestCommand, VoicePendingRequest, VoiceRequestSourceResolution } from './VoiceRequestContext.js';

export const VOICE_PROTOCOL_VERSION = 1 as const;
export const VOICE_SAMPLE_RATE = 24_000 as const;

/** One H.264 Annex B access unit. Restart with in-band parameter sets and an IDR. */
export interface VoiceH264Frame {
  h264: string;
  timestampMs: number;
  sequence: number;
}

export interface VoiceModel {
  id: string;
  displayName: string;
  provider: string;
  providerModel: string;
  runtime: 'realtime' | 'live';
  protocolVersion: 0 | 1;
  websocketRoute: '/realtime' | '/live';
  voices: RealtimeVoiceInfo[];
  defaultVoice: string;
  defaultDelegationMode?: VoiceDelegationMode;
  /** Existing provider default; never implicitly promote Live as the default runtime. */
  isDefault?: boolean;
  audio: { encoding: 'pcm16le'; sampleRate: number; channels: 1 };
  appTransports?: {
    supported: Array<'websocket' | 'webrtc'>;
    preferred: 'websocket' | 'webrtc';
    websocketFallbackEnabled: boolean
  };
  capabilities: {
    continuousAudio: boolean;
    /** Optional camera frames during a call. Never part of conversation history. */
    continuousVideo?: boolean;
    /** When present, the maximum negotiated H.264 stream rate. */
    videoStreamFps?: number;
    delegationModes?: Array<'client' | 'responses'>;
    delegatedWork: boolean;
    textContext: boolean;
    assistantRecording: boolean;
    fullCallRecording: boolean;
    alignedAssistantRecording?: boolean;
  };
  availability: { configured: boolean; access: 'unverified' };
}

export type VoiceDelegationMode = 'client' | 'responses';

export interface VoiceIdentity {
  /** Pinned at admission. Sessions predating this field use client delegation. */
  delegationMode?: VoiceDelegationMode;
  /** Client can inspect and decide child-owned approvals. Pinned at admission; legacy omission disables delegation. */
  supportsSubagents?: boolean;
  supportsAgentTeams?: boolean;
  /** Server configuration pinned at admission and retained across recovery. Omission inherits conversation models. */
  backendModels?: { intent?: string; intentReasoningEffort?: ReasoningEffort; run?: string; runReasoningEffort?: ReasoningEffort };
  /** Pinned when the session is created; omission preserves the legacy prompt. */
  intentReviewProfile?: 'legacy' | 'scoped';
  /** Internal coordinator write fence; never a client-supplied authorization. */
  reviewLeaseOwner?: string;
  /** Pinned at admission; absence retains the legacy coordination policy. */

  /** Delegation-led intake; independent from task-control and request storage versions. */

  sessionId: string;
  conversationId: string;
  userId: string;
  epoch: number;
  generation: number;
}

export type VoiceSessionStatus = 'connecting' | 'active' | 'disconnected' | 'closing' | 'closed' | 'failed';

export type VoiceRecordingStatus = 'off' | 'active' | 'finalizing' | 'available' | 'partial' | 'failed';

export interface VoiceRtcPlaybackReport {
  mediaGeneration: number;
  playbackSeconds: number;
  playing: boolean;
  receivedBytes?: number;
  sentBytes?: number;
  audioEnergy?: number;
  packetsReceived?: number;
  concealedSamples?: number;
  jitter?: number;
  room: string;
  assistantTrackId: string;
  microphoneTrackId: string;
  provenance: 'rtc_track_statistics';
}

export interface VoiceSessionRecord extends VoiceIdentity {
  clientTransport?: 'websocket' | 'webrtc';
  mediaGeneration?: number;
  /** Pin the worker's replay policy at admission. Off disables both worker archives and full-call capture. */
  assistantRecordingScope?: 'session' | 'message' | 'off';
  fullCallRecordingEnabled?: boolean;
  /** Omitted inherits conversation/assistant tools; an empty array explicitly disables selected tools. */
  tools?: ToolReference[];
  /** Caller guidance for speech; does not replace the reasoning assistant's instructions. */
  voiceInstructions?: string;
  modelId: string;
  voice: string;
  status: VoiceSessionStatus;
  contextRevision: number;
  startedAt: number;
  updatedAt: number;
  ownerId: string;
  leaseExpiresAt: number;
  recordingStatus: VoiceRecordingStatus;
  usageSeconds?: number;
  usageComplete: boolean;
  usageByEpoch?: Record<string, { seconds: number; complete: boolean }>;
  playback?: {
    epoch: number;
    receivedSequence: number;
    playedSamples: number;
    queuedSamples: number;
    discardedSamples: number;
    reportedAt: number;
    provenance: 'client_reported'
  };
  rtcPlayback?: VoiceRtcPlaybackReport & { epoch: number; reportedAt: number };
}

export interface VoiceTranscriptFragment {
  id: string;
  sessionId: string;
  epoch: number;
  sequence: number;
  speaker: 'user' | 'assistant';
  text: string;
  startMs: number;
  endMs: number;
  receivedAt: number;
}

export interface VoiceTranscriptEntry {
  id: string;
  messageId: string;
  /** Conversation position once the spoken message has been materialized. */
  messageSequence?: number;
  sessionId: string;
  epoch: number;
  speaker: 'user' | 'assistant';
  index: number;
  revision: number;
  text: string;
  startMs: number;
  endMs: number;
  partial: boolean;
}

export interface VoiceTranscriptUpdate {
  fragment: VoiceTranscriptFragment;
  entry: VoiceTranscriptEntry;
}

export interface VoiceRecordingSegment {
  id: string;
  sessionId: string;
  epoch: number;
  index: number;
  kind: 'assistant' | 'full_call';
  status: 'finalizing' | 'available' | 'partial' | 'failed';
  startMs: number;
  endMs: number;
  mediaId?: string;
  sampleRate: number;
  channels: 1 | 2;
  timing: 'gaia_monotonic' | 'provider_timestamp';
  outputProvenance: 'generated';
  /** Late recovery material for timestamped clips/export, excluded from sequential recording playlists. */
  sourceOnly?: boolean;
  states?: Array<{
    atMs: number;
    microphoneMuted: boolean;
    outputSuppressed: boolean;
    mediaConnected: boolean
  }>;
  gaps: Array<{
    startMs: number;
    endMs: number;
    track: 'input' | 'output';
    reason: string
  }>;
}

export interface VoiceImageReceipt {
  messageId: string;
  commandId: string;
  epoch: number;
  acceptedAt: number;
  attemptedAt: number;
  acknowledgedAt?: number;
}

/** Current assignment authority, independent of a retained worker's immutable origin. */
export interface VoiceChildApprovalTarget {
  runId: string;
  parentRunId: string;
  rootRunId: string;
  subagentId: string;
  conversationId: string;
  admissionSequence: number;
}

export interface VoiceChildApprovalOffer {
  target: VoiceChildApprovalTarget;
  requestId: string;
  checkpointId: string;
  toolCalls: Array<{ providerCallId: string; toolName: string; toolArgumentsHash: string }>;
  fingerprint: string;
  epoch: number;
  generation: number;
  contextRevision: number;
  commandId: string;
  accepted: boolean;
  voiceEligible: boolean;
}

export interface VoiceDelegationRecord {
  firstToolProposal?: VoiceFirstToolProposal;
  correctedToolAnswer?: VoiceCorrectedToolAnswer;
  intentReviewProfile?: 'legacy' | 'scoped';

  reviewScope?: 'delegated_request' | 'delegated_continuation' | 'existing_work' | 'addressed_answer';
  /** Appended evidence may only extend work descended from this admitted delegation. */
  continuation?: {
    delegationId: string;
    entryId: string;
    messageId: string;
    epoch: number;
    characters: number;
    prefixHash: string;
    taskRevision?: number;
    /** The first distinct user caption following an acknowledged result. */
    readbackEntryId?: string;
  };
  /** Review already-received speech after this Run finishes; never admit unrelated work. */
  terminalReview?: { taskId: string; runId: string };
  /** A control review can resolve evidence without consuming it for a later new delegation. */
  consumedForIntake?: boolean;
  tentative?: boolean;
  /** A completed intake clarification is history, not an executable pending request. */
  intakeClarification?: { text: string; messageId?: string };
  /** Bounded evidence captured for one provider handoff, drained without admitting later conversation. */
  admissionEvidence?: Array<{ entryId: string; characters: number; prefixHash: string }>;
  sourceProviderDelegationId?: string;

  /** Present only on the canonical request. Subsequent review rows link by requestId. */
  requestContext?: VoiceRequestContext;
  requestId?: string;
  requestReviewPending?: boolean;
  requestAnswerTarget?: VoiceRequestTarget & { questionId: string };
  requestCommand?: VoiceRequestCommand & { outcome: VoicePendingRequest };
  /** Claimed before provider delivery; an uncertain attempt is never replayed on recovery. */
  imageReceipt?: VoiceImageReceipt;

  /** Immutable reviewed span; later appended speech is separate input. */
  inputSpan?: {
    entryId: string;
    messageId: string;
    start: number;
    text: string;
    prefixHash: string;
    endMs: number;
    parts?: Array<{
      entryId: string;
      messageId: string;
      start: number;
      text: string;
      prefixHash: string;
      endMs: number
    }>
  };
  consumedSpans?: Array<{
    entryId: string;
    start: number;
    characters: number;
    prefixHash: string
  }>;
  consumedCharacters?: number;
  consumedPrefixHash?: string;
  clarificationTarget?: { taskId: string; holdId: string };
  id: string;
  /** GAIA task identity is independent of the provider delegation and Run. */
  taskId?: string;
  /** Semantic snapshot version; receipt acknowledgements and review watermarks merge independently. */
  revision?: number;
  reviewedContextRevision?: number;
  taskRevision?: number;
  reconcilesRunIds?: string[];
  transition?: {
    action: 'cancel' | 'correct';
    previousDelegationId: string;
    previousRunId: string;
    taskId: string;
    taskRevision: number;
    reconcilesRunIds: string[]
  };
  delivery?: {
    state: 'sent' | 'accepted' | 'uncertain' | 'superseded';
    epoch: number;
    commandId: string;
    readbackAnchor?: NonNullable<VoiceDelegationRecord['admissionEvidence']>[number];
  };
  approvalOffer?: {
    requestId: string;
    fingerprint: string;
    epoch: number;
    contextRevision: number;
    commandId: string;
    accepted: boolean;
    voiceEligible: boolean
  };
  /** Each child request has its own readback receipt; it is never a new voice task. */
  childApprovalOffers?: Record<string, VoiceChildApprovalOffer>;
  approvalDecision?: {
    requestId: string;
    runId: string;
    fingerprint: string;
    action: 'approve' | 'reject';
    messageId: string;
    contextRevision: number;
    epoch: number;
    state: 'sent' | 'confirmed' | 'uncertain';
    childTarget?: VoiceChildApprovalTarget;
    parentTask?: { taskId: string; taskRevision: number };
  };
  sessionId: string;
  epoch: number;
  providerDelegationId: string;
  createdAt?: number;
  offsetMs: number;
  contextRevision: number;
  status: 'awaiting_context' | 'claimed' | 'dispatched' | 'completed' | 'failed' | 'superseded';
  runId: string;
  /** False until durable Run admission; absent only on older records. */
  runAdmitted?: boolean;
  triggerMessageId?: string;
  acceptedInput?: string;
  /** Restrict renewed review to the caption that changed before Run admission. */
  changedCaptionMessageId?: string;
  /** Ordered source messages to reconsider together if a multi-caption proposal changes. */
  changedCaptionGroup?: string[];
  awaitingInputRevision?: number;
  awaitingUserEvidenceFingerprint?: string;
  resolvedInput?: { messageId: string; contextRevision: number };
  requestSourceResolution?: VoiceRequestSourceResolution;
  /** Bounded diagnostics, never raw model output, transcript text or tool arguments. */
  intakeReview?: {
    at: number;
    messageId: string;
    contextRevision: number;
    action: string;
    classifiedAction: string;
    reason: string;
    clarificationKind?: 'task_change' | 'approval_readback' | 'approval_selection';
    requestId?: string;
    preparationMs: number;
    modelMs: number;
    elapsedMs: number
  };
  requestResolutionAudit?: {
    at: number;
    model: string;
    sourceSha256: string;
    requestId: string;
    expectedRevision: number;
    interpretation: 'conversation';
    outcome: 'resolved_without_dispatch'
  };
  approvalReview?: {
    at: number;
    requestId: string;
    runId: string;
    action: 'approve' | 'reject';
    outcome: 'not_submitted' | 'already_submitted' | 'confirmed' | 'uncertain';
    reason: string;
    elapsedMs: number
  };
  resultDelivered: boolean;
  dispatchErrorCode?: string;
}
