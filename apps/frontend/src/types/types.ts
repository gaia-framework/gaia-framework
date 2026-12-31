import type {
  MessageContentInput,
  MessageContentItem,
  MessageRealtimeMetadata,
  MessageWebSources,
} from '@gaia-framework/browser-sdk';
import type { Theme } from "../contexts/ThemeContext";

export type {
  IntermediateTextContentItem,
  MessageContentItem,
  MessageRealtimeMetadata,
  TextContentItem,
  ToolInvocationContentItem,
} from '@gaia-framework/browser-sdk';

export type PendingMessageMediaContentItem = Extract<MessageContentInput, { url: string }> & {
  url: string;
  mediaId?: never;
};

/** The composer already has the uploaded PNG before history supplies its signed delivery URL. */
export interface SentImageEditSelection {
  maskMediaId: string;
  maskUrl: string;
  maskUrlExpiresAt?: string;
}

/** Saved image identity is available before optional delivery-expiration metadata arrives. */
export type OptimisticSavedImageContentItem = {
  type: 'image';
  contentItemId?: string;
  mediaId: string;
  url: string;
  urlExpiresAt?: string;
  editSelection?: SentImageEditSelection;
};

export type ChatContentItem = MessageContentItem | PendingMessageMediaContentItem | OptimisticSavedImageContentItem;

export interface RealtimeApprovalSession {
  id: string;
  decide: (approvalRequestId: string, decision: 'approve' | 'reject') => void;
}

export interface ChatMessage {
  conversationSources?: Array<{ conversationId: string; messageId: string; title: string; timestamp?: string }>;
  webSources?: MessageWebSources;
  voice?: {
    sessionId: string;
    kind: 'spoken' | 'task_result';
    taskId?: string;
    contextRevision?: number
  };
  id?: string;
  /** Page-local identity retained when an optimistic Run message is persisted; never sent to the API. */
  renderKey?: string;
  sequence?: number;
  timestamp?: string | Date | null;
  conversationId?: string;
  runId?: string;
  role: any;
  content: ChatContentItem[];
  isStreaming?: boolean;
  isIncomplete?: boolean;
  reasoningText?: string;
  realtimeReceivedSequence?: number;
  realtimePreviousItemId?: string | null;
  realtime?: MessageRealtimeMetadata;
}

export interface RunFailureNotice {
  runId: string;
  code: string;
  message: string;
  retryable: boolean;
  createdAt: number;
  retryDraft?: string;
}

export type Base64File = {
  /** Keep MP4s out of the JSON body when the model advertises direct media upload. */
  sourceFile?: File;
  durationSeconds?: number;
  name?: string;
  type: string;
  data: string;
};

export interface Image {
  type: string;
  data: string;
  mediaId?: string;
  urlExpiresAt?: string;
  editSelection?: SentImageEditSelection;
}

export type SetLoading = (loading: boolean) => void;

export interface CompanionPreferences {
  enabled?: boolean;
  text: 'off' | 'activity' | 'expressive';
  background: 'off' | 'important' | 'all';
  style: 'calm' | 'balanced' | 'lively';
  still: boolean;
  auto: boolean;
  personalize: boolean;
}

export interface Settings {
  theme: Theme;
  currentVoice: string;
  currentVoicePlatform: string;
  ttsModelsByProvider?: Record<string, string>;
  enabledTools?: { [toolName: string]: boolean };
  codeChat?: { scope: string; policy: 'confirm' | 'automatic' };
  codeSuggestionsFor?: string;
  streamingEnabled?: boolean;
  showIntermediateMessages?: boolean;
  showReasoningText?: boolean;
  showToolInvocations?: boolean;
  showRunStatusAndDuration?: boolean;
  realtimeUseCustomInstructions?: boolean;
  realtimeUseSelectedTools?: boolean;
  realtimeProvider?: string;
  realtimeVoice?: string;
  openaiLivePreference?: { modelId: string; voiceId: string };
  realtimeCallDisplayMode: 'modal' | 'inline';
  companionByUser?: Record<string, CompanionPreferences>;
  // Preferences saved before the dedicated companion panel.
  voiceCompanionStyle?: CompanionPreferences['style'];
  voiceCompanionAutoFor?: string;
  voiceCompanionPersonalizeFor?: string;
  voiceCompanionStill?: boolean;
}

export interface Tool {
  name: string;
  description: string;
  provider: string;
}
