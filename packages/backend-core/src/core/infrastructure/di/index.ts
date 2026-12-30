import { MusicProviderRegistry } from '../../domain/services/media/MusicProviderRegistry.js';
import { MusicAppService } from '../../application/services/media/MusicAppService.js';
import { GoogleMusicGenerationProvider } from '../ai/music/google/GoogleMusicGenerationProvider.js';
import { MusicGenerationTool } from '../ai/tools/implementations/music/MusicGenerationTool.js';
import { MemoryActionService } from '../../application/services/memory/MemoryActionService.js';
import { ConversationContextGuard } from '../../application/services/projects/ConversationContextGuard.js';
import { KnexConversationContextLeaseRepository } from '../persistence/repositories/projects/KnexConversationContextLeaseRepository.js';
import { ContextScopeResolverImpl } from '../../application/services/projects/ContextScopeResolverImpl.js';
import { KnexProjectRepository } from '../persistence/repositories/projects/KnexProjectRepository.js';
import { ProjectAppService } from '../../application/services/projects/ProjectAppService.js';
import { ProjectsController } from '../api/v1/controllers/projects/ProjectsController.js';
import { ProjectsRouter } from '../api/v1/routers/projects/ProjectsRouter.js';
import { OutlookTool, OneDriveTool, MicrosoftCalendarTool } from '../ai/tools/implementations/microsoft/MicrosoftWorkspaceTools.js';
import { GoogleCalendarTool } from '../ai/tools/implementations/google/GoogleCalendarTools.js';
import { GmailTool, GoogleDriveTool } from '../ai/tools/implementations/google/GoogleWorkspaceTools.js';

import { AgentTeamAppService } from '../../application/services/subagents/AgentTeamAppService.js';
import { KnexAgentTeamRepository } from '../persistence/repositories/subagents/KnexAgentTeamRepository.js';
import { AgentTeamTool } from '../ai/tools/implementations/subagents/AgentTeamTool.js';
import { SubagentAppService } from '../../application/services/subagents/SubagentAppService.js';
import { SubagentProgressService } from '../../application/services/subagents/SubagentProgressService.js';
import { KnexSubagentProgressRepository } from '../persistence/repositories/subagents/KnexSubagentProgressRepository.js';
import { SubagentReportTool } from '../ai/tools/implementations/subagents/SubagentReportTool.js';
import { SubagentPolicyResolver } from '../../application/policies/subagents/SubagentPolicyResolver.js';
import { getBundledSubagentPromptTemplates } from '../prompts/GaiaPromptTemplateLoader.js';
import { SubagentDispatchService } from '../../application/services/subagents/SubagentDispatchService.js';
import { SubagentRunCoordinatorImpl } from '../../application/services/subagents/SubagentRunCoordinatorImpl.js';
import { SubagentActivityReader } from '../../application/services/subagents/SubagentActivityReader.js';
import type { SubagentRunAdmission } from '../../application/ports/subagents/SubagentRunAdmission.js';
import type { SubagentRepository } from '../../domain/ports/repositories/subagents/SubagentRepository.js';
import { KnexSubagentRepository } from '../persistence/repositories/subagents/KnexSubagentRepository.js';
import { AgentTeamsController } from '../api/v1/controllers/subagents/AgentTeamsController.js';
import { AgentTeamsRouter } from '../api/v1/routers/subagents/AgentTeamsRouter.js';
import { SubagentsController } from '../api/v1/controllers/subagents/SubagentsController.js';
import { SubagentsRouter } from '../api/v1/routers/subagents/SubagentsRouter.js';
import { SubagentTool } from '../ai/tools/implementations/subagents/SubagentTool.js';
import { KnexRunContinuationRepository } from '../persistence/repositories/runs/KnexRunContinuationRepository.js';
import { KnexRunMediaArchiveRepository } from '../persistence/repositories/runs/KnexRunMediaArchiveRepository.js';
import { PdfMediaPageService } from '../services/media/PdfMediaPageService.js';
import { KnexRunExecutionPolicyRepository } from '../persistence/repositories/runs/KnexRunExecutionPolicyRepository.js';
import { RunExecutionSessionFactoryImpl } from '../../application/services/runs/RunExecutionSessionFactoryImpl.js';
import { RunSteeringSource } from '../../domain/services/runs/RunSteering.js';
import { steeringUserMessage } from '../ai/llm/context/codecs/RunSteeringCodec.js';
import { VoiceReviewDecisionService } from '../../application/services/voice/review/VoiceReviewDecisionService.js';
import { VoiceTaskResultDelivery } from '../../application/services/voice/tasks/VoiceTaskResultDelivery.js';
import { VoiceReviewPreparation } from '../../application/services/voice/review/VoiceReviewPreparation.js';
import { Container } from 'inversify';
import { VoiceToolSelection } from '../../application/services/voice/review/VoiceToolSelection.js';
import { RegisteredToolSelectionCatalog } from '../services/tools/RegisteredToolSelectionCatalog.js';
import { GoogleLiveProvider } from '../ai/llm/providers/google/live/GoogleLiveProvider.js';
import { MetaLiveProvider } from '../ai/llm/providers/meta/live/MetaLiveProvider.js';
import { GOOGLE_LIVE_MODELS } from '../ai/llm/providers/google/live/GoogleLiveConfig.js';
import { FamiliarLiveProvider } from '../ai/llm/providers/familiar/live/FamiliarLiveProvider.js';
import { AzureLiveProvider } from '../ai/llm/providers/azure/live/AzureLiveProvider.js';
import { OpenAILiveMediaProvider } from '../ai/llm/providers/openai/live/OpenAILiveMediaProvider.js';
import { OPENAI_LIVE_MODELS } from '../ai/llm/providers/openai/live/OpenAILiveConfig.js';
import { VoiceMediaWorkerDirectory } from '../services/voice/media/VoiceMediaWorkerDirectory.js';
import { KnexVoiceClipRepository } from '../persistence/repositories/voice/KnexVoiceClipRepository.js';
import { OpenAILiveTextPolicy } from '../ai/llm/providers/openai/live/OpenAILiveTextPolicy.js';
import { CompanionModelAdapter } from '../ai/companion/CompanionModelAdapter.js';
import { VoiceModelCatalogService } from '../../application/services/voice/session/VoiceModelCatalogService.js';
import { VoiceContextService } from '../../application/services/voice/session/VoiceContextService.js';
import { VoiceInputService } from '../../application/services/voice/intake/VoiceInputService.js';
import { VoiceTranscriptService } from '../../application/services/voice/intake/VoiceTranscriptService.js';
import { VoiceTaskIntentResolver } from '../../application/services/voice/review/VoiceTaskIntentResolver.js';
import { VoiceDelegationCoordinator } from '../../application/services/voice/tasks/VoiceDelegationCoordinator.js';
import { VoiceTaskDispatchService } from '../../application/services/voice/tasks/VoiceTaskDispatchService.js';
import { KnexVoiceTaskDispatchRepository } from '../persistence/repositories/voice/KnexVoiceTaskDispatchRepository.js';
import { VoiceSessionAppService } from '../../application/services/voice/session/VoiceSessionAppService.js';
import { VoiceCompanionService } from '../../application/services/voice/companion/VoiceCompanionService.js';
import { CompanionDirector } from '../../application/services/voice/companion/CompanionDirector.js';
import { CompanionDecisions } from '../../application/services/voice/companion/CompanionDecisions.js';
import { RunCompanionService } from '../../application/services/runs/RunCompanionService.js';
import { CompanionPersonality } from '../../application/services/voice/companion/CompanionPersonality.js';
import { VoiceRecordingExportService } from '../../application/services/voice/recordings/VoiceRecordingExportService.js';
import { GaiaVoiceRecordingService } from '../services/voice/recordings/GaiaVoiceRecordingService.js';
import { KnexVoiceSessionRepository } from '../persistence/repositories/voice/KnexVoiceSessionRepository.js';
import { VoiceSessionRouter } from '../api/v1/routers/media/live/VoiceSessionRouter.js';
import CoreTypes from './types.js';
import { registerBuiltInLLMProviders } from './builtInLLMProviders.js';
import { SharedTypes } from '../../../shared/di/types.js';
import { InMemoryConnectedDeviceRuntimeCatalogService } from '../../../shared/application/services/devices/ConnectedDeviceRuntimeCatalogService.js';
import { ConfigService } from '@gaia-framework/config';
import OpenAI from 'openai';
import { OpenAIClient } from '../ai/llm/providers/openai/OpenAIClient.js';
import { AssistantAppService } from '../../application/services/assistants/AssistantAppService.js';
import { ConversationAppService } from '../../application/services/conversations/ConversationAppService.js';
import { EmbeddingAppService } from '../../application/services/memory/EmbeddingAppService.js';
import { ImageAppService } from '../../application/services/media/ImageAppService.js';
import type { InstructionResolver } from '../../application/services/instructions/InstructionResolver.js';
import { MediaAppService } from '../../application/services/media/MediaAppService.js';
import { KnexCognitiveMemoryStore } from '../persistence/repositories/memory/KnexCognitiveMemoryStore.js';
import { MemoryAppService } from '../../application/services/memory/MemoryAppService.js';
import { MessageAppService } from '../../application/services/messages/MessageAppService.js';
import { ModelAppService } from '../../application/services/models/ModelAppService.js';
import { SpeechAppService } from '../../application/services/media/SpeechAppService.js';
import { TranscriptionAppService } from '../../application/services/media/TranscriptionAppService.js';
import { LiveTranscriptionAppService } from '../../application/services/media/LiveTranscriptionAppService.js';
import { LiveTranscriptionProvider } from '../../domain/ports/speech/LiveTranscriptionProvider.js';
import { OpenAILiveTranscriptionProvider } from '../ai/speech/stt/OpenAILiveTranscriptionProvider.js';
import { GoogleLiveTranscriptionProvider, VertexLiveTranscriptionProvider } from '../ai/speech/stt/GoogleLiveTranscriptionProvider.js';
import { GoogleSpeechToTextProvider, VertexSpeechToTextProvider } from '../ai/speech/stt/GoogleSpeechToTextProvider.js';
import { MetaImageGenerationProvider } from '../ai/images/meta/MetaImageGenerationProvider.js';
import { RequestyImageGenerationProvider } from '../ai/images/requesty/RequestyImageGenerationProvider.js';
import { OpenAIImageEditingProvider, MetaImageEditingProvider, RequestyImageEditingProvider } from '../ai/images/editing/OpenAICompatibleImageEditingProvider.js';
import { ImageEditingProviderFactoryImpl } from '../ai/images/editing/ImageEditingProviderFactoryImpl.js';
import { ImageEditingAppServiceImpl } from '../../application/services/media/ImageEditingAppServiceImpl.js';
import { ImageEditInputServiceImpl } from '../services/media/ImageEditInputServiceImpl.js';
import { KnexImageEditOperationRepository } from '../persistence/repositories/media/KnexImageEditOperationRepository.js';
import { ImageEditingController } from '../api/v1/controllers/media/ImageEditingController.js';
import { ImageEditingTool } from '../ai/tools/implementations/images/ImageEditingTool.js';
import { TogetherSpeechToTextProvider } from '../ai/speech/stt/TogetherSpeechToTextProvider.js';
import { EmperoTextToSpeechProvider } from '../ai/speech/tts/EmperoTextToSpeechProvider.js';
import { TogetherTextToSpeechProvider } from '../ai/speech/tts/TogetherTextToSpeechProvider.js';
import { CohereSpeechToTextProvider } from '../ai/speech/stt/CohereSpeechToTextProvider.js';
import { MiniMaxSpeechToTextProvider } from '../ai/speech/stt/MiniMaxSpeechToTextProvider.js';
import { MiniMaxTextToSpeechProvider } from '../ai/speech/tts/MiniMaxTextToSpeechProvider.js';
import { MiniMaxCloningProvider } from '../ai/speech/cloning/MiniMaxCloningProvider.js';
import { MetaSpeechToTextProvider } from '../ai/speech/stt/MetaSpeechToTextProvider.js';
import { MetaLiveTranscriptionProvider } from '../ai/speech/stt/MetaLiveTranscriptionProvider.js';
import { VoiceAppService } from '../../application/services/media/VoiceAppService.js';
import { ClaudeChatMessageTransformer } from '../transformers/anthropic/ClaudeChatMessageTransformer.js';
import { DefaultChatMessageTransformer } from '../transformers/default/DefaultChatMessageTransformer.js';
import { GeminiChatMessageTransformer } from '../transformers/google/GeminiChatMessageTransformer.js';
import { AssistantServiceImpl } from '../../domain/services/assistants/AssistantServiceImpl.js';
import { EmbeddingServiceImpl } from '../../domain/services/memory/EmbeddingServiceImpl.js';
import { FileServiceImpl } from '../services/storage/FileServiceImpl.js';
import { ObjectStorageServiceAdapter } from '../services/storage/ObjectStorageServiceAdapter.js';
import { ImageServiceImpl } from '../../domain/services/media/ImageServiceImpl.js';
import { InstructionServiceImpl } from '../../domain/services/instructions/InstructionServiceImpl.js';
import { BlobStorageService } from '../../domain/ports/services/storage/BlobStorageService.js';
import { MemoryServiceImpl } from '../../domain/services/memory/MemoryServiceImpl.js';
import ModelServiceImpl from '../../domain/services/models/ModelServiceImpl.js';
import { SpeechServiceImpl } from '../../domain/services/media/SpeechServiceImpl.js';
import { EmailServiceImpl } from '../services/email/EmailServiceImpl.js';
import { ImageUtilityServiceImpl } from '../services/media/ImageUtilityServiceImpl.js';
import VoiceServiceImpl from '../../domain/services/media/VoiceServiceImpl.js';
import { AssistantsController } from '../api/v1/controllers/assistants/AssistantsController.js';
import { EmbeddingsController } from '../api/v1/controllers/memory/EmbeddingsController.js';
import { MediaController } from '../api/v1/controllers/media/MediaController.js';
import { MemoriesController } from '../api/v1/controllers/memory/MemoriesController.js';
import { RealtimeController } from '../api/v1/controllers/media/RealtimeController.js';
import { SessionsController } from '../api/v1/controllers/conversations/SessionsController.js';
import { SpeechController } from '../api/v1/controllers/media/SpeechController.js';
import { ToolsController } from '../api/v1/controllers/tools/ToolsController.js';
import { VoiceController } from '../api/v1/controllers/media/VoiceController.js';
import { MediaRouter } from '../api/v1/routers/media/library/MediaRouter.js';
import { RealtimeRouter } from '../api/v1/routers/media/live/RealtimeRouter.js';
import { ToolsRouter } from '../api/v1/routers/tools/ToolsRouter.js';

import { AssistantDao } from '../persistence/dao/AssistantDao.js';
import { ConversationDao } from '../persistence/dao/ConversationDao.js';
import { ConversationParticipantStateDao } from '../persistence/dao/ConversationParticipantStateDao.js';
import { EmbeddingsDao } from '../persistence/dao/EmbeddingsDao.js';
import type { InstructionDao } from '../persistence/dao/InstructionDao.js';
import { MediaDao } from '../persistence/dao/MediaDao.js';
import { MemoryDao } from '../persistence/dao/MemoryDao.js';
import { MessageDao } from '../persistence/dao/MessageDao.js';
import { PromptsDao } from '../persistence/dao/PromptsDao.js';
import { RunDao } from '../persistence/dao/RunDao.js';
import { RunEventDao } from '../persistence/dao/RunEventDao.js';
import { RunExecutionSnapshotDao } from '../persistence/dao/RunExecutionSnapshotDao.js';
import { RunApprovalDao } from '../persistence/dao/RunApprovalDao.js';
import { ToolInvocationDao } from '../persistence/dao/ToolInvocationDao.js';
import { RunRecoveryProjectionDao } from '../persistence/dao/RunRecoveryProjectionDao.js';
import { RunProcessingLeaseDao } from '../persistence/dao/RunProcessingLeaseDao.js';
import { SecurityEventDao } from '../persistence/dao/SecurityEventDao.js';
import { TaskDefinitionDao } from '../persistence/dao/TaskDefinitionDao.js';
import { TaskDeliveryAttemptDao } from '../persistence/dao/TaskDeliveryAttemptDao.js';
import { TaskExecutionDao } from '../persistence/dao/TaskExecutionDao.js';
import { TaskProcessingLeaseDao } from '../persistence/dao/TaskProcessingLeaseDao.js';
import { VoiceDao } from '../persistence/dao/VoiceDao.js';

import { KnexAssistantDao } from '../persistence/dao/knex/KnexAssistantDao.js';
import { KnexConversationDao } from '../persistence/dao/knex/KnexConversationDao.js';
import { KnexConversationParticipantStateDao } from '../persistence/dao/knex/KnexConversationParticipantStateDao.js';
import { KnexEmbeddingsDao } from '../persistence/dao/knex/KnexEmbeddingsDao.js';
import { KnexInstructionDao } from '../persistence/dao/knex/KnexInstructionDao.js';
import { KnexMediaDao } from '../persistence/dao/knex/KnexMediaDao.js';
import { KnexMemoryDao } from '../persistence/dao/knex/KnexMemoryDao.js';
import { KnexMessageDao } from '../persistence/dao/knex/KnexMessageDao.js';
import { KnexPromptsDao } from '../persistence/dao/knex/KnexPromptsDao.js';
import { KnexRunDao } from '../persistence/dao/knex/KnexRunDao.js';
import { KnexRunEventDao } from '../persistence/dao/knex/KnexRunEventDao.js';
import { KnexRunExecutionSnapshotDao } from '../persistence/dao/knex/KnexRunExecutionSnapshotDao.js';
import { KnexRunApprovalDao } from '../persistence/dao/knex/KnexRunApprovalDao.js';
import { KnexToolInvocationDao } from '../persistence/dao/knex/KnexToolInvocationDao.js';
import { KnexRunRecoveryProjectionDao } from '../persistence/dao/knex/KnexRunRecoveryProjectionDao.js';
import { KnexRunProcessingLeaseDao } from '../persistence/dao/knex/KnexRunProcessingLeaseDao.js';
import { KnexSecurityEventDao } from '../persistence/dao/knex/KnexSecurityEventDao.js';
import { KnexTaskDefinitionDao } from '../persistence/dao/knex/KnexTaskDefinitionDao.js';
import { KnexTaskDeliveryAttemptDao } from '../persistence/dao/knex/KnexTaskDeliveryAttemptDao.js';
import { KnexTaskExecutionDao } from '../persistence/dao/knex/KnexTaskExecutionDao.js';
import { KnexTaskProcessingLeaseDao } from '../persistence/dao/knex/KnexTaskProcessingLeaseDao.js';
import { KnexVoiceDao } from '../persistence/dao/knex/KnexVoiceDao.js';
import { AssistantRepositoryImpl } from '../persistence/repositories/assistants/AssistantRepositoryImpl.js';
import { ConversationRepositoryImpl } from '../persistence/repositories/conversations/ConversationRepositoryImpl.js';
import { ConversationParticipantStateRepositoryImpl } from '../persistence/repositories/conversations/ConversationParticipantStateRepositoryImpl.js';
import { EmbeddingRepositoryImpl } from '../persistence/repositories/memory/EmbeddingRepositoryImpl.js';
import { MediaRepositoryImpl } from '../persistence/repositories/media/MediaRepositoryImpl.js';
import { MemoryRepositoryImpl } from '../persistence/repositories/memory/MemoryRepositoryImpl.js';
import { KnexMemorySearchRepository } from '../persistence/repositories/memory/KnexMemorySearchRepository.js';
import { KnexMemoryEmbeddingProjectionRepository } from '../persistence/repositories/memory/KnexMemoryEmbeddingProjectionRepository.js';
import { MessageRepositoryImpl } from '../persistence/repositories/messages/MessageRepositoryImpl.js';
import { KnexInteractiveStateRepository } from '../persistence/repositories/messages/KnexInteractiveStateRepository.js';
import type { InteractiveStateRepository } from '../../domain/ports/repositories/conversations/InteractiveStateRepository.js';
import { InteractiveStateAppService } from '../../application/services/messages/InteractiveStateAppService.js';
import { InteractiveStateController } from '../api/v1/controllers/messages/InteractiveStateController.js';
import { AzureBlobStorageService } from '../services/storage/azure/AzureBlobStorageService.js';
import { AzureContainerInstanceService } from '../services/compute/azure/AzureContainerInstanceService.js';
import { FileShareService, AzureFileShareService } from '../services/storage/azure/AzureFileShareService.js';
import { WinstonLoggerService } from '../services/logging/WinstonLoggerService.js';
import { SecurityEventService } from '../../domain/ports/services/security/SecurityEventService.js';
import { SecurityEventRepository } from '../../domain/ports/repositories/security/SecurityEventRepository.js';
import { AssuranceEvaluationService } from '../../domain/ports/services/assurance/AssuranceEvaluationService.js';
import { AssurancePolicyService } from '../../domain/ports/services/assurance/AssurancePolicyService.js';
import { SecurityEventRepositoryImpl } from '../persistence/repositories/security/SecurityEventRepositoryImpl.js';
import { AssuranceEvaluationServiceImpl } from '../services/security/AssuranceEvaluationServiceImpl.js';
import { AssurancePolicyServiceImpl } from '../services/security/AssurancePolicyServiceImpl.js';
import { SecurityEventServiceImpl } from '../services/security/SecurityEventServiceImpl.js';
import { TurnstileMetricsService } from '../../domain/ports/services/security/TurnstileMetricsService.js';
import { TurnstileMetricsServiceImpl } from '../services/security/TurnstileMetricsServiceImpl.js';
import { TurnstileProtectionService } from '../../domain/ports/services/security/TurnstileProtectionService.js';
import { TurnstileProtectionServiceImpl } from '../services/security/TurnstileProtectionServiceImpl.js';
import { TurnstileVerificationService } from '../../domain/ports/services/security/TurnstileVerificationService.js';
import { TurnstileVerificationServiceImpl } from '../services/security/TurnstileVerificationServiceImpl.js';
import { ElevenLabsCloningProvider } from '../ai/speech/cloning/ElevenLabsCloningProvider.js';
import GroqSpeechToTextProvider from '../ai/speech/stt/GroqSpeechToTextProvider.js';
import OpenAISpeechToTextProvider from '../ai/speech/stt/OpenAISpeechToTextProvider.js';
import SpeechTranscriptionService from '../services/speech/SpeechTranscriptionService.js';
import { AmazonTextToSpeechProvider } from '../ai/speech/tts/AmazonTextToSpeechProvider.js';
import { AzureTextToSpeechProvider } from '../ai/speech/tts/AzureTextToSpeechProvider.js';
import { DeepgramTextToSpeechProvider } from '../ai/speech/tts/DeepgramTextToSpeechProvider.js';
import { ElevenLabsTextToSpeechProvider } from '../ai/speech/tts/ElevenLabsTextToSpeechProvider.js';
import { OpenAITextToSpeechProvider } from '../ai/speech/tts/OpenAITextToSpeechProvider.js';
import { SpeechAudioInspectorImpl } from '../ai/speech/tts/SpeechAudioInspectorImpl.js';
import { GoogleTextToSpeechProvider, VertexTextToSpeechProvider } from '../ai/speech/tts/google/GoogleTextToSpeechProvider.js';
import { DefaultToolExecutor } from '../ai/tools/executors/DefaultToolExecutor.js';
import { FunctionToolExecutor } from '../ai/tools/executors/FunctionToolExecutor.js';
import { ToolExecutor } from '../ai/tools/base/ToolExecutor.js';
import { LocalAgentTool } from '../ai/tools/implementations/localagent/LocalAgentTool.js';
import { LocalAgentToolService } from '../ai/tools/implementations/localagent/LocalAgentToolService.js';
import { ConnectedDeviceTool } from '../ai/tools/implementations/connecteddevice/ConnectedDeviceTool.js';
import { ConnectedDeviceToolService } from '../ai/tools/implementations/connecteddevice/ConnectedDeviceToolService.js';
import { ScheduledTaskTool } from '../ai/tools/implementations/scheduledtasks/ScheduledTaskTool.js';
import { FirecrawlService } from '../ai/tools/implementations/firecrawl/FirecrawlService.js';
import { FirecrawlTool } from '../ai/tools/implementations/firecrawl/FirecrawlTool.js';
import { ApprovalDemoTool } from '../ai/tools/implementations/approval-demo/ApprovalDemoTool.js';
import { ApprovalDemoToolService } from '../ai/tools/implementations/approval-demo/ApprovalDemoToolService.js';
import { GithubService } from '../ai/tools/implementations/github/GithubService.js';
import { GithubTool } from '../ai/tools/implementations/github/GithubTool.js';
import { ImageGenerationTool } from '../ai/tools/implementations/images/ImageGenerationTool.js';
import { ImageGenerationToolService } from '../ai/tools/implementations/images/ImageGenerationToolService.js';
import { KnowledgeBaseTool } from '../ai/tools/implementations/knowledgebase/KnowledgeBaseTool.js';
import { KnowledgeBaseToolService } from '../ai/tools/implementations/knowledgebase/KnowledgeBaseToolService.js';
import { MemoryTool } from '../ai/tools/implementations/memories/MemoryTool.js';
import { MemoryToolService } from '../ai/tools/implementations/memories/MemoryToolService.js';
import { ConversationRecallTool } from '../ai/tools/implementations/conversation-recall/ConversationRecallTool.js';
import { ConversationRecallToolService } from '../ai/tools/implementations/conversation-recall/ConversationRecallToolService.js';
import { PuppeteerTool } from '../ai/tools/implementations/puppeteer/PuppeteerTool.js';
import { PuppeteerToolService } from '../ai/tools/implementations/puppeteer/PuppeteerToolService.js';
import { ACIRuntimeExecutor } from '../ai/tools/implementations/runtime/executors/ACIRuntimeExecutor.js';
import { DockerRuntimeExecutor } from '../ai/tools/implementations/runtime/executors/DockerRuntimeExecutor.js';
import { RuntimeExecutorService } from '../ai/tools/implementations/runtime/RuntimeExecutorService.js';
import { RuntimeOutputPublisherImpl } from '../ai/tools/implementations/runtime/RuntimeOutputPublisherImpl.js';
import type { RuntimeOutputPublisher } from '../../domain/ports/services/runtime/RuntimeOutputPublisher.js';
import { RuntimeExecutorTool } from '../ai/tools/implementations/runtime/RuntimeExecutorTool.js';
import { BingSearchService } from '../ai/tools/implementations/search/BingSearchService.js';
import { TavilySearchService } from '../ai/tools/implementations/search/TavilySearchService.js';
import { PerplexitySearchTool } from '../ai/tools/implementations/search/PerplexitySearchTool.js';
import { TavilySearchTool } from '../ai/tools/implementations/search/TavilySearchTool.js';
import { WebTool } from '../ai/tools/implementations/web/WebTool.js';
import { TavilyWebProvider } from '../ai/tools/implementations/web/TavilyWebProvider.js';
import { FirecrawlWebProvider } from '../ai/tools/implementations/web/FirecrawlWebProvider.js';
import { WebRetrievalService } from '../../application/services/web/WebRetrievalService.js';
import type { WebRetrievalRepository } from '../../domain/ports/repositories/web/WebRetrievalRepository.js';
import { KnexWebRetrievalRepository } from '../persistence/repositories/web/KnexWebRetrievalRepository.js';
import { WebRetrievalRetentionMaintenanceTask } from '../maintenance/WebRetrievalRetentionMaintenanceTask.js';
import { NewsTool } from '../ai/tools/implementations/search/NewsTool.js';
import WeatherService from '../ai/tools/implementations/weather/WeatherService.js';
import { WeatherTool } from '../ai/tools/implementations/weather/WeatherTool.js';
import { YoutubeTool } from '../ai/tools/implementations/youtube/YoutubeTool.js';
import { ToolProcessor } from '../ai/tools/processing/ToolProcessor.js';
import { ToolRegistry } from '../ai/tools/registry/ToolRegistry.js';
import { TiktokenToolInputTokenCounter } from '../services/chat/TiktokenToolInputTokenCounter.js';
import { AudioRouter } from '../api/v1/routers/media/audio/AudioRouter.js';
import { UserMcpServers } from "../mcp/services/UserMcpServers.js";
import { PersonalMcpConnections } from '../mcp/services/PersonalMcpConnections.js';
import { McpClient } from '../mcp/client/McpClient.js';
import { McpTool } from '../ai/tools/implementations/mcp/McpTool.js';
import AssistantRepository from '../../domain/ports/repositories/assistants/AssistantRepository.js';
import { EmbeddingProviderRegistry } from '../../domain/ports/ai/embedding/EmbeddingProviderRegistry.js';
import type { ToolInputTokenCounter } from '../../domain/ports/ai/llm/ToolInputTokenCounter.js';
import { EmailService } from '../../domain/ports/services/EmailService.js';
import { MessageServiceImpl } from '../../domain/services/messages/MessageServiceImpl.js';
import { ConversationActivityService } from '../../domain/services/conversations/ConversationActivityService.js';
import { ConversationActivityServiceImpl } from '../../domain/services/conversations/ConversationActivityServiceImpl.js';
import { ConversationReadStateService } from '../../domain/services/conversations/ConversationReadStateService.js';
import { ConversationReadStateServiceImpl } from '../../domain/services/conversations/ConversationReadStateServiceImpl.js';
import { UserConversationEventPublisher } from '../../domain/services/conversations/UserConversationEventPublisher.js';
import { UserConversationEventPublisherImpl } from '../../domain/services/conversations/UserConversationEventPublisherImpl.js';
import { UserEventBus } from '../../domain/services/user-events/UserEventBus.js';
import { UserEventDispatcher } from '../../domain/services/user-events/UserEventDispatcher.js';
import { UserEventSequenceGenerator } from '../../domain/services/user-events/UserEventSequenceGenerator.js';
import { UserEventStore } from '../../domain/ports/repositories/users/UserEventStore.js';
import { ToolInvocationCoordinator } from '../ai/tools/coordinator/ToolInvocationCoordinator.js';
import { GroqChatMessageMapper } from '../mappers/chat/groq/GroqChatMessageMapper.js';
import { ChatCompletionMessageMapper } from '../mappers/chat/default/ChatCompletionMessageMapper.js';
import { ChatCompletionService } from '../services/chat/ChatCompletionService.js';
import { AnthropicService } from '../ai/llm/providers/anthropic/AnthropicService.js';
import { AzureRealtimeProvider } from '../ai/llm/providers/azure/realtime/AzureRealtimeProvider.js';
import { CerebrasService } from '../ai/llm/providers/cerebras/CerebrasService.js';
import { XAIService } from '../ai/llm/providers/xai/XAIService.js';
import { EmbeddingProviderRegistryImpl } from '../ai/embedding/EmbeddingProviderRegistryImpl.js';
import { CohereEmbeddingService } from '../ai/embedding/providers/cohere/CohereEmbeddingService.js';
import { OpenAIEmbeddingService } from '../ai/embedding/providers/openai/OpenAIEmbeddingService.js';
import { ConversationRepository } from '../../domain/ports/repositories/conversations/ConversationRepository.js';
import { ConversationParticipantStateRepository } from '../../domain/ports/repositories/conversations/ConversationParticipantStateRepository.js';
import { EmbeddingRepository } from '../../domain/ports/repositories/knowledge/EmbeddingRepository.js';
import type { EmbeddingProjectionGenerationRepository } from '../../domain/ports/repositories/knowledge/EmbeddingProjectionGenerationRepository.js';
import { KnexEmbeddingProjectionGenerationRepository } from '../persistence/repositories/memory/KnexEmbeddingProjectionGenerationRepository.js';
import { EmbeddingGenerationRetentionMaintenanceTask } from '../maintenance/EmbeddingGenerationRetentionMaintenanceTask.js';
import type { InstructionRepository } from '../../domain/ports/repositories/instructions/InstructionRepository.js';
import { MediaRepository } from '../../domain/ports/repositories/media/MediaRepository.js';
import { MemoryRepository } from '../../domain/ports/repositories/knowledge/MemoryRepository.js';
import { MessageRepository } from '../../domain/ports/repositories/conversations/MessageRepository.js';
import { AudioProcessingService } from '../../domain/ports/services/media/AudioProcessingService.js';
import { YoutubeMediaService } from '../../domain/ports/services/media/YoutubeMediaService.js';
import { ContentMediaService } from '../../domain/ports/services/media/ContentMediaService.js';
import { ImageGenerationProvider } from '../../domain/ports/ai/images/ImageGenerationProvider.js';
import { EmbeddingModelProvider, TranscriptionService } from '../../domain/ports/services/index.js';
import { LoggerService } from '../../domain/ports/services/LoggerService.js';
import { RealtimeProvider } from '../../domain/ports/speech/RealtimeProvider.js';
import { RealtimeTranslationProvider } from '../../domain/ports/speech/RealtimeTranslationProvider.js';
import { SpeechCloningProvider } from '../../domain/ports/speech/SpeechCloningProvider.js';
import { SpeechToTextProvider } from '../../domain/ports/speech/SpeechToTextProvider.js';
import { TextToSpeechProvider } from '../../domain/ports/speech/TextToSpeechProvider.js';
import { AssistantService } from '../../domain/services/assistants/AssistantService.js';
import { LLMExecutionService } from '../../domain/services/chat/LLMExecutionService.js';
import { ConversationContextService } from '../../domain/services/chat/ConversationContextService.js';
import { ConversationService } from '../../domain/services/conversations/ConversationService.js';
import { FileService } from '../../domain/ports/services/storage/FileService.js';
import type { ObjectStorageService } from '../../domain/ports/services/storage/ObjectStorageService.js';
import { ImageService } from '../../domain/services/media/ImageService.js';
import { ImageUtilityService } from '../services/media/ImageUtilityService.js';
import { DefaultContentMediaService } from '../../application/services/media/DefaultContentMediaService.js';
import type { MediaUploadService } from '../../application/services/media/MediaUploadService.js';
import { MediaUploadServiceImpl } from '../../application/services/media/MediaUploadServiceImpl.js';
import type { RemoteMediaFetcher } from '../../domain/ports/services/media/RemoteMediaFetcher.js';
import type { MediaFormatPolicy } from '../../domain/ports/services/media/MediaFormatPolicy.js';
import { SafeHttpRemoteMediaFetcher } from '../services/media/SafeHttpRemoteMediaFetcher.js';
import { MediaFormatPolicyImpl } from '../services/media/MediaFormatPolicyImpl.js';
import type { MediaDeliveryService } from '../../application/services/media/MediaDeliveryService.js';
import { MediaDeliveryServiceImpl } from '../../application/services/media/MediaDeliveryServiceImpl.js';
import { LLMExecutionServiceImpl } from '../../domain/services/chat/LLMExecutionServiceImpl.js';
import { ConversationContextServiceImpl } from '../../domain/services/chat/ConversationContextServiceImpl.js';
import { ConversationServiceImpl } from '../../domain/services/conversations/ConversationServiceImpl.js';
import { MessageService } from '../../domain/services/messages/MessageService.js';
import { ModelService } from '../../domain/services/models/ModelService.js';
import { VoiceService } from '../../domain/services/media/VoiceService.js';
import { ConversationController } from '../api/v1/controllers/conversations/ConversationController.js';
import { ImagesController } from '../api/v1/controllers/media/ImagesController.js';
import { MessagesController } from '../api/v1/controllers/messages/MessagesController.js';
import { ModelsController } from '../api/v1/controllers/models/ModelsController.js';
import { AssistantsRouter } from '../api/v1/routers/assistants/AssistantsRouter.js';
import { ConversationRouter } from '../api/v1/routers/conversations/ConversationsRouter.js';
import { EmbeddingsRouter } from '../api/v1/routers/memory/EmbeddingsRouter.js';
import { ImagesRouter } from '../api/v1/routers/media/images/ImagesRouter.js';
import { IdentityRouter, NamedIdentityRouter } from '../api/v1/routers/identity/IdentityRouter.js';
import { AdaptiveIdentityService } from '../../application/services/identity/AdaptiveIdentityService.js';
import { KnexIdentityRepository } from '../persistence/repositories/identity/KnexIdentityRepository.js';
import { MemoriesRouter } from '../api/v1/routers/memory/MemoriesRouter.js';
import { ModelsRouter } from '../api/v1/routers/models/ModelsRouter.js';
import { SpeechRouter } from '../api/v1/routers/media/audio/SpeechRouter.js';
import { VoiceRouter } from '../api/v1/routers/media/audio/VoiceRouter.js';
import { VoiceRunGuardImpl } from '../../application/services/voice/runs/VoiceRunGuardImpl.js';
import { VoiceToolOperationServiceImpl } from '../../application/services/voice/runs/VoiceToolOperationServiceImpl.js';
import { KnexVoiceToolOperationRepository } from '../persistence/repositories/voice/KnexVoiceToolOperationRepository.js';
import { VoiceMaintenanceService } from '../../application/services/voice/session/VoiceMaintenanceService.js';
import { VoiceMaintenanceTask } from '../maintenance/VoiceMaintenanceTask.js';
import { OpenAIChatMessageMapper, ClaudeChatMessageMapper, GeminiChatMessageMapper, BasicChatMessageMapper } from '../mappers/chat/index.js';
import { FfmpegAudioProcessingService, YoutubeJsMediaService, YoutubeVideoTranscriptionService } from '../services/index.js';
import { OpenAIResponsesApiMessageMapper } from '../mappers/chat/openai/OpenAIResponsesApiMessageMapper.js';
import { LLMProviderRegistry } from '../../domain/ports/ai/llm/LLMProviderRegistry.js';
import { LLMProvider } from '../../domain/ports/ai/llm/LLMProvider.js';
import { ObjectStorageLifecycleService } from '../services/storage/ObjectStorageLifecycleService.js';
import { FilesystemBlobStorageService } from '../services/storage/filesystem/FilesystemBlobStorageService.js';
import type { SignedBlobContentService } from '../../domain/ports/services/storage/SignedBlobContentService.js';
import { MediaContentController } from '../api/v1/controllers/media/MediaContentController.js';
import { MediaContentRouter } from '../api/v1/routers/media/library/MediaContentRouter.js';
import { AlibabaVideoProvider } from '../ai/videos/alibaba/AlibabaVideoProvider.js';
import { QwenImageGenerationProvider, QwenImageEditingProvider } from '../ai/images/alibaba/QwenImageProviders.js';
import { AzureVideoGenerationProvider } from '../ai/videos/azure/AzureVideoGenerationProvider.js';
import { VideoGenerationToolService } from '../ai/tools/implementations/videos/VideoGenerationToolService.js';
import { VideoGenerationTool } from '../ai/tools/implementations/videos/VideoGenerationTool.js';
import { Neo4jService } from '../ai/graphs/neo4j/Neo4jService.js';
import { KnowledgeGraphTool } from '../ai/tools/implementations/knowledgegraph/KnowledgeGraphTool.js';
import { KnowledgeGraphToolService } from '../ai/tools/implementations/knowledgegraph/KnowledgeGraphToolService.js';
import { InMemoryConversationContextCache } from '../cache/InMemoryConversationContextCache.js';
import { RedisConversationContextCache } from '../cache/RedisConversationContextCache.js';
import { ConversationContextCache } from '../../domain/ports/cache/ConversationContextCache.js';
import { ImageGenerationProviderFactory } from '../../domain/factories/images/ImageGenerationProviderFactory.js';
import { ImageGenerationProviderFactoryImpl } from '../../domain/factories/images/ImageGenerationProviderFactoryImpl.js';
import { VideoGenerationProvider } from '../../domain/ports/ai/videos/VideoGenerationProvider.js';
import { TogetherVideoGenerationProvider } from '../ai/videos/togetherai/TogetherVideoGenerationProvider.js';
import { IdeogramImageGenerationProvider, IdeogramImageEditingProvider } from '../ai/images/ideogram/IdeogramImages.js';
import { SandVideoGenerationProvider } from '../ai/videos/sand/SandVideoGenerationProvider.js';
import { MetaVideoGenerationProvider } from '../ai/videos/meta/MetaVideoGenerationProvider.js';
import { IdeogramVideoGenerationProvider } from '../ai/videos/ideogram/IdeogramVideoGenerationProvider.js';
import { ViduImageGenerationProvider, ViduImageEditingProvider } from '../ai/images/vidu/ViduImages.js';
import { BlackForestLabsVideoProvider } from '../ai/videos/blackforestlabs/BlackForestLabsVideoProvider.js';
import { ViduVideoGenerationProvider } from '../ai/videos/vidu/ViduVideoGenerationProvider.js';
import { MiniMaxVideoGenerationProvider } from '../ai/videos/minimax/MiniMaxVideoGenerationProvider.js';
import { GoogleVideoGenerationProvider } from '../ai/videos/google/GoogleVideoGenerationProvider.js';
import { GoogleAIEmbeddingService } from '../ai/embedding/providers/google/GoogleAIEmbeddingService.js';
import { PromptsRepository } from '../../domain/ports/repositories/prompts/PromptsRepository.js';
import { PromptRepositoryImpl } from '../persistence/repositories/prompts/PromptRepositoryImpl.js';
import { PromptsAppService } from '../../application/services/prompts/PromptsAppService.js';
import { PromptsController } from '../api/v1/controllers/prompts/PromptsController.js';
import { PromptsRouter } from '../api/v1/routers/prompts/PromptsRouter.js';
import { FoundryLocalService } from '../ai/llm/providers/foundry-local/FoundryLocalService.js';
import { LLMProviderRegistryImpl } from '../ai/llm/LLMProviderRegistryImpl.js';
import type { AgentInvocationService } from '../../application/services/agents/AgentInvocationService.js';
import { AgentInvocationServiceImpl } from '../../application/services/agents/AgentInvocationServiceImpl.js';
import { CloudflareService } from '../ai/llm/providers/cloudflare/CloudflareService.js';
import { CohereService } from '../ai/llm/providers/cohere/CohereService.js';
import { DeepSeekService } from '../ai/llm/providers/deepseek/DeepSeekService.js';
import { GoogleAIService } from '../ai/llm/providers/google/GoogleAIService.js';
import { GoogleRealtimeTranslationProvider, VertexRealtimeTranslationProvider } from '../ai/llm/providers/google/realtime/GoogleRealtimeTranslationProvider.js';
import { GoogleRealtimeProvider, VertexRealtimeProvider } from '../ai/llm/providers/google/realtime/GoogleRealtimeProvider.js';
import { GroqService } from '../ai/llm/providers/groq/GroqService.js';
import { LMStudioService } from '../ai/llm/providers/lmstudio/LMStudioService.js';
import { MistralService } from '../ai/llm/providers/mistral/MistralService.js';
import { NvidiaService } from '../ai/llm/providers/nvidia/NvidiaService.js';
import { OllamaService } from '../ai/llm/providers/ollama/OllamaService.js';
import { OllamaCloudService } from '../ai/llm/providers/ollama/OllamaCloudService.js';
import { TogetherCatalog } from '../ai/llm/providers/togetherai/TogetherCatalog.js';
import { ZaiService } from '../ai/llm/providers/zai/ZaiService.js';
import { OpenCodeCatalog } from '../ai/llm/providers/opencode/OpenCodeCatalog.js';
import { OpenCodeService } from '../ai/llm/providers/opencode/OpenCodeService.js';
import { OpenAIResponsesApiService } from '../ai/llm/providers/openai/responses/OpenAIResponsesApiService.js';
import { OpenAIChatCompletionsService } from '../ai/llm/providers/openai/chat-completions/OpenAIChatCompletionsService.js';
import { BedrockCatalog } from '../ai/llm/providers/bedrock/BedrockCatalog.js';
import { BedrockService } from '../ai/llm/providers/bedrock/BedrockService.js';
import { LocalLLMChatProviderService } from '../ai/llm/providers/local/LocalLLMChatProviderService.js';
import { OpenAIRealtimeProvider } from '../ai/llm/providers/openai/realtime/OpenAIRealtimeProvider.js';
import { OpenAIRealtimeTranslationProvider } from '../ai/llm/providers/openai/realtime/OpenAIRealtimeTranslationProvider.js';
import { OpenRouterService } from '../ai/llm/providers/openrouter/OpenRouterService.js';
import { XAIRealtimeProvider } from '../ai/llm/providers/xai/realtime/XAIRealtimeProvider.js';
import { AssistantAppServiceImpl } from '../../application/services/assistants/AssistantAppServiceImpl.js';
import { ConversationAppServiceImpl } from '../../application/services/conversations/ConversationAppServiceImpl.js';
import { EmbeddingAppServiceImpl } from '../../application/services/memory/EmbeddingAppServiceImpl.js';
import { KnowledgeDocumentService } from '../../application/services/knowledge/KnowledgeDocumentService.js';
import { KnowledgeDocumentWorker } from '../../application/services/knowledge/KnowledgeDocumentWorker.js';
import { DocumentEmbeddingPreparation } from '../../application/services/knowledge/DocumentEmbeddingPreparation.js';
import { KnexKnowledgeDocumentRepository } from '../persistence/repositories/memory/KnexKnowledgeDocumentRepository.js';
import { LocalDocumentExtractor } from '../services/knowledge/LocalDocumentExtractor.js';
import { AzureDocumentExtractor } from '../services/knowledge/AzureDocumentExtractor.js';
import { KnowledgeDocumentsController } from '../api/v1/controllers/memory/KnowledgeDocumentsController.js';
import { ImageAppServiceImpl } from '../../application/services/media/ImageAppServiceImpl.js';
import { InstructionResolverImpl } from '../../application/services/instructions/InstructionResolverImpl.js';
import { MediaAppServiceImpl } from '../../application/services/media/MediaAppServiceImpl.js';
import { MemoryAppServiceImpl } from '../../application/services/memory/MemoryAppServiceImpl.js';
import { MemoryContextAppService } from '../../application/services/memory/MemoryContextAppService.js';
import { MemoryContextAppServiceImpl } from '../../application/services/memory/MemoryContextAppServiceImpl.js';
import { MemorySearchAppService } from '../../application/services/memory/MemorySearchAppService.js';
import { MemorySearchAppServiceImpl } from '../../application/services/memory/MemorySearchAppServiceImpl.js';
import { MemoryEmbeddingIndexer } from '../../application/services/memory/MemoryEmbeddingIndexer.js';
import { MemoryEmbeddingIndexerImpl } from '../../application/services/memory/MemoryEmbeddingIndexerImpl.js';
import { MemoryIndexingWorker } from '../../application/services/memory/MemoryIndexingWorker.js';
import { MemoryIndexingWorkerImpl } from '../../application/services/memory/MemoryIndexingWorkerImpl.js';
import type { EmbeddingIndexingWorker } from '../../application/services/embeddings/EmbeddingIndexingWorker.js';
import { EmbeddingIndexingWorkerImpl } from '../../application/services/embeddings/EmbeddingIndexingWorkerImpl.js';
import { ConversationRecallPreferenceAppService } from '../../application/services/conversation-recall/ConversationRecallPreferenceAppService.js';
import { ConversationRecallPreferenceAppServiceImpl } from '../../application/services/conversation-recall/ConversationRecallPreferenceAppServiceImpl.js';
import { ConversationRecallSearchAppService } from '../../application/services/conversation-recall/ConversationRecallSearchAppService.js';
import { ConversationRecallSearchAppServiceImpl } from '../../application/services/conversation-recall/ConversationRecallSearchAppServiceImpl.js';
import { ConversationHistoryQueryAppService } from '../../application/services/conversation-recall/ConversationHistoryQueryAppService.js';
import { ConversationHistoryQueryAppServiceImpl } from '../../application/services/conversation-recall/ConversationHistoryQueryAppServiceImpl.js';
import type { ConversationRecapGenerator } from '../../application/ports/conversation-recall/ConversationRecapGenerator.js';
import type { ConversationRecapAppService } from '../../application/services/conversation-recall/ConversationRecapAppService.js';
import { ConversationRecapAppServiceImpl } from '../../application/services/conversation-recall/ConversationRecapAppServiceImpl.js';
import { ConversationRecallIndexingWorker } from '../../application/services/conversation-recall/ConversationRecallIndexingWorker.js';
import { ConversationRecallIndexingWorkerImpl } from '../../application/services/conversation-recall/ConversationRecallIndexingWorkerImpl.js';
import type { ConversationRecallBackfillService } from '../../application/services/conversation-recall/ConversationRecallBackfillService.js';
import { ConversationRecallBackfillServiceImpl } from '../../application/services/conversation-recall/ConversationRecallBackfillServiceImpl.js';
import { ConversationRecallPreferenceRepository } from '../../domain/ports/repositories/conversations/ConversationRecallPreferenceRepository.js';
import { ConversationRecallIndexRepository } from '../../domain/ports/repositories/conversations/ConversationRecallIndexRepository.js';
import { ConversationRecallSearchRepository } from '../../domain/ports/repositories/conversations/ConversationRecallSearchRepository.js';
import { ConversationRecallCanonicalRepository } from '../../domain/ports/repositories/conversations/ConversationRecallCanonicalRepository.js';
import { KnexConversationRecallPreferenceRepository } from '../persistence/repositories/conversation-recall/KnexConversationRecallPreferenceRepository.js';
import { KnexConversationRecallIndexRepository } from '../persistence/repositories/conversation-recall/KnexConversationRecallIndexRepository.js';
import { KnexConversationRecallSearchRepository } from '../persistence/repositories/conversation-recall/KnexConversationRecallSearchRepository.js';
import { KnexConversationRecallCanonicalRepository } from '../persistence/repositories/conversation-recall/KnexConversationRecallCanonicalRepository.js';
import { KnexConversationRecallMutationRecorder, type ConversationRecallMutationRecorder } from '../persistence/repositories/conversation-recall/KnexConversationRecallMutationRecorder.js';
import { KnexMediaReferenceRecorder, type MediaReferenceRecorder } from '../persistence/repositories/media/KnexMediaReferenceRecorder.js';
import { TiktokenConversationRecallTokenCounter } from '../services/conversation-recall/TiktokenConversationRecallTokenCounter.js';
import { OpenAIConversationRecapGenerator } from '../ai/llm/providers/openai/responses/recap/OpenAIConversationRecapGenerator.js';
import { ConversationRecallTokenCounter } from '../../domain/services/conversation-recall/ConversationRecallPolicy.js';
import { MemorySearchRepository } from '../../domain/ports/repositories/knowledge/MemorySearchRepository.js';
import { MemoryEmbeddingProjectionRepository } from '../../domain/ports/repositories/knowledge/MemoryEmbeddingProjectionRepository.js';
import { MessageAppServiceImpl } from '../../application/services/messages/MessageAppServiceImpl.js';
import { ModelAppServiceImpl } from '../../application/services/models/ModelAppServiceImpl.js';
import { PromptsAppServiceImpl } from '../../application/services/prompts/PromptsAppServiceImpl.js';
import { SpeechAppServiceImpl } from '../../application/services/media/SpeechAppServiceImpl.js';
import { RealtimeConversationContextService } from '../../application/services/realtime/RealtimeConversationContextService.js';
import { RealtimeConversationContextServiceImpl } from '../../application/services/realtime/RealtimeConversationContextServiceImpl.js';
import { RealtimeWorkingContextRegistry } from '../../application/services/realtime/RealtimeWorkingContextRegistry.js';
import { VoiceAppServiceImpl } from '../../application/services/media/VoiceAppServiceImpl.js';
import { BlackForestLabsImageGenerationProvider } from '../ai/images/blackforestlabs/BlackForestLabsImageGenerationProvider.js';
import { BlackForestLabsImageEditingProvider } from '../ai/images/blackforestlabs/BlackForestLabsImageEditingProvider.js';
import { TogetherImageGenerationProvider } from '../ai/images/togetherai/TogetherImageGenerationProvider.js';
import {
  MiniMaxImageEditingProvider,
  MiniMaxImageGenerationProvider,
} from '../ai/images/minimax/MiniMaxImageProviders.js';
import { OpenAIImageGenerationProvider } from '../ai/images/openai/OpenAIImageGenerationProvider.js';
import { PreparedImageLayers } from '../../application/services/media/PreparedImageLayers.js';
import { ImageSourceGenerationService } from '../../application/services/media/ImageSourceGenerationService.js';
import { NanoBanana3Editor } from '../ai/images/google/NanoBanana3Editor.js';
import { GoogleAIImageGenerationProvider } from '../ai/images/google/GoogleAIImageGenerationProvider.js';
import { ResponsesApiStreamService } from '../services/chat/ResponsesApiStreamService.js';
import { ChatCompletionStreamService } from '../services/chat/ChatCompletionStreamService.js';
import { VideosRouter } from '../api/v1/routers/media/videos/VideosRouter.js';
import { MusicRouter } from '../api/v1/routers/media/music/MusicRouter.js';
import { VideosController } from '../api/v1/controllers/media/VideosController.js';
import { MusicController } from '../api/v1/controllers/media/MusicController.js';
import { VideoGenerationProviderFactory } from '../../domain/factories/videos/VideoGenerationProviderFactory.js';
import { VideoGenerationProviderFactoryImpl } from '../../domain/factories/videos/VideoGenerationProviderFactoryImpl.js';
import { VideoAppService } from '../../application/services/media/VideoAppService.js';
import { VideoAppServiceImpl } from '../../application/services/media/VideoAppServiceImpl.js';
import { VideoGenerationRequestService } from '../../application/services/media/VideoGenerationRequestService.js';
import { VideoService } from '../../domain/services/media/VideoService.js';
import { VideoServiceImpl } from '../../domain/services/media/VideoServiceImpl.js';
import { InstructionRepositoryImpl } from '../persistence/repositories/instructions/InstructionRepositoryImpl.js';
import ElevenLabsSpeechToTextProvider from '../ai/speech/stt/ElevenLabsSpeechToTextProvider.js';
import { AzureAnthropicService } from '../ai/llm/providers/azure/services/AzureAnthropicService.js';
import { AzureAnthropicHandler } from '../ai/llm/providers/azure/handlers/AzureAnthropicHandler.js';
import { AzureOpenAIHandler } from '../ai/llm/providers/azure/handlers/AzureOpenAIHandler.js';
import { AzureModelRouter } from '../ai/llm/providers/azure/routing/AzureModelRouter.js';
import { McpService } from '../mcp/services/McpService.js';
import { RedisClientManager } from '../../../shared/cache/redis/RedisClientManager.js';
import { RedisClientManagerImpl } from '../../../infrastructure/cache/RedisClientManagerImpl.js';
import { SessionsRouter } from '../api/v1/routers/conversations/SessionsRouter.js';
import { MessageContextService } from '../../domain/services/chat/MessageContextService.js';
import { SpeechProviderFactory } from '../../domain/factories/speech/SpeechProviderFactory.js';
import { AzureSpeechToTextProvider } from '../ai/speech/stt/AzureSpeechToTextProvider.js';

import { VoiceRepository } from '../../domain/ports/repositories/media/VoiceRepository.js';
import { VoiceRepositoryImpl } from '../persistence/repositories/media/VoiceRepositoryImpl.js';
import { TwitterToolService } from '../ai/tools/implementations/twitter/TwitterToolService.js';
import { TwitterTool } from '../ai/tools/implementations/twitter/TwitterTool.js';
import { SpotifyTool } from '../ai/tools/implementations/spotify/SpotifyTool.js';
import { SpotifyToolService } from '../ai/tools/implementations/spotify/SpoitifyToolService.js';
import { IntegrationsTool } from '../ai/tools/implementations/integrations/IntegrationsTool.js';
import { IntegrationToolService } from '../ai/tools/implementations/integrations/IntegrationToolService.js';
import { WorkspaceTool } from '../ai/tools/implementations/workspace/WorkspaceTool.js';
import { RunToolResultTool } from '../ai/tools/implementations/run-results/RunToolResultTool.js';
import { WorkspaceToolService } from '../ai/tools/implementations/workspace/WorkspaceToolService.js';
import { WorkspaceGuiToolService } from '../ai/tools/implementations/workspace-gui/WorkspaceGuiToolService.js';
import { WorkspaceGuiTool } from '../ai/tools/implementations/workspace-gui/WorkspaceGuiTool.js';
import { AzureFoundryService } from '../ai/llm/providers/azure/services/AzureFoundryService.js';
import { VncPasswordCacheRedis } from '../ai/tools/implementations/workspace-gui/cache/VncPasswordCacheRedis.js';
import { VncPasswordCacheInMemory } from '../ai/tools/implementations/workspace-gui/cache/VncPasswordCacheInMemory.js';
import { VncPasswordCache } from '../ai/tools/implementations/workspace-gui/cache/VncPasswordCache.js';
import { RunAppService } from '../../application/services/runs/RunAppService.js';
import { RunAppServiceImpl } from '../../application/services/runs/RunAppServiceImpl.js';
import { RunRetentionService } from '../../application/services/runs/RunRetentionService.js';
import { RunRetentionServiceImpl } from '../../application/services/runs/RunRetentionServiceImpl.js';
import { RunRepository } from '../../domain/ports/repositories/runs/RunRepository.js';
import { RunExecutionSnapshotRepository } from '../../domain/ports/repositories/runs/RunExecutionSnapshotRepository.js';
import { RunApprovalRepository } from '../../domain/ports/repositories/runs/RunApprovalRepository.js';
import { ToolInvocationRepository } from '../../domain/ports/repositories/tools/ToolInvocationRepository.js';
import { RunProcessingLeaseRepository } from '../../domain/ports/repositories/runs/RunProcessingLeaseRepository.js';
import type { RunInspectionReader } from '../../application/services/runs/RunInspectionReader.js';
import { RunInspectionService } from '../../application/services/runs/RunInspectionService.js';
import { KnexRunInspectionReader } from '../persistence/repositories/runs/KnexRunInspectionReader.js';
import { RunWorkReader } from '../../application/services/runs/RunWorkReader.js';
import { KnexRunWorkReader } from '../persistence/repositories/runs/KnexRunWorkReader.js';
import { RunRepositoryImpl } from '../persistence/repositories/runs/RunRepositoryImpl.js';
import { RunExecutionSnapshotRepositoryImpl } from '../persistence/repositories/runs/RunExecutionSnapshotRepositoryImpl.js';
import { RunApprovalRepositoryImpl } from '../persistence/repositories/runs/RunApprovalRepositoryImpl.js';
import { ToolInvocationRepositoryImpl } from '../persistence/repositories/tools/ToolInvocationRepositoryImpl.js';
import { RunRecoveryProjectionRepositoryImpl } from '../persistence/repositories/runs/RunRecoveryProjectionRepositoryImpl.js';
import { RunProcessingLeaseRepositoryImpl } from '../persistence/repositories/runs/RunProcessingLeaseRepositoryImpl.js';
import { RunsController } from '../api/v1/controllers/runs/RunsController.js';
import { RunsRouter } from '../api/v1/routers/runs/RunsRouter.js';
import { RunEventRepository } from '../../domain/ports/repositories/runs/RunEventRepository.js';
import { RunEventRepositoryImpl } from '../persistence/repositories/runs/RunEventRepositoryImpl.js';
import { RunRecoveryProjectionRepository } from '../../domain/ports/repositories/runs/RunRecoveryProjectionRepository.js';
import { RunEngine } from '../../domain/services/runs/RunEngine.js';
import { NativeRunEngine } from '../../domain/services/runs/NativeRunEngine.js';
import { RunDiagnosticStore } from '../services/runs/RunDiagnosticStore.js';
import { TracedRunEngine, OpenTelemetryRunTraceContext } from '../services/runs/TracedRunEngine.js';
import { RunRecoveryProjectionService } from '../../domain/services/runs/RunRecoveryProjectionService.js';
import { RunRecoveryService } from '../../domain/services/runs/RunRecoveryService.js';
import { RunOrchestrator } from '../../domain/services/runs/RunOrchestrator.js';
import { RunProcessingLeaseService } from '../../domain/services/runs/RunProcessingLeaseService.js';
import { InMemoryRunEventBus } from '../events/run-events/InMemoryRunEventBus.js';
import { InMemoryRunCancellationBus } from '../events/run-cancellations/InMemoryRunCancellationBus.js';
import { registerRunEventSequenceGenerator } from './RunEventSequenceBinding.js';
import { InMemoryUserEventBus } from '../events/user-events/InMemoryUserEventBus.js';
import { InMemoryUserEventSequenceGenerator } from '../events/user-events/InMemoryUserEventSequenceGenerator.js';
import { RedisRunCancellationBus } from '../events/run-cancellations/RedisRunCancellationBus.js';
import { RedisRunEventBus } from '../events/run-events/RedisRunEventBus.js';
import { RedisUserEventBus } from '../events/user-events/RedisUserEventBus.js';
import { RedisUserEventSequenceGenerator } from '../events/user-events/RedisUserEventSequenceGenerator.js';
import { UserEventStoreDao } from '../persistence/dao/UserEventStoreDao.js';
import { KnexUserEventStoreDao } from '../persistence/dao/knex/KnexUserEventStoreDao.js';
import { UserEventStoreImpl } from '../persistence/repositories/user-events/UserEventStoreImpl.js';
import { InMemoryRunOrchestrator } from '../orchestration/InMemoryRunOrchestrator.js';
import { BullMQRunOrchestrator } from '../orchestration/BullMQRunOrchestrator.js';
import { ConfigDrivenRunSchedulingPolicy } from '../orchestration/scheduling/ConfigDrivenRunSchedulingPolicy.js';
import { PersistentRunProcessingLeaseService } from '../orchestration/leases/PersistentRunProcessingLeaseService.js';
import { PersistentRunRecoveryService } from '../orchestration/recovery/PersistentRunRecoveryService.js';
import { InMemoryInterruptedRunCleanupService } from '../orchestration/cleanup/InMemoryInterruptedRunCleanupService.js';
import { RunSseConnectionTracker } from '../../domain/services/runs/RunSseConnectionTracker.js';
import { RunEventTimingTracker } from '../../domain/services/runs/RunEventTimingTracker.js';
import { RunLiveEventBuffer } from '../../domain/services/runs/RunLiveEventBuffer.js';
import { RunApprovalService } from '../../domain/services/runs/RunApprovalService.js';
import { InMemoryRunSseConnectionTracker } from '../services/runs/live-events/InMemoryRunSseConnectionTracker.js';
import { InMemoryRunEventTimingTracker } from '../services/runs/live-events/InMemoryRunEventTimingTracker.js';
import { RunStreamObservabilityRecorder } from '../../domain/services/runs/RunStreamObservabilityRecorder.js';
import { BoundedRunStreamObservabilityRecorder } from '../services/runs/observability/BoundedRunStreamObservabilityRecorder.js';
import { InMemoryRunLiveEventBuffer } from '../services/runs/live-events/InMemoryRunLiveEventBuffer.js';
import { RedisRunLiveEventBuffer } from '../services/runs/live-events/RedisRunLiveEventBuffer.js';
import { DefaultRunApprovalService } from '../services/runs/approval/DefaultRunApprovalService.js';
import type { RunToolInvocationLifecycle } from '../../domain/services/runs/RunToolInvocationLifecycle.js';
import { RunToolInvocationLifecycleImpl } from '../services/runs/approval/RunToolInvocationLifecycleImpl.js';
import { AesGcmRunApprovalContinuationProtector } from '../services/runs/approval/AesGcmRunApprovalContinuationProtector.js';
import type { RunApprovalContinuationProtector } from '../../domain/ports/services/runs/RunApprovalContinuationProtector.js';
import { ToolInvocationService } from '../../domain/services/tools/ToolInvocationService.js';
import { DefaultToolInvocationService } from '../services/tools/DefaultToolInvocationService.js';
import { DirectUserEventDispatcher } from '../services/userEvents/DirectUserEventDispatcher.js';
import { DurableUserEventDispatcher } from '../services/userEvents/DurableUserEventDispatcher.js';
import { UserEventDeliveryWorkerService } from '../services/userEvents/UserEventDeliveryWorkerService.js';
import { resolveUserEventsDeliveryMode } from '../workers/user-events/startUserEventsWorkerHost.js';
import { RunIntakePolicy } from '../../domain/services/runs/RunIntakePolicy.js';
import { ConfigDrivenRunIntakePolicy } from '../services/runs/intake/ConfigDrivenRunIntakePolicy.js';
import { RunRecoverySnapshotService } from '../../domain/services/runs/RunRecoverySnapshotService.js';
import { EventSourcedRunRecoverySnapshotService } from '../services/runs/recovery/EventSourcedRunRecoverySnapshotService.js';
import { RunRecoveryProjectionServiceImpl } from '../services/runs/recovery/RunRecoveryProjectionServiceImpl.js';
import { ProjectionRunRecoverySnapshotService } from '../services/runs/recovery/ProjectionRunRecoverySnapshotService.js';
import { RunRetentionMaintenanceTask } from '../maintenance/RunRetentionMaintenanceTask.js';
import { MediaDeletionMaintenanceTask } from '../maintenance/MediaDeletionMaintenanceTask.js';
import { RuntimeResourceCleanupMaintenanceTask } from '../maintenance/RuntimeResourceCleanupMaintenanceTask.js';
import { MediaOrphanCleanupMaintenanceTask } from '../maintenance/MediaOrphanCleanupMaintenanceTask.js';
import { TaskDefinitionService } from '../../application/services/tasks/TaskDefinitionService.js';
import { TaskDefinitionServiceImpl } from '../../application/services/tasks/TaskDefinitionServiceImpl.js';
import { ScheduledTaskWakeupService } from '../../application/services/tasks/ScheduledTaskWakeupService.js';
import { NoopScheduledTaskLiveDeliveryService } from '../../application/services/tasks/NoopScheduledTaskLiveDeliveryService.js';
import { ScheduledRunDispatchService } from '../../application/services/tasks/ScheduledRunDispatchService.js';
import { ScheduledTaskConversationRoutingService } from '../../application/services/tasks/ScheduledTaskConversationRoutingService.js';
import { ScheduledTaskDeliveryRouter } from '../../application/services/tasks/ScheduledTaskDeliveryRouter.js';
import { ScheduledTaskProcessor } from '../../application/services/tasks/ScheduledTaskProcessor.js';
import { ScheduledTaskRunLifecycleServiceImpl } from '../../application/services/tasks/ScheduledTaskRunLifecycleServiceImpl.js';
import { ScheduledTaskRetentionService } from '../../application/services/tasks/ScheduledTaskRetentionService.js';
import { ScheduledTaskWorkerService } from '../../application/services/tasks/ScheduledTaskWorkerService.js';
import { TaskScheduleService } from '../../application/services/tasks/TaskScheduleService.js';
import { ScheduledTaskWakeupScheduler } from '../../domain/ports/services/scheduling/ScheduledTaskWakeupScheduler.js';
import { TaskDefinitionRepository } from '../../domain/ports/repositories/tasks/TaskDefinitionRepository.js';
import { TaskDeliveryAttemptRepository } from '../../domain/ports/repositories/tasks/TaskDeliveryAttemptRepository.js';
import { TaskExecutionRepository } from '../../domain/ports/repositories/tasks/TaskExecutionRepository.js';
import { TaskProcessingLeaseRepository } from '../../domain/ports/repositories/tasks/TaskProcessingLeaseRepository.js';
import { ScheduledTaskLiveDeliveryService } from '../../domain/ports/services/scheduling/ScheduledTaskLiveDeliveryService.js';
import { ScheduledTaskRunLifecycleService } from '../../domain/ports/services/scheduling/ScheduledTaskRunLifecycleService.js';
import { TaskDefinitionController } from '../api/v1/controllers/tasks/TaskDefinitionController.js';
import { TaskDefinitionsRouter } from '../api/v1/routers/tasks/TaskDefinitionsRouter.js';
import { TaskDefinitionRepositoryImpl } from '../persistence/repositories/tasks/TaskDefinitionRepositoryImpl.js';
import { TaskDeliveryAttemptRepositoryImpl } from '../persistence/repositories/tasks/TaskDeliveryAttemptRepositoryImpl.js';
import { TaskExecutionRepositoryImpl } from '../persistence/repositories/tasks/TaskExecutionRepositoryImpl.js';
import { TaskProcessingLeaseRepositoryImpl } from '../persistence/repositories/tasks/TaskProcessingLeaseRepositoryImpl.js';
import { ScheduledTaskRetentionMaintenanceTask } from '../maintenance/ScheduledTaskRetentionMaintenanceTask.js';
import { BullMQScheduledTaskWakeupScheduler } from '../services/tasks/BullMQScheduledTaskWakeupScheduler.js';
import { InMemoryScheduledTaskWakeupScheduler } from '../services/tasks/InMemoryScheduledTaskWakeupScheduler.js';

export type LLMProviderFactory = () => LLMProvider[];

export function registerCore(container: Container) {
  const configService = container.get<ConfigService>(CoreTypes.ConfigService);

  container.bind(UserMcpServers).toSelf().inSingletonScope();
  container.bind(PersonalMcpConnections).toSelf().inSingletonScope();
  container.bind(SharedTypes.PersonalMcpAccounts).toService(PersonalMcpConnections);
  container.bind<McpClient>(CoreTypes.McpClient).to(McpClient).inSingletonScope();
  container.bind<McpService>(CoreTypes.McpService).to(McpService).inSingletonScope();

  container.bind<ChatCompletionService>(CoreTypes.ChatCompletionService).to(ChatCompletionService).inSingletonScope();
  container.bind<ChatCompletionStreamService>(CoreTypes.ChatCompletionStreamService).to(ChatCompletionStreamService).inSingletonScope();
  // Other capabilities share this client. Resolve its credential when making a request.
  container.bind<OpenAI>(CoreTypes.OpenAI).toDynamicValue(() => new OpenAIClient({
    apiKey: async () => configService.getString('ai.llm.providers.openai.apiKey'),
  })).inSingletonScope();
  container.bind<ResponsesApiStreamService>(CoreTypes.ResponsesApiStreamService).to(ResponsesApiStreamService).inSingletonScope();
  container.bind<OpenAIResponsesApiService>(CoreTypes.OpenAIResponsesApiService).to(OpenAIResponsesApiService).inSingletonScope();

  if (configService.getBoolean('cache.redis.enabled')) {
    container.bind<RedisClientManager>(CoreTypes.RedisClientManager).to(RedisClientManagerImpl).inSingletonScope();
    container.bind<ConversationContextCache>(CoreTypes.ConversationContextCache).to(RedisConversationContextCache).inSingletonScope();
  } else {
    container.bind<ConversationContextCache>(CoreTypes.ConversationContextCache).to(InMemoryConversationContextCache).inSingletonScope();
  }

  container.bind<LoggerService>(CoreTypes.LoggerService).to(WinstonLoggerService).inSingletonScope();
  container.bind<ToolInputTokenCounter>(CoreTypes.ToolInputTokenCounter).to(TiktokenToolInputTokenCounter).inSingletonScope();
  container.bind<MessageContextService>(CoreTypes.MessageContextService).to(MessageContextService).inSingletonScope();
  container.bind<ContentMediaService>(CoreTypes.ContentMediaService).to(DefaultContentMediaService).inSingletonScope();
  container.bind<MediaUploadService>(CoreTypes.MediaUploadService).to(MediaUploadServiceImpl).inSingletonScope();
  container.bind<RemoteMediaFetcher>(CoreTypes.RemoteMediaFetcher).to(SafeHttpRemoteMediaFetcher).inSingletonScope();
  container.bind<MediaFormatPolicy>(CoreTypes.MediaFormatPolicy).to(MediaFormatPolicyImpl).inSingletonScope();
  container.bind<ObjectStorageService>(CoreTypes.ObjectStorageService).to(ObjectStorageServiceAdapter).inSingletonScope();
  container.bind<MediaDeliveryService>(CoreTypes.MediaDeliveryService).to(MediaDeliveryServiceImpl).inSingletonScope();
  container.bind<ConversationContextService>(CoreTypes.ConversationContextService).to(ConversationContextServiceImpl).inSingletonScope();
  container.bind<LLMExecutionService>(CoreTypes.LLMExecutionService).to(LLMExecutionServiceImpl).inSingletonScope();
  container.bind<InstructionServiceImpl>(CoreTypes.InstructionService).to(InstructionServiceImpl).inSingletonScope();
  container.bind<EmbeddingServiceImpl>(CoreTypes.EmbeddingService).to(EmbeddingServiceImpl).inSingletonScope();
  container.bind<EmbeddingProjectionGenerationRepository>(CoreTypes.EmbeddingProjectionGenerationRepository).to(KnexEmbeddingProjectionGenerationRepository).inSingletonScope();
  container.bind<EmbeddingGenerationRetentionMaintenanceTask>(CoreTypes.EmbeddingGenerationRetentionMaintenanceTask).to(EmbeddingGenerationRetentionMaintenanceTask).inSingletonScope();
  container.bind<AnthropicService>(CoreTypes.AnthropicService).to(AnthropicService).inSingletonScope();
  container.bind<OpenAIChatCompletionsService>(CoreTypes.OpenAIChatCompletionsService).to(OpenAIChatCompletionsService).inSingletonScope();
  container.bind(BedrockCatalog).toSelf().inSingletonScope();
  container.bind(BedrockService).toSelf().inSingletonScope();
  container.bind<LocalLLMChatProviderService>(CoreTypes.LocalLLMChatProviderService).to(LocalLLMChatProviderService).inSingletonScope();
  container.bind<AzureAnthropicService>(CoreTypes.AzureAnthropicService).to(AzureAnthropicService).inSingletonScope();
  container.bind<AzureAnthropicHandler>(CoreTypes.AzureAnthropicHandler).to(AzureAnthropicHandler).inSingletonScope();
  container.bind<AzureOpenAIHandler>(CoreTypes.AzureOpenAIHandler).to(AzureOpenAIHandler).inSingletonScope();
  container.bind<AzureModelRouter>(CoreTypes.AzureModelRouter).to(AzureModelRouter).inSingletonScope();
  container.bind<NvidiaService>(CoreTypes.NvidiaService).to(NvidiaService).inSingletonScope();
  container.bind<OllamaService>(CoreTypes.OllamaService).to(OllamaService).inSingletonScope();
  container.bind<OllamaCloudService>(CoreTypes.OllamaCloudService).to(OllamaCloudService).inSingletonScope();
  container.bind(TogetherCatalog).toSelf().inSingletonScope();
  container.bind<ZaiService>(CoreTypes.ZaiService).to(ZaiService).inSingletonScope();
  container.bind<OpenCodeCatalog>(CoreTypes.OpenCodeCatalog).to(OpenCodeCatalog).inSingletonScope();
  container.bind<OpenCodeService>(CoreTypes.OpenCodeService).to(OpenCodeService).inSingletonScope();
  container.bind<LMStudioService>(CoreTypes.LMStudioService).to(LMStudioService).inSingletonScope();
  container.bind<GroqService>(CoreTypes.GroqService).to(GroqService).inSingletonScope();
  container.bind<GoogleAIService>(CoreTypes.GoogleAIService).to(GoogleAIService).inSingletonScope();
  if (configService.getOptionalBoolean('ai.llm.providers.vertex.enabled')) {
    container.bind<GoogleAIService>(CoreTypes.VertexAIService).toDynamicValue(context => new GoogleAIService(
      context.get(CoreTypes.LoggerService), context.get(CoreTypes.ToolProcessor), configService,
      context.get(CoreTypes.RedisClientManager, { optional: true }), 'vertex',
    )).inSingletonScope();
  }
  container.bind<CloudflareService>(CoreTypes.CloudflareService).to(CloudflareService).inSingletonScope();
  container.bind<DeepSeekService>(CoreTypes.DeepSeekService).to(DeepSeekService).inSingletonScope();
  container.bind<CohereService>(CoreTypes.CohereService).to(CohereService).inSingletonScope();
  container.bind<MistralService>(CoreTypes.MistralService).to(MistralService).inSingletonScope();
  container.bind<MemoryServiceImpl>(CoreTypes.MemoryService).to(MemoryServiceImpl).inSingletonScope();
  container.bind<MemoryContextAppService>(CoreTypes.MemoryContextAppService).to(MemoryContextAppServiceImpl).inSingletonScope();
  container.bind<MemorySearchAppService>(CoreTypes.MemorySearchAppService).to(MemorySearchAppServiceImpl).inSingletonScope();
  container.bind<MemoryEmbeddingIndexer>(CoreTypes.MemoryEmbeddingIndexer).to(MemoryEmbeddingIndexerImpl).inSingletonScope();
  container.bind<MemoryIndexingWorker>(CoreTypes.MemoryIndexingWorker).to(MemoryIndexingWorkerImpl).inSingletonScope();
  container.bind<EmbeddingIndexingWorker>(CoreTypes.EmbeddingIndexingWorker).to(EmbeddingIndexingWorkerImpl).inSingletonScope();
  container.bind<ConversationRecallPreferenceAppService>(CoreTypes.ConversationRecallPreferenceAppService).to(ConversationRecallPreferenceAppServiceImpl).inSingletonScope();
  container.bind<ConversationRecallSearchAppService>(CoreTypes.ConversationRecallSearchAppService).to(ConversationRecallSearchAppServiceImpl).inSingletonScope();
  container.bind<ConversationHistoryQueryAppService>(CoreTypes.ConversationHistoryQueryAppService).to(ConversationHistoryQueryAppServiceImpl).inSingletonScope();
  container.bind<ConversationRecapGenerator>(CoreTypes.ConversationRecapGenerator).to(OpenAIConversationRecapGenerator).inSingletonScope();
  container.bind<ConversationRecapAppService>(CoreTypes.ConversationRecapAppService).to(ConversationRecapAppServiceImpl).inSingletonScope();
  container.bind<ConversationRecallIndexingWorker>(CoreTypes.ConversationRecallIndexingWorker).to(ConversationRecallIndexingWorkerImpl).inSingletonScope();
  container.bind<ConversationRecallBackfillService>(CoreTypes.ConversationRecallBackfillService).to(ConversationRecallBackfillServiceImpl).inSingletonScope();
  container.bind<ConversationRecallTokenCounter>(CoreTypes.ConversationRecallTokenCounter).to(TiktokenConversationRecallTokenCounter).inSingletonScope();
  container.bind<SpeechServiceImpl>(CoreTypes.SpeechService).to(SpeechServiceImpl).inSingletonScope();
  container.bind(CoreTypes.SpeechAudioInspector).to(SpeechAudioInspectorImpl).inSingletonScope();
  container.bind<CerebrasService>(CoreTypes.CerebrasService).to(CerebrasService).inSingletonScope();
  container.bind<OpenRouterService>(CoreTypes.OpenRouterService).to(OpenRouterService).inSingletonScope();
  container.bind<ImageService>(CoreTypes.ImageService).to(ImageServiceImpl).inSingletonScope();
  container.bind<XAIService>(CoreTypes.XAIService).to(XAIService).inSingletonScope();
  container.bind<EmailService>(CoreTypes.EmailService).to(EmailServiceImpl).inSingletonScope();
  container.bind<AssurancePolicyService>(CoreTypes.AssurancePolicyService).to(AssurancePolicyServiceImpl).inSingletonScope();
  container.bind<AssuranceEvaluationService>(CoreTypes.AssuranceEvaluationService).to(AssuranceEvaluationServiceImpl).inSingletonScope();
  container.bind<SecurityEventService>(CoreTypes.SecurityEventService).to(SecurityEventServiceImpl).inSingletonScope();
  container.bind<TurnstileProtectionService>(CoreTypes.TurnstileProtectionService).to(TurnstileProtectionServiceImpl).inSingletonScope();
  container.bind<TurnstileMetricsService>(CoreTypes.TurnstileMetricsService).to(TurnstileMetricsServiceImpl).inSingletonScope();
  container.bind<TurnstileVerificationService>(CoreTypes.TurnstileVerificationService).to(TurnstileVerificationServiceImpl).inSingletonScope();
  container.bind<FoundryLocalService>(CoreTypes.FoundryLocalService).to(FoundryLocalService).inSingletonScope();
  container.bind<VideoService>(CoreTypes.VideoService).to(VideoServiceImpl).inSingletonScope();
  container.bind<AzureFoundryService>(CoreTypes.AzureFoundryService).to(AzureFoundryService).inSingletonScope();
  container.bind(NativeRunEngine).toSelf().inSingletonScope();
  container.bind(CoreTypes.RunTraceContext).to(OpenTelemetryRunTraceContext).inSingletonScope();
  container.bind(CoreTypes.RunDiagnosticSink).to(RunDiagnosticStore).inSingletonScope();
  container.bind<RunEngine>(CoreTypes.RunEngine).to(TracedRunEngine).inSingletonScope();
  container.bind<RunIntakePolicy>(CoreTypes.RunIntakePolicy).to(ConfigDrivenRunIntakePolicy).inSingletonScope();
  container.bind<EventSourcedRunRecoverySnapshotService>(CoreTypes.EventSourcedRunRecoverySnapshotService).to(EventSourcedRunRecoverySnapshotService).inSingletonScope();
  container.bind<RunRecoveryProjectionService>(CoreTypes.RunRecoveryProjectionService).to(RunRecoveryProjectionServiceImpl).inSingletonScope();
  container.bind<RunRecoverySnapshotService>(CoreTypes.RunRecoverySnapshotService).to(ProjectionRunRecoverySnapshotService).inSingletonScope();
  container.bind<InMemoryInterruptedRunCleanupService>(CoreTypes.InMemoryInterruptedRunCleanupService).to(InMemoryInterruptedRunCleanupService).inSingletonScope();
  container.bind(CoreTypes.RunSchedulingPolicy).to(ConfigDrivenRunSchedulingPolicy).inSingletonScope();

  const persistentRuns = (configService.getBoolean('cache.redis.enabled')
    && configService.getOptionalString('queues.defaultProvider') === 'bullmq');

  if (persistentRuns) {
    container.bind<RunOrchestrator>(CoreTypes.RunOrchestrator).to(BullMQRunOrchestrator).inSingletonScope();
    container.bind<RunProcessingLeaseService>(CoreTypes.RunProcessingLeaseService).to(PersistentRunProcessingLeaseService).inSingletonScope();
    container.bind<RunRecoveryService>(CoreTypes.RunRecoveryService).to(PersistentRunRecoveryService).inSingletonScope();
  } else {
    container.bind<RunOrchestrator>(CoreTypes.RunOrchestrator).to(InMemoryRunOrchestrator).inSingletonScope();
    container.bind<RunProcessingLeaseService>(CoreTypes.RunProcessingLeaseService).to(PersistentRunProcessingLeaseService).inSingletonScope();
    container.bind<RunRecoveryService>(CoreTypes.RunRecoveryService).to(PersistentRunRecoveryService).inSingletonScope();
  }

  if (configService.getBoolean("cache.redis.enabled")) {
    container.bind(CoreTypes.RunCancellationBus).to(RedisRunCancellationBus).inSingletonScope();
    container.bind(CoreTypes.RunEventBus).to(RedisRunEventBus).inSingletonScope();
    container.bind<UserEventBus>(CoreTypes.UserEventBus).to(RedisUserEventBus).inSingletonScope();
    container.bind<UserEventSequenceGenerator>(CoreTypes.UserEventSequenceGenerator).to(RedisUserEventSequenceGenerator).inSingletonScope();
    container.bind<RunLiveEventBuffer>(CoreTypes.RunLiveEventBuffer).to(RedisRunLiveEventBuffer).inSingletonScope();
  } else {
    container.bind(CoreTypes.RunCancellationBus).to(InMemoryRunCancellationBus).inSingletonScope();
    container.bind(CoreTypes.RunEventBus).to(InMemoryRunEventBus).inSingletonScope();
    container.bind<UserEventBus>(CoreTypes.UserEventBus).to(InMemoryUserEventBus).inSingletonScope();
    container.bind<UserEventSequenceGenerator>(CoreTypes.UserEventSequenceGenerator).to(InMemoryUserEventSequenceGenerator).inSingletonScope();
    container.bind<RunLiveEventBuffer>(CoreTypes.RunLiveEventBuffer).to(InMemoryRunLiveEventBuffer).inSingletonScope();
  }

  registerRunEventSequenceGenerator(container, configService.getBoolean('cache.redis.enabled'), true);

  container.bind<UserEventStoreDao>(CoreTypes.UserEventStoreDao).to(KnexUserEventStoreDao).inSingletonScope();
  container.bind<UserEventStore>(CoreTypes.UserEventStore).to(UserEventStoreImpl).inSingletonScope();
  container.bind<UserEventDeliveryWorkerService>(CoreTypes.UserEventDeliveryWorkerService).to(UserEventDeliveryWorkerService).inSingletonScope();

  if (resolveUserEventsDeliveryMode(configService) === 'durable') {
    container.bind<UserEventDispatcher>(CoreTypes.UserEventDispatcher).to(DurableUserEventDispatcher).inSingletonScope();
  } else {
    container.bind<UserEventDispatcher>(CoreTypes.UserEventDispatcher).to(DirectUserEventDispatcher).inSingletonScope();
  }

  container.bind<RunSseConnectionTracker>(CoreTypes.RunSseConnectionTracker).to(InMemoryRunSseConnectionTracker).inSingletonScope();
  container.bind<RunEventTimingTracker>(CoreTypes.RunEventTimingTracker).to(InMemoryRunEventTimingTracker).inSingletonScope();
  container.bind<RunStreamObservabilityRecorder>(CoreTypes.RunStreamObservabilityRecorder).to(BoundedRunStreamObservabilityRecorder).inSingletonScope();

  // AI chat model service classes
  registerBuiltInLLMProviders(container, configService);

  container.bind<LLMProviderFactory>(CoreTypes.LLMProviderFactory)
    .toFactory(ctx => {
      return () => ctx.getAll<LLMProvider>(CoreTypes.LLMProvider);
    });

  container.bind<LLMProviderRegistry>(CoreTypes.LLMProviderRegistry).to(LLMProviderRegistryImpl).inSingletonScope();
  container.bind<AgentInvocationService>(CoreTypes.AgentInvocationService).to(AgentInvocationServiceImpl).inSingletonScope();

  // Services
  container.bind<ImageUtilityService>(CoreTypes.ImageUilityService).to(ImageUtilityServiceImpl).inSingletonScope();
  container.bind<AudioProcessingService>(CoreTypes.AudioService).to(FfmpegAudioProcessingService).inSingletonScope();
  container.bind<YoutubeMediaService>(CoreTypes.YoutubeMediaService).to(YoutubeJsMediaService).inSingletonScope();
  container.bind<YoutubeVideoTranscriptionService>(CoreTypes.YoutubeVideoTranscriptionService).to(YoutubeVideoTranscriptionService).inSingletonScope();

  container.bind<ImageGenerationProvider>(CoreTypes.ImageGenerationProvider).to(OpenAIImageGenerationProvider).inSingletonScope();
  container.bind<ImageGenerationProvider>(CoreTypes.ImageGenerationProvider).to(MetaImageGenerationProvider).inSingletonScope();
  container.bind(CoreTypes.ImageEditingProvider).to(OpenAIImageEditingProvider).inSingletonScope();
  container.bind<ImageGenerationProvider>(CoreTypes.ImageGenerationProvider).to(QwenImageGenerationProvider).inSingletonScope();
  container.bind(CoreTypes.ImageEditingProvider).to(QwenImageEditingProvider).inSingletonScope();
  container.bind(CoreTypes.ImageEditingProvider).to(MetaImageEditingProvider).inSingletonScope();
  container.bind(CoreTypes.ImageEditingProvider).to(BlackForestLabsImageEditingProvider).inSingletonScope();
  container.bind(CoreTypes.ImageEditingProviderFactory).to(ImageEditingProviderFactoryImpl).inSingletonScope();
  container.bind(CoreTypes.ImageEditingAppService).to(ImageEditingAppServiceImpl).inSingletonScope();
  container.bind(PreparedImageLayers).toSelf().inSingletonScope();
  container.bind(ImageSourceGenerationService).toSelf().inSingletonScope();
  container.bind(CoreTypes.ImageEditInputService).to(ImageEditInputServiceImpl).inSingletonScope();
  container.bind(CoreTypes.ImageEditOperationRepository).to(KnexImageEditOperationRepository).inSingletonScope();
  container.bind(CoreTypes.ImageEditingController).to(ImageEditingController).inTransientScope();
  if (configService.getOptionalBoolean('ai.images.providers.blackforestlabs.enabled')
    ?? Boolean(configService.getOptionalString('ai.images.providers.blackforestlabs.apiKey')?.trim())) {
    container.bind<ImageGenerationProvider>(CoreTypes.ImageGenerationProvider).to(BlackForestLabsImageGenerationProvider).inSingletonScope();
  }
  if (configService.getOptionalBoolean('ai.images.providers.google.enabled')
    ?? Boolean(configService.getOptionalString('ai.images.providers.google.apiKey')?.trim())) {
    container.bind<ImageGenerationProvider>(CoreTypes.ImageGenerationProvider).toDynamicValue(() => new GoogleAIImageGenerationProvider(configService)).inSingletonScope();
    container.bind(CoreTypes.ImageEditingProvider).toDynamicValue(() => new NanoBanana3Editor(configService, 'google')).inSingletonScope();
  }
  if (configService.getOptionalBoolean('ai.images.providers.vertex.enabled')) {
    container.bind<ImageGenerationProvider>(CoreTypes.ImageGenerationProvider).toDynamicValue(() => new GoogleAIImageGenerationProvider(configService, 'vertex')).inSingletonScope();
    container.bind(CoreTypes.ImageEditingProvider).toDynamicValue(() => new NanoBanana3Editor(configService, 'vertex')).inSingletonScope();
  }

  if (configService.getOptionalBoolean('ai.images.providers.requesty.enabled')) {
    container.bind<ImageGenerationProvider>(CoreTypes.ImageGenerationProvider).to(RequestyImageGenerationProvider).inSingletonScope();
    container.bind(CoreTypes.ImageEditingProvider).to(RequestyImageEditingProvider).inSingletonScope();
  }

  if (configService.getOptionalBoolean('ai.images.providers.ideogram.enabled')) {
    container.bind<ImageGenerationProvider>(CoreTypes.ImageGenerationProvider).to(IdeogramImageGenerationProvider).inSingletonScope();
    container.bind(CoreTypes.ImageEditingProvider).to(IdeogramImageEditingProvider).inSingletonScope();
  }
  if (configService.getOptionalBoolean('ai.images.providers.vidu.enabled')) {
    container.bind<ImageGenerationProvider>(CoreTypes.ImageGenerationProvider).to(ViduImageGenerationProvider).inSingletonScope();
    container.bind(CoreTypes.ImageEditingProvider).to(ViduImageEditingProvider).inSingletonScope();
  }

  if (configService.getOptionalBoolean('ai.images.providers.minimax.enabled')) {
    container.bind<ImageGenerationProvider>(CoreTypes.ImageGenerationProvider)
      .to(MiniMaxImageGenerationProvider)
      .inSingletonScope();
    container.bind(CoreTypes.ImageEditingProvider)
      .to(MiniMaxImageEditingProvider)
      .inSingletonScope();
  }

  if (configService.getOptionalBoolean('ai.images.providers.togetherai.enabled')) {
    container.bind<ImageGenerationProvider>(CoreTypes.ImageGenerationProvider).to(TogetherImageGenerationProvider).inSingletonScope();
  }

  const music = new MusicProviderRegistry();
  if (configService.getOptionalBoolean('objectStorage.enabled') && configService.getOptionalBoolean('ai.music.providers.google.enabled')) {
    const key = configService.getOptionalString('ai.music.providers.google.apiKey')?.trim();
    if (key) {
      music.register(new GoogleMusicGenerationProvider(
        key,
        configService.getOptionalNumber('objectStorage.maxAudioUploadBytes'),
        configService.getOptionalNumber('objectStorage.maxAudioDurationSeconds'),
      ));
    }
  }
  container.bind(CoreTypes.MusicProviderRegistry).toConstantValue(music);
  container.bind(CoreTypes.MusicAppService).to(MusicAppService).inSingletonScope();

  const vertexVideosEnabled = configService.getOptionalBoolean('ai.videos.providers.vertex.enabled');
  // Older configurations select Developer Veo implicitly. A Vertex-only deployment opts out of that route.
  if (!vertexVideosEnabled || configService.getOptionalBoolean('ai.videos.providers.google.enabled')) {
    container.bind<VideoGenerationProvider>(CoreTypes.VideoGenerationProvider).toDynamicValue(() => new GoogleVideoGenerationProvider(configService)).inSingletonScope();
  }
  if (vertexVideosEnabled) {
    container.bind<VideoGenerationProvider>(CoreTypes.VideoGenerationProvider).toDynamicValue(() => new GoogleVideoGenerationProvider(configService, 'vertex')).inSingletonScope();
  }
  container.bind<VideoGenerationProvider>(CoreTypes.VideoGenerationProvider).to(AzureVideoGenerationProvider).inSingletonScope();
  container.bind<VideoGenerationProvider>(CoreTypes.VideoGenerationProvider).to(AlibabaVideoProvider).inSingletonScope();

  if (configService.getOptionalBoolean('ai.videos.providers.meta.enabled')) {
    container.bind<VideoGenerationProvider>(CoreTypes.VideoGenerationProvider).to(MetaVideoGenerationProvider).inSingletonScope();
  }
  if (configService.getOptionalBoolean('ai.videos.providers.sand-ai.enabled')) {
    container.bind<VideoGenerationProvider>(CoreTypes.VideoGenerationProvider).to(SandVideoGenerationProvider).inSingletonScope();
  }
  if (configService.getOptionalBoolean('ai.videos.providers.ideogram.enabled')) {
    container.bind<VideoGenerationProvider>(CoreTypes.VideoGenerationProvider).to(IdeogramVideoGenerationProvider).inSingletonScope();
  }
  if (configService.getOptionalBoolean('ai.videos.providers.blackforestlabs.enabled')) {
    container.bind<VideoGenerationProvider>(CoreTypes.VideoGenerationProvider)
      .to(BlackForestLabsVideoProvider).inSingletonScope();
  }
  if (configService.getOptionalBoolean('ai.videos.providers.vidu.enabled')) {
    container.bind<VideoGenerationProvider>(CoreTypes.VideoGenerationProvider)
      .to(ViduVideoGenerationProvider)
      .inSingletonScope();
  }

  if (configService.getOptionalBoolean('ai.videos.providers.minimax.enabled')) {
    container.bind<VideoGenerationProvider>(CoreTypes.VideoGenerationProvider)
      .to(MiniMaxVideoGenerationProvider)
      .inSingletonScope();
  }

  if (configService.getOptionalBoolean('ai.videos.providers.togetherai.enabled')) {
    container.bind<VideoGenerationProvider>(CoreTypes.VideoGenerationProvider).to(TogetherVideoGenerationProvider).inSingletonScope();
  }

  container.bind<OpenAISpeechToTextProvider>(CoreTypes.OpenAISpeechToTextService).to(OpenAISpeechToTextProvider).inSingletonScope();
  container.bind<GroqSpeechToTextProvider>(CoreTypes.GroqSpeechToTextService).to(GroqSpeechToTextProvider).inSingletonScope();
  container.bind<TranscriptionService>(CoreTypes.TranscriptionService).to(SpeechTranscriptionService).inSingletonScope();
  container.bind<ConversationService>(CoreTypes.ConversationService).to(ConversationServiceImpl).inSingletonScope();
  container.bind<UserConversationEventPublisher>(CoreTypes.UserConversationEventPublisher).to(UserConversationEventPublisherImpl).inSingletonScope();
  container.bind<ConversationActivityService>(CoreTypes.ConversationActivityService).to(ConversationActivityServiceImpl).inSingletonScope();
  container.bind<ConversationReadStateService>(CoreTypes.ConversationReadStateService).to(ConversationReadStateServiceImpl).inSingletonScope();
  container.bind<MessageService>(CoreTypes.MessageService).to(MessageServiceImpl).inSingletonScope();
  container.bind<AssistantService>(CoreTypes.AssistantService).to(AssistantServiceImpl).inSingletonScope();
  container.bind<WeatherService>(CoreTypes.WeatherService).to(WeatherService).inSingletonScope();
  container.bind<BingSearchService>(CoreTypes.BingSearchService).to(BingSearchService).inSingletonScope();
  container.bind<TavilySearchService>(CoreTypes.TavilySearchService).to(TavilySearchService).inSingletonScope();
  container.bind<TavilyWebProvider>(CoreTypes.WebSearchProvider).to(TavilyWebProvider).inSingletonScope();
  container.bind<TavilyWebProvider>(CoreTypes.WebExtractionProvider).toService(CoreTypes.WebSearchProvider);
  container.bind<FirecrawlWebProvider>(CoreTypes.FirecrawlWebProvider).to(FirecrawlWebProvider).inSingletonScope();
  container.bind<WebRetrievalRepository>(CoreTypes.WebRetrievalRepository).to(KnexWebRetrievalRepository).inSingletonScope();
  container.bind<WebRetrievalService>(CoreTypes.WebRetrievalService).to(WebRetrievalService).inSingletonScope();
  container.bind<WebRetrievalRetentionMaintenanceTask>(CoreTypes.WebRetrievalRetentionMaintenanceTask).to(WebRetrievalRetentionMaintenanceTask).inSingletonScope();
  container.bind<ToolExecutor>(CoreTypes.FunctionToolExecutor).to(FunctionToolExecutor).inSingletonScope();
  container.bind<DefaultToolExecutor>(CoreTypes.ToolExecutor).to(DefaultToolExecutor).inSingletonScope();
  container.bind<ModelService>(CoreTypes.ModelService).to(ModelServiceImpl).inSingletonScope();

  if (configService.getString('objectStorage.provider') === 'azure') {
    container.bind<AzureBlobStorageService>(AzureBlobStorageService).toSelf().inSingletonScope();
    container.bind<BlobStorageService>(CoreTypes.BlobStorageService).toService(AzureBlobStorageService);
    container.bind<ObjectStorageLifecycleService>(CoreTypes.ObjectStorageLifecycleService).toService(AzureBlobStorageService);
  } else if (configService.getString('objectStorage.provider') === 'filesystem') {
    container.bind<FilesystemBlobStorageService>(FilesystemBlobStorageService).toSelf().inSingletonScope();
    container.bind<BlobStorageService>(CoreTypes.BlobStorageService).toService(FilesystemBlobStorageService);
    container.bind<ObjectStorageLifecycleService>(CoreTypes.ObjectStorageLifecycleService).toService(FilesystemBlobStorageService);
    container.bind<SignedBlobContentService>(CoreTypes.SignedBlobContentService).toService(FilesystemBlobStorageService);
  }

  container.bind<FileShareService>(CoreTypes.FileShareService).to(AzureFileShareService).inSingletonScope();
  container.bind<AzureContainerInstanceService>(CoreTypes.AzureContainerInstanceService).to(AzureContainerInstanceService).inSingletonScope();
  container.bind<RuntimeOutputPublisher>(CoreTypes.RuntimeOutputPublisher).to(RuntimeOutputPublisherImpl).inSingletonScope();
  container.bind<DockerRuntimeExecutor>(CoreTypes.DockerRuntimeExecutor).to(DockerRuntimeExecutor).inSingletonScope();
  container.bind<ACIRuntimeExecutor>(CoreTypes.ACIRuntimeExecutor).to(ACIRuntimeExecutor).inSingletonScope();
  container.bind<RuntimeExecutorService>(CoreTypes.RuntimeExecutorService).to(RuntimeExecutorService).inSingletonScope();
  container.bind<GithubService>(CoreTypes.GithubService).to(GithubService).inSingletonScope();
  container.bind<MemoryToolService>(CoreTypes.MemoryToolService).to(MemoryToolService).inSingletonScope();
  container.bind<ConversationRecallToolService>(CoreTypes.ConversationRecallToolService).to(ConversationRecallToolService).inSingletonScope();
  container.bind<ApprovalDemoToolService>(CoreTypes.ApprovalDemoToolService).to(ApprovalDemoToolService).inSingletonScope();
  container.bind<FirecrawlService>(CoreTypes.FirecrawlService).to(FirecrawlService).inSingletonScope();
  container.bind<Neo4jService>(CoreTypes.Neo4jService).to(Neo4jService).inSingletonScope();
  container.bind<KnowledgeBaseToolService>(CoreTypes.KnowledgeBaseToolService).to(KnowledgeBaseToolService).inSingletonScope();
  container.bind<KnowledgeGraphToolService>(CoreTypes.KnowledgeGraphToolService).to(KnowledgeGraphToolService).inSingletonScope();
  container.bind<ImageGenerationToolService>(CoreTypes.ImageGenerationToolService).to(ImageGenerationToolService).inSingletonScope();
  container.bind<FileService>(CoreTypes.FileService).to(FileServiceImpl).inSingletonScope();
  container.bind<GoogleRealtimeProvider>(CoreTypes.GoogleRealtimeSpeechService).to(GoogleRealtimeProvider).inSingletonScope();
  container.bind<ToolInvocationCoordinator>(CoreTypes.ToolInvocationCoordinator).to(ToolInvocationCoordinator).inSingletonScope();
  container.bind<LocalAgentToolService>(CoreTypes.LocalAgentToolService).to(LocalAgentToolService).inSingletonScope();
  container.bind<ConnectedDeviceToolService>(CoreTypes.ConnectedDeviceToolService).to(ConnectedDeviceToolService).inSingletonScope();
  container.bind(SharedTypes.ConnectedDeviceActionsService).toService(CoreTypes.LocalAgentToolService);
  container
    .bind(SharedTypes.ConnectedDeviceRuntimeCatalogService)
    .to(InMemoryConnectedDeviceRuntimeCatalogService)
    .inSingletonScope();
  container.bind<VideoGenerationToolService>(CoreTypes.VideoGenerationToolService).to(VideoGenerationToolService).inSingletonScope();
  container.bind<TwitterToolService>(CoreTypes.TwitterToolService).to(TwitterToolService).inSingletonScope();
  container.bind<SpotifyToolService>(CoreTypes.SpotifyToolService).to(SpotifyToolService).inSingletonScope();
  container.bind<IntegrationToolService>(CoreTypes.IntegrationToolService).to(IntegrationToolService).inSingletonScope();
  container.bind<WorkspaceToolService>(CoreTypes.WorkspaceToolService).to(WorkspaceToolService).inSingletonScope();
  container.bind<WorkspaceGuiToolService>(CoreTypes.WorkspaceGuiToolService).to(WorkspaceGuiToolService).inSingletonScope();
  container.bind<PuppeteerToolService>(CoreTypes.PuppeteerToolService).to(PuppeteerToolService).inSingletonScope();

  if (configService.getBoolean("cache.redis.enabled")) {
    container.bind<VncPasswordCache>(CoreTypes.VncPasswordCache).to(VncPasswordCacheRedis).inSingletonScope();
  } else {
    container.bind<VncPasswordCache>(CoreTypes.VncPasswordCache).to(VncPasswordCacheInMemory).inSingletonScope();
  }

  container.bind<OutlookTool>(CoreTypes.ToolSymbol).to(OutlookTool).inSingletonScope();
  container.bind<OneDriveTool>(CoreTypes.ToolSymbol).to(OneDriveTool).inSingletonScope();
  container.bind<MicrosoftCalendarTool>(CoreTypes.ToolSymbol).to(MicrosoftCalendarTool).inSingletonScope();
  container.bind<GoogleCalendarTool>(CoreTypes.ToolSymbol).to(GoogleCalendarTool).inSingletonScope();
  container.bind<GmailTool>(CoreTypes.ToolSymbol).to(GmailTool).inSingletonScope();
  container.bind<GoogleDriveTool>(CoreTypes.ToolSymbol).to(GoogleDriveTool).inSingletonScope();
  container.bind<GithubTool>(CoreTypes.ToolSymbol).to(GithubTool).inSingletonScope();
  container.bind<YoutubeTool>(CoreTypes.ToolSymbol).to(YoutubeTool).inSingletonScope();
  container.bind<FirecrawlTool>(CoreTypes.ToolSymbol).to(FirecrawlTool).inSingletonScope();
  container.bind<ApprovalDemoTool>(CoreTypes.ToolSymbol).to(ApprovalDemoTool).inSingletonScope();
  container.bind<ImageGenerationTool>(CoreTypes.ToolSymbol).to(ImageGenerationTool).inSingletonScope();
  container.bind<ImageEditingTool>(CoreTypes.ToolSymbol).to(ImageEditingTool).inSingletonScope();
  container.bind<KnowledgeBaseTool>(CoreTypes.ToolSymbol).to(KnowledgeBaseTool).inSingletonScope();
  container.bind<KnowledgeGraphTool>(CoreTypes.ToolSymbol).to(KnowledgeGraphTool).inSingletonScope();
  container.bind<NewsTool>(CoreTypes.ToolSymbol).to(NewsTool).inSingletonScope();
  container.bind<PerplexitySearchTool>(CoreTypes.ToolSymbol).to(PerplexitySearchTool).inSingletonScope();
  container.bind<TavilySearchTool>(CoreTypes.ToolSymbol).to(TavilySearchTool).inSingletonScope();
  container.bind<WebTool>(CoreTypes.ToolSymbol).to(WebTool).inSingletonScope();
  container.bind<MemoryTool>(CoreTypes.ToolSymbol).to(MemoryTool).inSingletonScope();
  container.bind<ConversationRecallTool>(CoreTypes.ToolSymbol).to(ConversationRecallTool).inSingletonScope();
  container.bind<RuntimeExecutorTool>(CoreTypes.ToolSymbol).to(RuntimeExecutorTool).inSingletonScope();
  container.bind<WeatherTool>(CoreTypes.ToolSymbol).to(WeatherTool).inSingletonScope();
  container.bind<PuppeteerTool>(CoreTypes.ToolSymbol).to(PuppeteerTool).inSingletonScope();
  container.bind<LocalAgentTool>(CoreTypes.ToolSymbol).to(LocalAgentTool).inSingletonScope();
  container.bind<ConnectedDeviceTool>(CoreTypes.ToolSymbol).to(ConnectedDeviceTool).inSingletonScope();
  container.bind<ScheduledTaskTool>(CoreTypes.ToolSymbol).to(ScheduledTaskTool).inSingletonScope();
  container.bind<McpTool>(CoreTypes.ToolSymbol).to(McpTool).inSingletonScope();
  container.bind<MusicGenerationTool>(CoreTypes.ToolSymbol).to(MusicGenerationTool).inSingletonScope();
  container.bind<VideoGenerationTool>(CoreTypes.ToolSymbol).to(VideoGenerationTool).inSingletonScope();
  container.bind<TwitterTool>(CoreTypes.ToolSymbol).to(TwitterTool).inSingletonScope();
  container.bind<SpotifyTool>(CoreTypes.ToolSymbol).to(SpotifyTool).inSingletonScope();
  container.bind<IntegrationsTool>(CoreTypes.ToolSymbol).to(IntegrationsTool).inSingletonScope();
  container.bind<WorkspaceTool>(CoreTypes.ToolSymbol).to(WorkspaceTool).inSingletonScope();
  // Resolve approval storage on invocation: its policy service depends on the tool registry.
  container.bind<RunToolResultTool>(CoreTypes.ToolSymbol).toDynamicValue(context => new RunToolResultTool(
    (...args) => context.get<RunApprovalService>(CoreTypes.RunApprovalService).getOwnedToolResultForDelivery(...args),
    (...args) => context.get<RunApprovalService>(CoreTypes.RunApprovalService).listOwnedToolResults(...args),
  )).inSingletonScope();
  container.bind<WorkspaceGuiTool>(CoreTypes.ToolSymbol).to(WorkspaceGuiTool).inSingletonScope();
  container.bind<ToolRegistry>(CoreTypes.ToolRegistry).to(ToolRegistry).inSingletonScope();
  container.bind(CoreTypes.ToolAvailabilityService).toService(CoreTypes.ToolRegistry);
  container.bind<ToolProcessor>(CoreTypes.ToolProcessor).to(ToolProcessor).inSingletonScope();

  // Embedding Service
  container.bind<EmbeddingModelProvider>(CoreTypes.EmbeddingModelProvider).to(OpenAIEmbeddingService).inSingletonScope();
  container.bind<EmbeddingModelProvider>(CoreTypes.EmbeddingModelProvider).to(CohereEmbeddingService).inSingletonScope();
  container.bind<EmbeddingModelProvider>(CoreTypes.EmbeddingModelProvider).toDynamicValue(() => new GoogleAIEmbeddingService(configService)).inSingletonScope();
  if (configService.getOptionalBoolean('ai.embeddings.providers.vertex.enabled')) {
    container.bind<EmbeddingModelProvider>(CoreTypes.EmbeddingModelProvider).toDynamicValue(() => new GoogleAIEmbeddingService(configService, 'vertex')).inSingletonScope();
  }

  container.bind<EmbeddingProviderRegistry>(CoreTypes.EmbeddingServiceRegistry).to(EmbeddingProviderRegistryImpl).inSingletonScope();

  // Mappers
  container.bind<OpenAIChatMessageMapper>(CoreTypes.OpenAIChatMessageMapper).to(OpenAIChatMessageMapper).inSingletonScope();
  container.bind<ClaudeChatMessageMapper>(CoreTypes.AnthropicChatMessageMapper).to(ClaudeChatMessageMapper).inSingletonScope();
  container.bind<GeminiChatMessageMapper>(CoreTypes.GeminiChatMessageMapper).to(GeminiChatMessageMapper).inSingletonScope();
  container.bind<BasicChatMessageMapper>(CoreTypes.BasicChatMessageMapper).to(BasicChatMessageMapper).inSingletonScope();
  container.bind<GroqChatMessageMapper>(CoreTypes.GroqChatMessageMapper).to(GroqChatMessageMapper).inSingletonScope();
  container.bind<ChatCompletionMessageMapper>(CoreTypes.ChatCompletionMessageMapper).to(ChatCompletionMessageMapper).inSingletonScope();
  container.bind<OpenAIResponsesApiMessageMapper>(CoreTypes.OpenAIResponsesApiMessageMapper).to(OpenAIResponsesApiMessageMapper).inSingletonScope();

  // Factories
  container.bind<string>(CoreTypes.ImageGenerationDefaultModel).toDynamicValue(context =>
    context.get<ConfigService>(CoreTypes.ConfigService).getOptionalString('ai.images.defaultModel') ?? 'openai/gpt-image-2.5-flare');
  container.bind<ImageGenerationProviderFactory>(CoreTypes.ImageGenerationProviderFactory).to(ImageGenerationProviderFactoryImpl).inSingletonScope();
  container.bind<VideoGenerationProviderFactory>(CoreTypes.VideoGenerationProviderFactory).to(VideoGenerationProviderFactoryImpl).inSingletonScope();

  // App Services
  container.bind(CoreTypes.VoiceMediaWorkerDirectory).to(VoiceMediaWorkerDirectory).inSingletonScope();
  for (const model of OPENAI_LIVE_MODELS) {
    container.bind(CoreTypes.LiveVoiceProvider).toDynamicValue(context => new OpenAILiveMediaProvider(
      context.get(CoreTypes.ConfigService), context.get(CoreTypes.VoiceMediaWorkerDirectory), model
    )).inSingletonScope();
  }
  container.bind(CoreTypes.LiveVoiceProvider).to(AzureLiveProvider).inSingletonScope();
  container.bind(CoreTypes.LiveVoiceProvider).to(FamiliarLiveProvider).inSingletonScope();
  container.bind(CoreTypes.LiveVoiceProvider).toDynamicValue(context => new MetaLiveProvider(
    context.get(CoreTypes.ConfigService), context.get(CoreTypes.VoiceMediaWorkerDirectory)
  )).inSingletonScope();
  for (const model of GOOGLE_LIVE_MODELS) {
    container.bind(CoreTypes.LiveVoiceProvider).toDynamicValue(context => new GoogleLiveProvider(
      context.get(CoreTypes.ConfigService), context.get(CoreTypes.VoiceMediaWorkerDirectory), model
    )).inSingletonScope();
  }
  container.bind(CoreTypes.VoiceClipRepository).toDynamicValue(context => new KnexVoiceClipRepository(
    context.get(CoreTypes.KnexClient), context.get(CoreTypes.MediaReferenceRecorder))).inSingletonScope();
  container.bind(CoreTypes.VoiceTextPolicy).to(OpenAILiveTextPolicy).inSingletonScope();
  container.bind(CoreTypes.CompanionModel).to(CompanionModelAdapter).inSingletonScope();
  container.bind(CoreTypes.VoiceModelCatalogService).to(VoiceModelCatalogService).inSingletonScope();
  container.bind(CoreTypes.ToolSelectionCatalog).to(RegisteredToolSelectionCatalog).inSingletonScope();
  container.bind(CoreTypes.VoiceToolSelection).to(VoiceToolSelection).inSingletonScope();
  container.bind(CoreTypes.VoiceSessionRepository).to(KnexVoiceSessionRepository).inSingletonScope();
  container.bind(CoreTypes.VoiceRunGuard).to(VoiceRunGuardImpl).inSingletonScope();
  container.bind(CoreTypes.VoiceToolOperationRepository).to(KnexVoiceToolOperationRepository).inSingletonScope();
  container.bind(CoreTypes.VoiceToolOperationService).to(VoiceToolOperationServiceImpl).inSingletonScope();
  container.bind(CoreTypes.VoiceMaintenanceService).to(VoiceMaintenanceService).inSingletonScope();
  container.bind(CoreTypes.VoiceMaintenanceTask).to(VoiceMaintenanceTask).inSingletonScope();
  container.bind(CoreTypes.VoiceContextService).to(VoiceContextService).inSingletonScope();
  container.bind(CoreTypes.VoiceInputService).to(VoiceInputService).inSingletonScope();
  container.bind(CoreTypes.VoiceTranscriptService).to(VoiceTranscriptService).inSingletonScope();
  container.bind(CoreTypes.VoiceRecordingService).to(GaiaVoiceRecordingService).inSingletonScope();
  container.bind(CoreTypes.VoiceRunAdmission).toService(CoreTypes.RunAppService);
  container.bind(CoreTypes.VoiceTaskDispatchRepository).to(KnexVoiceTaskDispatchRepository).inSingletonScope();
  container.bind(CoreTypes.VoiceTaskDispatchService).to(VoiceTaskDispatchService).inSingletonScope();
  container.bind(CoreTypes.VoiceTaskIntentResolver).to(VoiceTaskIntentResolver).inSingletonScope();
  container.bind(CoreTypes.VoiceTaskResultDelivery).to(VoiceTaskResultDelivery).inSingletonScope();
  container.bind(CoreTypes.VoiceReviewDecisionService).to(VoiceReviewDecisionService).inSingletonScope();
  container.bind(CoreTypes.VoiceReviewPreparation).to(VoiceReviewPreparation).inSingletonScope();
  container.bind(CoreTypes.VoiceDelegationCoordinator).to(VoiceDelegationCoordinator).inSingletonScope();
  container.bind(CoreTypes.VoiceSessionAppService).to(VoiceSessionAppService).inSingletonScope();
  container.bind(CoreTypes.VoiceCompanionService).to(VoiceCompanionService).inSingletonScope();
  container.bind(CompanionPersonality).toSelf().inSingletonScope();
  container.bind(CompanionDecisions).toSelf().inSingletonScope();
  container.bind(RunCompanionService).toSelf().inSingletonScope();
  container.bind(CoreTypes.CompanionDirector).to(CompanionDirector).inSingletonScope();
  container.bind(CoreTypes.VoiceRecordingExportService).to(VoiceRecordingExportService).inSingletonScope();
  container.bind<() => VoiceSessionAppService>(CoreTypes.VoiceSessionAppServiceFactory)
    .toFactory(context => () => context.get<VoiceSessionAppService>(CoreTypes.VoiceSessionAppService));
  container.bind(CoreTypes.VoiceSessionRouter).to(VoiceSessionRouter).inTransientScope();
  container.bind<VoiceAppService>(CoreTypes.VoiceAppService).to(VoiceAppServiceImpl).inSingletonScope();
  container.bind<RealtimeConversationContextService>(CoreTypes.RealtimeConversationContextService).to(RealtimeConversationContextServiceImpl).inSingletonScope();
  container.bind<RealtimeWorkingContextRegistry>(CoreTypes.RealtimeWorkingContextRegistry).to(RealtimeWorkingContextRegistry).inSingletonScope();
  container.bind<SpeechAppService>(CoreTypes.SpeechAppService).to(SpeechAppServiceImpl).inSingletonScope();
  container.bind<TranscriptionAppService>(CoreTypes.TranscriptionAppService).to(TranscriptionAppService).inSingletonScope();
  container.bind<LiveTranscriptionAppService>(CoreTypes.LiveTranscriptionAppService).to(LiveTranscriptionAppService).inSingletonScope();
  container.bind<LiveTranscriptionProvider>(CoreTypes.LiveTranscriptionProvider).to(OpenAILiveTranscriptionProvider).inSingletonScope();
  container.bind<LiveTranscriptionProvider>(CoreTypes.LiveTranscriptionProvider).to(GoogleLiveTranscriptionProvider).inSingletonScope();
  container.bind<SpeechToTextProvider>(CoreTypes.SpeechToTextProvider).to(GoogleSpeechToTextProvider).inSingletonScope();
  if (configService.getOptionalBoolean('ai.speech.providers.vertex.enabled')) {
    container.bind<LiveTranscriptionProvider>(CoreTypes.LiveTranscriptionProvider).to(VertexLiveTranscriptionProvider).inSingletonScope();
    container.bind<SpeechToTextProvider>(CoreTypes.SpeechToTextProvider).to(VertexSpeechToTextProvider).inSingletonScope();
    container.bind<TextToSpeechProvider>(CoreTypes.TextToSpeechProvider).to(VertexTextToSpeechProvider).inSingletonScope();
    container.bind<RealtimeProvider>(CoreTypes.RealtimeProvider).to(VertexRealtimeProvider).inSingletonScope();
    container.bind<RealtimeTranslationProvider>(CoreTypes.RealtimeTranslationProvider).to(VertexRealtimeTranslationProvider).inSingletonScope();
  }

  if (configService.getOptionalBoolean('ai.speech.providers.minimax.enabled')) {
    container.bind<SpeechToTextProvider>(CoreTypes.SpeechToTextProvider)
      .to(MiniMaxSpeechToTextProvider)
      .inSingletonScope();
    container.bind<TextToSpeechProvider>(CoreTypes.TextToSpeechProvider)
      .to(MiniMaxTextToSpeechProvider)
      .inSingletonScope();
    container.bind<SpeechCloningProvider>(CoreTypes.SpeechCloningProvider)
      .to(MiniMaxCloningProvider)
      .inSingletonScope();
  }

  if (configService.getOptionalBoolean('ai.speech.providers.empero.enabled')) {
    container.bind<TextToSpeechProvider>(CoreTypes.TextToSpeechProvider).to(EmperoTextToSpeechProvider).inSingletonScope();
  }
  if (configService.getOptionalBoolean('ai.speech.providers.togetherai.enabled')) {
    container.bind<SpeechToTextProvider>(CoreTypes.SpeechToTextProvider).to(TogetherSpeechToTextProvider).inSingletonScope();
    container.bind<TextToSpeechProvider>(CoreTypes.TextToSpeechProvider).to(TogetherTextToSpeechProvider).inSingletonScope();
  }
  container.bind<SpeechToTextProvider>(CoreTypes.SpeechToTextProvider).to(MetaSpeechToTextProvider).inSingletonScope();
  container.bind<LiveTranscriptionProvider>(CoreTypes.LiveTranscriptionProvider).to(MetaLiveTranscriptionProvider).inSingletonScope();
  container.bind<AssistantAppService>(CoreTypes.AssistantAppService).to(AssistantAppServiceImpl).inSingletonScope();
  container.bind<ConversationAppService>(CoreTypes.ConversationAppService).to(ConversationAppServiceImpl).inSingletonScope();
  container.bind<InstructionResolver>(CoreTypes.InstructionResolver).to(InstructionResolverImpl).inSingletonScope();
  container.bind<EmbeddingAppService>(CoreTypes.EmbeddingAppService).to(EmbeddingAppServiceImpl).inSingletonScope();
  container.bind(CoreTypes.KnowledgeDocumentRepository).to(KnexKnowledgeDocumentRepository).inSingletonScope();
  container.bind(CoreTypes.KnowledgeDocumentService).to(KnowledgeDocumentService).inSingletonScope();
  container.bind(CoreTypes.KnowledgeDocumentWorker).to(KnowledgeDocumentWorker).inSingletonScope();
  container.bind(CoreTypes.DocumentEmbeddingPreparation).to(DocumentEmbeddingPreparation).inSingletonScope();
  container.bind(CoreTypes.LocalDocumentExtractor).to(LocalDocumentExtractor).inSingletonScope();
  container.bind(CoreTypes.AzureDocumentExtractor).to(AzureDocumentExtractor).inSingletonScope();
  container.bind(CoreTypes.KnowledgeDocumentsController).to(KnowledgeDocumentsController).inSingletonScope();
  container.bind<ModelAppService>(CoreTypes.ModelAppService).to(ModelAppServiceImpl).inSingletonScope();
  container.bind(MemoryActionService).toSelf().inSingletonScope();
  container.bind(CoreTypes.IdentityRepository).to(KnexIdentityRepository).inSingletonScope();
  container.bind(IdentityRouter).toSelf();
  container.bind(NamedIdentityRouter).toSelf();
  container.bind(AdaptiveIdentityService).toSelf().inSingletonScope();
  container.bind(CoreTypes.CognitiveMemoryStore).to(KnexCognitiveMemoryStore).inSingletonScope();
  container.bind<MemoryAppService>(CoreTypes.MemoryAppService).to(MemoryAppServiceImpl).inSingletonScope();
  container.bind<ImageAppService>(CoreTypes.ImageAppService).to(ImageAppServiceImpl).inSingletonScope();
  container.bind<MediaAppService>(CoreTypes.MediaAppService).to(MediaAppServiceImpl).inSingletonScope();
  container.bind<MessageAppService>(CoreTypes.MessageAppService).to(MessageAppServiceImpl).inSingletonScope();
  container.bind<PromptsAppService>(CoreTypes.PromptsAppService).to(PromptsAppServiceImpl).inSingletonScope();
  container.bind<VideoAppService>(CoreTypes.VideoAppService).to(VideoAppServiceImpl).inSingletonScope();
  container.bind<VideoGenerationRequestService>(CoreTypes.VideoGenerationRequestService).to(VideoGenerationRequestService).inSingletonScope();
  container.bind<RunAppService>(CoreTypes.RunAppService).to(RunAppServiceImpl).inSingletonScope();
  container.bind(CoreTypes.ToolSelectionCatalogFactory).toConstantValue(() => container.get(CoreTypes.ToolSelectionCatalog));
  container.bind(CoreTypes.ModelServiceFactory).toConstantValue(() => container.get<ModelService>(CoreTypes.ModelService));
  container.bind(CoreTypes.AgentTeamRepository).to(KnexAgentTeamRepository).inSingletonScope();
  container.bind(CoreTypes.AgentTeamAppService).to(AgentTeamAppService).inSingletonScope();
  container.bind<SubagentRepository>(CoreTypes.SubagentRepository).to(KnexSubagentRepository).inSingletonScope();
  container.bind(CoreTypes.SubagentProgressRepository).to(KnexSubagentProgressRepository).inSingletonScope();
  container.bind(CoreTypes.SubagentProgressService).to(SubagentProgressService).inSingletonScope();
  container.bind(AgentTeamsController).toSelf();
  container.bind(AgentTeamsRouter).toSelf();
  container.bind(SubagentsController).toSelf();
  container.bind(CoreTypes.SubagentsController).to(SubagentsController);
  container.bind(CoreTypes.SubagentsRouter).to(SubagentsRouter);
  container.bind(CoreTypes.SubagentAppService).to(SubagentAppService).inSingletonScope();
  container.bind(CoreTypes.SubagentActivityReader).to(SubagentActivityReader).inSingletonScope();
  container.bind(CoreTypes.SubagentPolicyResolver).to(SubagentPolicyResolver).inSingletonScope();
  container.bind(CoreTypes.SubagentPromptTemplates).toConstantValue(getBundledSubagentPromptTemplates());
  container.bind(CoreTypes.SubagentDispatchService).to(SubagentDispatchService).inSingletonScope();
  container.bind(CoreTypes.SubagentRunCoordinator).to(SubagentRunCoordinatorImpl).inSingletonScope();
  container.bind<SubagentRunAdmission>(CoreTypes.SubagentRunAdmission).toDynamicValue(() => ({
    prepare: lease => (container.get<RunAppService>(CoreTypes.RunAppService) as RunAppServiceImpl).prepareSubagentRun(lease),
    dispatch: async input => {
      await container.get<RunOrchestrator>(CoreTypes.RunOrchestrator).dispatchRun(input);
    },
    cancel: async (runId, userId) => {
      await container.get<RunAppService>(CoreTypes.RunAppService).cancelRun(runId, userId);
    },
    reject: async (runId, error) => {
      const engine = container.get<RunEngine>(CoreTypes.RunEngine);

      if (!engine.failRunBeforeStart) throw error;

      await engine.failRunBeforeStart(runId, error);
    },
  })).inSingletonScope();
  container.bind(CoreTypes.ToolSymbol).to(AgentTeamTool).inSingletonScope();
  container.bind<SubagentTool>(CoreTypes.ToolSymbol).to(SubagentTool).inSingletonScope();
  container.bind<SubagentReportTool>(CoreTypes.ToolSymbol).to(SubagentReportTool).inSingletonScope();

  container.bind<RunRetentionService>(CoreTypes.RunRetentionService).to(RunRetentionServiceImpl).inSingletonScope();
  container.bind<RunRetentionMaintenanceTask>(CoreTypes.RunRetentionMaintenanceTask).to(RunRetentionMaintenanceTask).inSingletonScope();
  container.bind<MediaDeletionMaintenanceTask>(CoreTypes.MediaDeletionMaintenanceTask).to(MediaDeletionMaintenanceTask).inSingletonScope();
  container.bind<RuntimeResourceCleanupMaintenanceTask>(CoreTypes.RuntimeResourceCleanupMaintenanceTask).to(RuntimeResourceCleanupMaintenanceTask).inSingletonScope();
  container.bind<MediaOrphanCleanupMaintenanceTask>(CoreTypes.MediaOrphanCleanupMaintenanceTask).to(MediaOrphanCleanupMaintenanceTask).inSingletonScope();
  container.bind<TaskScheduleService>(CoreTypes.TaskScheduleService).to(TaskScheduleService).inSingletonScope();

  if (persistentRuns) {
    container.bind<ScheduledTaskWakeupScheduler>(CoreTypes.ScheduledTaskWakeupScheduler).to(BullMQScheduledTaskWakeupScheduler).inSingletonScope();
  } else {
    container.bind<ScheduledTaskWakeupScheduler>(CoreTypes.ScheduledTaskWakeupScheduler).to(InMemoryScheduledTaskWakeupScheduler).inSingletonScope();
  }

  container.bind<ScheduledTaskWakeupService>(CoreTypes.ScheduledTaskWakeupService).to(ScheduledTaskWakeupService).inSingletonScope();
  container.bind<TaskDefinitionService>(CoreTypes.TaskDefinitionService).to(TaskDefinitionServiceImpl).inSingletonScope();
  container.bind<ScheduledTaskConversationRoutingService>(CoreTypes.ScheduledTaskConversationRoutingService).to(ScheduledTaskConversationRoutingService).inSingletonScope();
  container.bind<ScheduledTaskDeliveryRouter>(CoreTypes.ScheduledTaskDeliveryRouter).to(ScheduledTaskDeliveryRouter).inSingletonScope();
  container.bind<ScheduledRunDispatchService>(CoreTypes.ScheduledRunDispatchService).to(ScheduledRunDispatchService).inSingletonScope();
  container.bind<ScheduledTaskProcessor>(CoreTypes.ScheduledTaskProcessor).to(ScheduledTaskProcessor).inSingletonScope();
  container.bind<ScheduledTaskWorkerService>(CoreTypes.ScheduledTaskWorkerService).to(ScheduledTaskWorkerService).inSingletonScope();
  container.bind<ScheduledTaskLiveDeliveryService>(CoreTypes.ScheduledTaskLiveDeliveryService).to(NoopScheduledTaskLiveDeliveryService).inSingletonScope();
  container.bind<ScheduledTaskRunLifecycleService>(CoreTypes.ScheduledTaskRunLifecycleService).to(ScheduledTaskRunLifecycleServiceImpl).inSingletonScope();
  container.bind<ScheduledTaskRetentionService>(CoreTypes.ScheduledTaskRetentionService).to(ScheduledTaskRetentionService).inSingletonScope();
  container.bind<ScheduledTaskRetentionMaintenanceTask>(CoreTypes.ScheduledTaskRetentionMaintenanceTask).to(ScheduledTaskRetentionMaintenanceTask).inSingletonScope();

  // Transformers
  container.bind<DefaultChatMessageTransformer>(CoreTypes.ChatMessageTransformer).to(DefaultChatMessageTransformer).inSingletonScope();
  container.bind<GeminiChatMessageTransformer>(CoreTypes.GeminiChatMessageTransformer).to(GeminiChatMessageTransformer).inSingletonScope();
  container.bind<ClaudeChatMessageTransformer>(CoreTypes.ClaudeChatMessageTransformer).to(ClaudeChatMessageTransformer).inSingletonScope();

  container.bind<VoiceService>(CoreTypes.VoiceService).to(VoiceServiceImpl).inSingletonScope();

  container.bind<TextToSpeechProvider>(CoreTypes.TextToSpeechProvider)
    .to(AzureTextToSpeechProvider)
    .inSingletonScope();
  container.bind<TextToSpeechProvider>(CoreTypes.TextToSpeechProvider)
    .to(GoogleTextToSpeechProvider)
    .inSingletonScope();
  container.bind<TextToSpeechProvider>(CoreTypes.TextToSpeechProvider)
    .to(OpenAITextToSpeechProvider)
    .inSingletonScope();
  container.bind<TextToSpeechProvider>(CoreTypes.TextToSpeechProvider)
    .to(ElevenLabsTextToSpeechProvider)
    .inSingletonScope();
  container.bind<TextToSpeechProvider>(CoreTypes.TextToSpeechProvider)
    .to(AmazonTextToSpeechProvider)
    .inSingletonScope();
  container.bind<TextToSpeechProvider>(CoreTypes.TextToSpeechProvider)
    .to(DeepgramTextToSpeechProvider)
    .inSingletonScope();

  // STT services
  container.bind<SpeechToTextProvider>(CoreTypes.SpeechToTextProvider)
    .to(AzureSpeechToTextProvider)
    .inSingletonScope();

  container.bind<SpeechToTextProvider>(CoreTypes.SpeechToTextProvider)
    .to(GroqSpeechToTextProvider)
    .inSingletonScope();

  container.bind<SpeechToTextProvider>(CoreTypes.SpeechToTextProvider)
    .to(OpenAISpeechToTextProvider)
    .inSingletonScope();

  container.bind<SpeechToTextProvider>(CoreTypes.SpeechToTextProvider)
    .to(ElevenLabsSpeechToTextProvider)
    .inSingletonScope();

  if (configService.getOptionalBoolean('ai.speech.providers.cohere.enabled')) {
    container.bind<SpeechToTextProvider>(CoreTypes.SpeechToTextProvider)
      .to(CohereSpeechToTextProvider)
      .inSingletonScope();
  }

  container.bind<SpeechCloningProvider>(CoreTypes.SpeechCloningProvider)
    .to(ElevenLabsCloningProvider)
    .inSingletonScope();

  container.bind<RealtimeProvider>(CoreTypes.RealtimeProvider)
    .to(AzureRealtimeProvider)
    .inSingletonScope();

  container.bind<RealtimeProvider>(CoreTypes.RealtimeProvider)
    .to(OpenAIRealtimeProvider)
    .inSingletonScope();

  container.bind<RealtimeProvider>(CoreTypes.RealtimeProvider)
    .to(GoogleRealtimeProvider)
    .inSingletonScope();

  container.bind<RealtimeProvider>(CoreTypes.RealtimeProvider)
    .to(XAIRealtimeProvider)
    .inSingletonScope();

  container.bind<RealtimeTranslationProvider>(CoreTypes.RealtimeTranslationProvider)
    .to(OpenAIRealtimeTranslationProvider)
    .inSingletonScope();

  container.bind<RealtimeTranslationProvider>(CoreTypes.RealtimeTranslationProvider)
    .to(GoogleRealtimeTranslationProvider)
    .inSingletonScope();

  // Factories
  container.bind<SpeechProviderFactory>(CoreTypes.SpeechProviderFactory).to(SpeechProviderFactory).inSingletonScope();

  // Core persistence (DAOs)
  // Note: the Knex client itself is registered in the root composition layer.
  if (configService.getString('database.type') === 'pg' || configService.getString('database.type') === 'sqlite') {
    container.bind<ConversationParticipantStateDao>(CoreTypes.ConversationParticipantStateDao).to(KnexConversationParticipantStateDao).inSingletonScope();
    container.bind<MessageDao>(CoreTypes.MessageDao).to(KnexMessageDao).inSingletonScope();
    container.bind<ConversationDao>(CoreTypes.ConversationDao).to(KnexConversationDao).inSingletonScope();
    container.bind<MemoryDao>(CoreTypes.MemoryDao).to(KnexMemoryDao).inSingletonScope();
    container.bind<InstructionDao>(CoreTypes.InstructionDao).to(KnexInstructionDao).inSingletonScope();
    container.bind<EmbeddingsDao>(CoreTypes.EmbeddingDao).to(KnexEmbeddingsDao).inSingletonScope();
    container.bind<AssistantDao>(CoreTypes.AssistantDao).to(KnexAssistantDao).inSingletonScope();
    container.bind<MediaDao>(CoreTypes.MediaDao).to(KnexMediaDao).inSingletonScope();
    container.bind<PromptsDao>(CoreTypes.PromptsDao).to(KnexPromptsDao).inSingletonScope();
    container.bind<VoiceDao>(CoreTypes.VoiceDao).to(KnexVoiceDao).inSingletonScope();
    container.bind<RunDao>(CoreTypes.RunDao).to(KnexRunDao).inSingletonScope();
    container.bind<RunEventDao>(CoreTypes.RunEventDao).to(KnexRunEventDao).inSingletonScope();
    container.bind<RunExecutionSnapshotDao>(CoreTypes.RunExecutionSnapshotDao).to(KnexRunExecutionSnapshotDao).inSingletonScope();
    container.bind<RunApprovalDao>(CoreTypes.RunApprovalDao).to(KnexRunApprovalDao).inSingletonScope();
    container.bind<ToolInvocationDao>(CoreTypes.ToolInvocationDao).to(KnexToolInvocationDao).inSingletonScope();
    container.bind<RunRecoveryProjectionDao>(CoreTypes.RunRecoveryProjectionDao).to(KnexRunRecoveryProjectionDao).inSingletonScope();
    container.bind<RunProcessingLeaseDao>(CoreTypes.RunProcessingLeaseDao).to(KnexRunProcessingLeaseDao).inSingletonScope();
    container.bind<TaskDefinitionDao>(CoreTypes.TaskDefinitionDao).to(KnexTaskDefinitionDao).inSingletonScope();
    container.bind<TaskExecutionDao>(CoreTypes.TaskExecutionDao).to(KnexTaskExecutionDao).inSingletonScope();
    container.bind<TaskDeliveryAttemptDao>(CoreTypes.TaskDeliveryAttemptDao).to(KnexTaskDeliveryAttemptDao).inSingletonScope();
    container.bind<TaskProcessingLeaseDao>(CoreTypes.TaskProcessingLeaseDao).to(KnexTaskProcessingLeaseDao).inSingletonScope();
    container.bind<SecurityEventDao>(CoreTypes.SecurityEventDao).to(KnexSecurityEventDao).inSingletonScope();
  }

  // Repositories
  container.bind<ConversationParticipantStateRepository>(CoreTypes.ConversationParticipantStateRepository).to(ConversationParticipantStateRepositoryImpl).inSingletonScope();
  container.bind<MessageRepository>(CoreTypes.MessageRepository).to(MessageRepositoryImpl).inSingletonScope();
  container.bind<InteractiveStateRepository>(CoreTypes.InteractiveStateRepository).to(KnexInteractiveStateRepository).inSingletonScope();
  container.bind(InteractiveStateAppService).toSelf().inSingletonScope();
  container.bind(InteractiveStateController).toSelf().inTransientScope();
  container.bind<ConversationRepository>(CoreTypes.ConversationRepository).to(ConversationRepositoryImpl).inSingletonScope();
  container.bind<MemoryRepository>(CoreTypes.MemoryRepository).to(MemoryRepositoryImpl).inSingletonScope();
  container.bind<MemorySearchRepository>(CoreTypes.MemorySearchRepository).to(KnexMemorySearchRepository).inSingletonScope();
  container.bind<MemoryEmbeddingProjectionRepository>(CoreTypes.MemoryEmbeddingProjectionRepository).to(KnexMemoryEmbeddingProjectionRepository).inSingletonScope();
  container.bind<ConversationRecallMutationRecorder>(CoreTypes.ConversationRecallMutationRecorder).to(KnexConversationRecallMutationRecorder).inSingletonScope();
  container.bind<MediaReferenceRecorder>(CoreTypes.MediaReferenceRecorder).to(KnexMediaReferenceRecorder).inSingletonScope();
  container.bind<ConversationRecallPreferenceRepository>(CoreTypes.ConversationRecallPreferenceRepository).to(KnexConversationRecallPreferenceRepository).inSingletonScope();
  container.bind<ConversationRecallIndexRepository>(CoreTypes.ConversationRecallIndexRepository).to(KnexConversationRecallIndexRepository).inSingletonScope();
  container.bind<ConversationRecallSearchRepository>(CoreTypes.ConversationRecallSearchRepository).to(KnexConversationRecallSearchRepository).inSingletonScope();
  container.bind<ConversationRecallCanonicalRepository>(CoreTypes.ConversationRecallCanonicalRepository).to(KnexConversationRecallCanonicalRepository).inSingletonScope();
  container.bind<InstructionRepository>(CoreTypes.InstructionRepository).to(InstructionRepositoryImpl).inSingletonScope();
  container.bind<EmbeddingRepository>(CoreTypes.EmbeddingRepository).to(EmbeddingRepositoryImpl).inSingletonScope();
  container.bind<AssistantRepository>(CoreTypes.AssistantRepository).to(AssistantRepositoryImpl).inSingletonScope();
  container.bind<MediaRepository>(CoreTypes.MediaRepository).to(MediaRepositoryImpl).inSingletonScope();
  container.bind<PromptsRepository>(CoreTypes.PromptsRepository).to(PromptRepositoryImpl).inSingletonScope();
  container.bind<RunInspectionReader>(CoreTypes.RunInspectionReader).to(KnexRunInspectionReader).inSingletonScope();
  container.bind(RunInspectionService).toSelf().inSingletonScope();
  container.bind<RunWorkReader>(CoreTypes.RunWorkReader).to(KnexRunWorkReader).inSingletonScope();
  container.bind<RunRepository>(CoreTypes.RunRepository).to(RunRepositoryImpl).inSingletonScope();
  container.bind<VoiceRepository>(CoreTypes.VoiceRepository).to(VoiceRepositoryImpl).inSingletonScope();
  container.bind<RunEventRepository>(CoreTypes.RunEventRepository).to(RunEventRepositoryImpl).inSingletonScope();
  container.bind<RunExecutionSnapshotRepository>(CoreTypes.RunExecutionSnapshotRepository).to(RunExecutionSnapshotRepositoryImpl).inSingletonScope();
  container.bind(CoreTypes.RunContinuationRepository).to(KnexRunContinuationRepository).inSingletonScope();
  container.bind(CoreTypes.RunMediaArchiveRepository).to(KnexRunMediaArchiveRepository).inSingletonScope();
  container.bind(CoreTypes.MediaPageService).to(PdfMediaPageService).inSingletonScope();
  container.bind(CoreTypes.RunExecutionPolicyRepository).to(KnexRunExecutionPolicyRepository).inSingletonScope();
  container.bind(RunSteeringSource).toConstantValue(new RunSteeringSource(steeringUserMessage));
  container.bind(CoreTypes.RunExecutionSessionFactory).to(RunExecutionSessionFactoryImpl).inSingletonScope();
  container.bind<RunApprovalRepository>(CoreTypes.RunApprovalRepository).to(RunApprovalRepositoryImpl).inSingletonScope();
  container.bind<ToolInvocationRepository>(CoreTypes.ToolInvocationRepository).to(ToolInvocationRepositoryImpl).inSingletonScope();
  container.bind<RunApprovalService>(CoreTypes.RunApprovalService).to(DefaultRunApprovalService).inSingletonScope();
  container.bind<RunToolInvocationLifecycle>(CoreTypes.RunToolInvocationLifecycle).to(RunToolInvocationLifecycleImpl).inSingletonScope();
  container.bind<RunApprovalContinuationProtector>(CoreTypes.RunApprovalContinuationProtector).to(AesGcmRunApprovalContinuationProtector).inSingletonScope();
  container.bind<ToolInvocationService>(CoreTypes.ToolInvocationService).to(DefaultToolInvocationService).inSingletonScope();
  container.bind<RunRecoveryProjectionRepository>(CoreTypes.RunRecoveryProjectionRepository).to(RunRecoveryProjectionRepositoryImpl).inSingletonScope();
  container.bind<RunProcessingLeaseRepository>(CoreTypes.RunProcessingLeaseRepository).to(RunProcessingLeaseRepositoryImpl).inSingletonScope();
  container.bind<TaskDefinitionRepository>(CoreTypes.TaskDefinitionRepository).to(TaskDefinitionRepositoryImpl).inSingletonScope();
  container.bind<TaskExecutionRepository>(CoreTypes.TaskExecutionRepository).to(TaskExecutionRepositoryImpl).inSingletonScope();
  container.bind<TaskDeliveryAttemptRepository>(CoreTypes.TaskDeliveryAttemptRepository).to(TaskDeliveryAttemptRepositoryImpl).inSingletonScope();
  container.bind<TaskProcessingLeaseRepository>(CoreTypes.TaskProcessingLeaseRepository).to(TaskProcessingLeaseRepositoryImpl).inSingletonScope();
  container.bind<SecurityEventRepository>(CoreTypes.SecurityEventRepository).to(SecurityEventRepositoryImpl).inSingletonScope();

  // Adapters

  // Controllers
  container.bind<ConversationController>(CoreTypes.ConversationController).to(ConversationController).inTransientScope();
  container.bind<MessagesController>(CoreTypes.MessagesController).to(MessagesController).inTransientScope();
  container.bind<ImagesController>(CoreTypes.ImageController).to(ImagesController).inTransientScope();
  container.bind<ModelsController>(CoreTypes.ModelsController).to(ModelsController).inTransientScope();
  container.bind<VoiceController>(CoreTypes.VoiceController).to(VoiceController).inTransientScope();
  container.bind<SpeechController>(CoreTypes.SpeechController).to(SpeechController).inTransientScope();
  container.bind<AssistantsController>(CoreTypes.AssistantsController).to(AssistantsController).inTransientScope();
  container.bind<MemoriesController>(CoreTypes.MemoriesController).to(MemoriesController).inTransientScope();
  container.bind<EmbeddingsController>(CoreTypes.EmbeddingsController).to(EmbeddingsController).inTransientScope();
  container.bind<MediaController>(CoreTypes.MediaController).to(MediaController).inTransientScope();
  container.bind<SessionsController>(CoreTypes.SessionsController).to(SessionsController).inTransientScope();
  container.bind<ToolsController>(CoreTypes.ToolsController).to(ToolsController).inTransientScope();
  container.bind<RealtimeController>(CoreTypes.RealtimeController).to(RealtimeController).inTransientScope();
  container.bind<PromptsController>(CoreTypes.PromptsController).to(PromptsController).inTransientScope();
  container.bind<VideosController>(CoreTypes.VideosController).to(VideosController).inTransientScope();
  container.bind<MusicController>(CoreTypes.MusicController).to(MusicController).inTransientScope();
  container.bind<RunsController>(CoreTypes.RunsController).to(RunsController).inTransientScope();
  container.bind<TaskDefinitionController>(CoreTypes.TaskDefinitionController).to(TaskDefinitionController).inTransientScope();

  if (configService.getString('objectStorage.provider') === 'filesystem') {
    container.bind<MediaContentController>(CoreTypes.MediaContentController).to(MediaContentController).inTransientScope();
  }

  // Routers
  container.bind<ModelsRouter>(CoreTypes.ModelsRouter).to(ModelsRouter).inTransientScope();
  container.bind<ImagesRouter>(CoreTypes.ImagesRouter).to(ImagesRouter).inTransientScope();
  container.bind<ConversationRouter>(CoreTypes.ConversationRouter).to(ConversationRouter).inTransientScope();
  container.bind<VoiceRouter>(CoreTypes.VoiceRouter).to(VoiceRouter).inTransientScope();
  container.bind<SpeechRouter>(CoreTypes.SpeechRouter).to(SpeechRouter).inTransientScope();
  container.bind<AssistantsRouter>(CoreTypes.AssistantsRouter).to(AssistantsRouter).inTransientScope();
  container.bind<MemoriesRouter>(CoreTypes.MemoriesRouter).to(MemoriesRouter).inTransientScope();
  container.bind<EmbeddingsRouter>(CoreTypes.EmbeddingsRouter).to(EmbeddingsRouter).inTransientScope();
  container.bind<MediaRouter>(CoreTypes.MediaRouter).to(MediaRouter).inTransientScope();

  if (configService.getString('objectStorage.provider') === 'filesystem') {
    container.bind<MediaContentRouter>(CoreTypes.MediaContentRouter).to(MediaContentRouter).inTransientScope();
  }

  container.bind<SessionsRouter>(CoreTypes.SessionsRouter).to(SessionsRouter).inTransientScope();
  container.bind<ToolsRouter>(CoreTypes.ToolsRouter).to(ToolsRouter).inTransientScope();
  container.bind<RealtimeRouter>(CoreTypes.RealtimeRouter).to(RealtimeRouter).inTransientScope();
  container.bind<AudioRouter>(CoreTypes.AudioRouter).to(AudioRouter).inTransientScope();
  container.bind(CoreTypes.ConversationContextGuard).to(ConversationContextGuard).inSingletonScope();
  container.bind(CoreTypes.ConversationContextLeaseRepository).to(KnexConversationContextLeaseRepository).inSingletonScope();
  container.bind(CoreTypes.ContextScopeResolver).to(ContextScopeResolverImpl).inSingletonScope();
  container.bind(CoreTypes.ProjectRepository).to(KnexProjectRepository).inSingletonScope();
  container.bind(CoreTypes.ProjectAppService).to(ProjectAppService).inTransientScope();
  container.bind(CoreTypes.ProjectsController).to(ProjectsController).inTransientScope();
  container.bind(CoreTypes.ProjectsRouter).to(ProjectsRouter).inTransientScope();

  container.bind<PromptsRouter>(CoreTypes.PromptsRouter).to(PromptsRouter).inTransientScope();
  container.bind<VideosRouter>(CoreTypes.VideosRouter).to(VideosRouter).inTransientScope();
  container.bind<MusicRouter>(CoreTypes.MusicRouter).to(MusicRouter).inTransientScope();
  container.bind<RunsRouter>(CoreTypes.RunsRouter).to(RunsRouter).inTransientScope();
  container.bind<TaskDefinitionsRouter>(CoreTypes.TaskDefinitionsRouter).to(TaskDefinitionsRouter).inTransientScope();
}
