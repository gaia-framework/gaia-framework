export { GaiaFrameworkClient } from "./GaiaFrameworkClient";
export { NodeTransport } from "./transport/NodeTransport";
export {
	ApiClientError,
	AssistantsClient,
	AuthClient,
	ConversationsClient,
	createApiClientError,
	EmbeddingsClient,
	ExternalIdentitiesClient,
	ImagesClient,
	MessagesClient,
	MemoriesClient,
	ModelsClient,
	PromptsClient,
	RunsClient,
	SpeechClient,
	ToolsClient,
	UsersClient,
	VoiceClient,
} from "@gaia-framework/core-sdk";

export * from "@gaia-framework/core-sdk";
export { normalizeGaiaAuthOptions } from "@gaia-framework/core-sdk";
export type { GaiaAuthOptions, GaiaFrameworkClientOptions } from "@gaia-framework/core-sdk";
export type { TranscriptSegment, RecognizeSpeechOptions, TranscriptionCapabilities, TranscriptionContext, TranscriptionResult, TranscriptionEvent, TranscriptionModelCapability, TranscriptionProviderCapability, TranscriptionDelay, LiveTranscriptionConfiguration, LiveTranscriptionCommand, LiveTranscriptionEvent } from '@gaia-framework/core-sdk';

export { AgentTeamsClient } from '@gaia-framework/core-sdk';
export type {
  AgentTeamsCapabilities, TeamAssignment, TeamAssignmentReceipt, TeamAttempt, TeamBoard, TeamDecision,
  TeamRequirements, TeamStrategy, TeamNoteKind, TeamArtifact, TeamEdit, TeamEvent, TeamEventsPage, TeamFinding, TeamInput, TeamNote, TeamPlan, TeamPreset, TeamPresetSpec,
  TeamRole, TeamRoleSpec, TeamSummary, TeamTask, TeamTaskSpec,
} from '@gaia-framework/core-sdk';
export { SubagentsClient } from '@gaia-framework/core-sdk';
export type { DelegationSettings, SubagentDto, SubagentReportDto, SubagentsRequestOptions, SubagentMutationOptions, ListSubagentsOptions, ListSubagentsResponse, ListSubagentRunsResponse } from '@gaia-framework/core-sdk';
