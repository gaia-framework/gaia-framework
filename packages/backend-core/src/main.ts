export { startVoiceMediaWorker } from './infrastructure/workers/voice/startVoiceMediaWorker.js';
export { createGaiaBackend } from './infrastructure/builders/GaiaBackendBuilder.js';
export { startGaiaVoiceMediaWorker } from './infrastructure/workers/voice/startGaiaVoiceMediaWorker.js';
export { createConfigServiceFromFiles } from './config/config.js';
export { initializeGaiaRuntimeContext } from './infrastructure/bootstrap/bootstrapGaiaBackend.js';
export {
    backfillConversationRecall,
    maintainContentMedia,
    recoverGaiaOwner,
    resetGaiaOwnerPassword,
    migrateGaiaDatabase,
    runEmbeddingOperationsCommand,
    runFcmAccessPreflightCommand,
    summarizeFcmAccessPreflightFailure,
    runMicrosoftTenantOperationsCommand,
    prepareLocalObjectStorage,
    startCombinedWorkers,
    startGaiaBackend,
    startMaintenanceWorker,
    startMemoryIndexingWorker,
    startEmbeddingIndexingWorker,
    startConversationRecallIndexingWorker,
    startCodeReviewWorker,
    startConnectedDeviceMqttGatewayWorker,
    startRunsWorker,
    startSchedulerWorker,
    startWebhookWorker,
    syncPasskeyMetadata,
} from './runtime/entrypoints.js';
export { authMiddleware } from "./infrastructure/api/v1/middleware/getAuthMiddleware.js";
export { services } from './services.js';
export { createKnexConfig } from './shared/persistence/knex/knexConfig.js';

export { BaseTool } from './core/infrastructure/ai/tools/base/BaseTool.js';
export type { MessageWebSource, MessageWebSources } from './core/domain/models/messages/MessageWebSources.js';
export type { WebRetrievalPolicy, WebAuditVerifierConfiguration, WebCapture, WebScope, WebSearchRequest, WebSearchInput, WebSearchRefinementRequest, WebProviderDocument } from './core/domain/models/web/WebCapture.js';
export type { WebSearchProvider, WebExtractionProvider } from './core/domain/ports/services/WebRetrievalProvider.js';
export type { WebRetrievalService, WebCitationCorrection, WebFinalCandidateReview } from './core/domain/ports/services/WebRetrievalService.js';
export { WebRetrievalProviderError } from './core/domain/errors/WebRetrievalProviderError.js';
export { WebRetrievalError, type WebRetrievalErrorCode } from './core/domain/errors/WebRetrievalError.js';

export type { Plugin, PluginFunction, PluginObject } from './types.js';
export type { GaiaBackendBuilder } from './infrastructure/builders/GaiaBackendBuilder.js';
export type { GaiaBackendHandle, GaiaBackendOptions, GaiaServerHandle, GaiaTool } from './infrastructure/types/index.js';
export type { GaiaPromptOverrides, GaiaPromptTemplates } from './core/domain/models/prompts/GaiaPromptTemplates.js';
export type { Services } from './services.js';
export type { ConnectedDeviceActionsService, ConnectedDeviceActionInvokeRequest } from './shared/application/services/devices/ConnectedDeviceActionsService.js';
export type { ConnectedDeviceRuntime } from './shared/application/services/devices/ConnectedDeviceRuntimeCatalogService.js';
export type { ConnectedDeviceAuditPermissionCategory } from './shared/application/services/devices/ConnectedDeviceActionAuditService.js';
export type {
    ConnectedDeviceMqttGateway,
    ConnectedDeviceMqttGatewayApplication,
    ConnectedDeviceMqttGatewayFactory,
    ConnectedDeviceMqttGatewayFactoryRuntime,
} from './modules/devices/application/ports/services/ConnectedDeviceMqttGateway.js';
export type {
    MqttCredentialProvisioner,
    MqttCredentialProvisionerFactory,
    MqttCredentialProvisionerFactoryRuntime,
    ProvisionedMqttCredential,
} from './modules/devices/application/ports/services/MqttCredentialProvisioner.js';
export type {
    RealtimeMediaFactoryConfiguration,
    RealtimeMediaProviderFactory,
    RealtimeMediaStagingStoreFactory,
} from './modules/realtime-media/application/ports/RealtimeMediaFactories.js';
export type { RealtimeMediaProvider } from './modules/realtime-media/application/ports/RealtimeMediaProvider.js';
export type { RealtimeMediaStagingStore } from './modules/realtime-media/application/ports/RealtimeMediaStagingStore.js';
export type { FunctionHandlerMapping } from './core/infrastructure/ai/tools/base/BaseTool.js';
export { defineFunctionToolSchemas } from './core/domain/models/tools/schemas/FunctionToolSchema.js';
export type { FunctionToolSchema, FunctionToolSchemaMap, NamedFunctionToolSchemaMap } from './core/domain/models/tools/schemas/FunctionToolSchema.js';
export type { ToolArgumentDisplay, ToolArgumentDisplayPolicy, ToolArgumentDisplayRedaction, ToolArgumentFieldDisplayPolicy, ToolArgumentVisibility } from './core/domain/models/tools/ToolArgumentDisplay.js';
export type { ToolSpec, ToolFunctionSpec } from './core/infrastructure/ai/tools/base/ToolSpec.js';
export type { ToolExecutionContext, ToolWorkingContext } from './core/domain/models/tools/ToolExecutionContext.js';
export { ToolExecutionFailure } from './core/infrastructure/ai/tools/executors/ToolExecutionFailure.js';
export type { McpServersConfig, McpServer, McpStdioServer, McpRemoteServer } from './core/domain/models/mcp/index.js';
export type { LLMProvider, LLMResponse, LLMResponseOptions, LLMFinalCandidateDecision } from './core/domain/ports/ai/llm/LLMProvider.js';
export type { RunContextAdapter, RunContextSettings } from './core/domain/ports/ai/llm/RunContextAdapter.js';
export type { RunExecutionBinding, RunExecutionSession } from './core/domain/services/runs/RunExecutionSession.js';
export type { RunExecutionSettings, ResolvedRunExecutionSettings } from './core/domain/models/runs/RunExecutionSettings.js';
export type { LLMProviderFactoryRegistration, LLMProviderFactoryRuntime } from './core/domain/ports/ai/llm/LLMProviderFactory.js';
export type {
    ApprovalAwareToolCallCoordinator,
    ApprovalContinuationCodec,
    ApprovalToolCallEvent,
    ProviderToolCall,
    ProviderToolCallBatch,
    ProviderToolCallOutcome,
    ProviderToolCallResume,
} from './core/domain/services/runs/ApprovalAwareToolCallCoordinator.js';
export type { ApprovalRequiredEvent, LLMExecutionEvent } from './core/domain/models/messages/MessageEvent.js';
export type { RunApprovalCheckpoint, RunApprovalJsonValue } from './core/domain/models/runs/RunApproval.js';
export type { EmbeddingModelProvider } from './core/domain/ports/ai/embedding/EmbeddingModelProvider.js';
export type { TextEmbeddingChunk } from './core/domain/models/embeddings/TextEmbedding.js';
export type { EmbeddingModelInfo } from './core/domain/models/embeddings/EmbeddingModelInfo.js';
export type { Message, MessageContentInput } from './core/domain/models/messages/Message.js';
export type { LLMInfo } from './core/domain/models/llms/LLMInfo.js';
export type { MessageRole, ContentItem } from './core/domain/models/messages/Message.js';
export { isTextContentItem, isImageContentItem } from './core/domain/models/messages/ContentItemGuards.js';
export type { LLMSettings } from './core/domain/models/llms/LLMSettings.js';
export type { LoggerService } from './core/domain/ports/services/LoggerService.js';
export type { ConfigReader } from '@gaia-framework/config';
export type { Config } from './config/ConfigContract.js';
export type { ApiErrorResponse } from './shared/types/errorTypes.js';
export type { AuthenticatedRequest } from './shared/types/authTypes.js';
export type { VideoGenerationModelInfo } from './core/domain/models/videos/VideoGenerationModelInfo.js';
export type { VideoGenerationOptions, VideoReference, ResolvedVideoReference, VideoGenerationContext } from './core/domain/models/videos/VideoGenerationRequest.js';
export { MusicGenerationFailure, type MusicGenerationProvider, type GenerateMusicParams,
  type GeneratedMusic, type MusicGenerationModelInfo, type MusicFormat } from './core/domain/ports/ai/music/MusicGenerationProvider.js';
export type { VideoGenerationProvider, GenerateVideoParams } from './core/domain/ports/ai/videos/VideoGenerationProvider.js';
export type { ImageGenerationModelInfo } from './core/domain/models/images/ImageGenerationModelInfo.js';
export type { ImageEditRequest, ImageEditResult, ImageEditLimits, ImageEditModelInfo, ImageEditSize } from './core/domain/models/images/ImageEditing.js';
export type { ImageEditingProvider, ImageEditingProviderFactory, ImageEditBytes } from './core/domain/ports/ai/images/ImageEditingProvider.js';
export type { ImageEditingAppService } from './core/application/services/media/ImageEditingAppService.js';
export type { ImageGenerationProvider, GenerateImageParams } from './core/domain/ports/ai/images/ImageGenerationProvider.js';
export type { ImageLayerizationProvider, LayerizationOptions, LayerizationResult } from './core/domain/ports/ai/images/ImageLayerizationProvider.js';
export type { SpeechToTextProvider } from './core/domain/ports/speech/SpeechToTextProvider.js';
export type { TextToSpeechProvider } from './core/domain/ports/speech/TextToSpeechProvider.js';
export type { SpeechSynthesisResult, SpeechSynthesisOptions } from './core/domain/models/speech/SpeechSynthesis.js';
export type { BaseSpeechProvider } from './core/domain/ports/speech/BaseSpeechProvider.js';
export type { SpeechToTextModelInfo, TextToSpeechModelInfo } from './core/domain/models/speech/SpeechModelInfo.js';
export type { SpeechCloningProvider, CloneVoiceParams } from './core/domain/ports/speech/SpeechCloningProvider.js';
export type { ClonedVoiceResult } from './core/domain/models/voices/ClonedVoiceResult.js';

// Re-export Express types so external consumers do not need to add express as a direct dependency, if no custom routers are needed.
export type { Request, Response, NextFunction, RequestHandler, Router } from "express";
export { codeWorkerTool, codeWorkerBrowserTool, codeWorkerDebugTool, distributedChatTools, distributedDraftTool } from './infrastructure/code/CodeWorker.js';

/** Add an explicitly configured single-owner Code installation to a GAIA builder. */
export async function enableCodeSessions(
    builder: import('./infrastructure/builders/GaiaBackendBuilder.js').GaiaBackendBuilder,
    configFile: string,
) {
    const { registerCode } = await import('./infrastructure/code/registerCode.js');
    const { automation, host } = await registerCode(builder, configFile);
    const listener = process.env.GAIA_PROCESS_ROLE === 'api' ? await host.listenForWorkers() : undefined;

    return (server: import('node:http').Server | import('node:https').Server) => {
        if (listener) {
            server.once('close', () => {
                listener.close();
                listener.closeAllConnections();
            });
        }

        // The device service is available only after the builder has started.
        host.enableFolderRegistration();
        automation.start(server);
    };
}
