export { GaiaFrameworkClient } from "./GaiaFrameworkClient";
export type { TranslationCapabilities, TranslationProviderCapability } from "@gaia-framework/core-sdk";
export type { TranscriptSegment, RecognizeSpeechOptions, TranscriptionCapabilities, TranscriptionContext, TranscriptionResult, TranscriptionEvent, TranscriptionModelCapability, TranscriptionProviderCapability, TranscriptionDelay, LiveTranscriptionConfiguration, LiveTranscriptionCommand, LiveTranscriptionEvent } from '@gaia-framework/core-sdk';
export { BrowserRealtimeClient } from "./clients/BrowserRealtimeClient";
export { BrowserVoiceAudioPlayer } from './clients/BrowserVoiceAudioPlayer';
export type { VoicePlaybackReport } from './clients/BrowserVoiceAudioPlayer';
export { BrowserTransport } from "./transport/BrowserTransport";
export {
    completePasskeyStepUpFlow,
    consumePostLoginRedirect,
    getCurrentRoute,
    getPasskeyLoginErrorMessage,
    getPostLoginRedirect,
    persistCurrentRouteAsPostLoginRedirect,
    persistPostLoginRedirect,
} from "./authFlow";
export { createPasskey, isPasskeySupported, verifyWithPasskey } from "./passkeys";
export {
    ApiClientError,
    AssistantsClient,
    AuthClient,
    ConversationsClient,
    createApiClientError,
    EmbeddingsClient,
    ImagesClient,
    MessagesClient,
    AdaptiveIdentityClient,
    MemoriesClient,
    ModelsClient,
    NotificationsClient,
    PromptsClient,
    RunsClient,
    ConnectedDevicesClient,
    RealtimeMediaClient,
    SpeechClient,
    ToolsClient,
    UsersClient,
    VoiceClient,
} from "@gaia-framework/core-sdk";

export type { AdaptiveIdentityMode, AdaptiveIdentitySettings, IdentityEntryDetail, IdentityJournalFilter, IdentityJournalKind, IdentityJournalPage, IdentityJournalRecord, IdentityRemovalImpact } from '@gaia-framework/core-sdk';
export * from "./clients";
export { BrowserVoiceRtcMedia } from './clients/BrowserVoiceRtcMedia';
export { RecoverableVoiceMediaError } from './clients/RecoverableVoiceMediaError';
export { BrowserVoiceMediaSession } from './clients/BrowserVoiceMediaSession';
export type { BrowserVoiceRtcEvents } from './clients/BrowserVoiceRtcMedia';
export * from "./authFlow";
export * from "./passkeys";
export * from "@gaia-framework/core-sdk";
export { normalizeGaiaAuthOptions } from "@gaia-framework/core-sdk";
export type { GaiaAuthOptions, GaiaFrameworkClientOptions } from "@gaia-framework/core-sdk";

export { AgentTeamsClient } from '@gaia-framework/core-sdk';
export type {
  AgentTeamsCapabilities, TeamAssignment, TeamAssignmentReceipt, TeamAttempt, TeamBoard, TeamDecision,
  TeamRequirements, TeamStrategy, TeamNoteKind, TeamArtifact, TeamEdit, TeamEvent, TeamEventsPage, TeamFinding, TeamInput, TeamNote, TeamPlan, TeamPreset, TeamPresetSpec,
  TeamRole, TeamRoleSpec, TeamSummary, TeamTask, TeamTaskSpec,
} from '@gaia-framework/core-sdk';
export { SubagentsClient } from '@gaia-framework/core-sdk';
export type { DelegationSettings, SubagentDto, SubagentReportDto, SubagentsRequestOptions, SubagentMutationOptions, ListSubagentsOptions, ListSubagentsResponse, ListSubagentRunsResponse } from '@gaia-framework/core-sdk';
