import { createConfigServiceFromFiles } from "../../config/config.js";
import { validatePooledRunConfiguration } from '../../config/WorkspaceKubernetesConfig.js';
import { configurationRequiresRecoveryAuthority, prepareRecoveryOwnedConfigurationStartup,
  assertOriginalRecoveryOwnedConfigurationStartup } from '../../shared/runtime/RecoverySourceConfigurationClient.js';
import { assertRunContinuationConfiguration } from './RunContinuationConfiguration.js';
import { ConfigService } from "@gaia-framework/config";
import type { VoiceRecordingService } from '../../core/domain/ports/speech/VoiceRecordingService.js';
import { startVoiceRecordingRecoveryHost } from '../workers/voice/startVoiceRecordingRecoveryHost.js';
import { ImageGenerationProvider } from "../../core/domain/ports/ai/images/ImageGenerationProvider.js";
import { LLMProvider } from "../../core/domain/ports/ai/llm/LLMProvider.js";
import { LoggerService } from "../../core/domain/ports/services/LoggerService.js";
import { MessageContextService } from "../../core/domain/services/chat/MessageContextService.js";
import { Neo4jService } from "../../core/infrastructure/ai/graphs/neo4j/Neo4jService.js";
import { SpecTool } from "../../core/infrastructure/ai/tools/base/SpecTool.js";
import { Tool } from "../../core/infrastructure/ai/tools/base/Tool.js";
import CoreTypes from "../../core/infrastructure/di/types.js";
import { builtInLLMProviderIds } from "../../core/infrastructure/di/builtInLLMProviders.js";
import { McpService } from "../../core/infrastructure/mcp/services/McpService.js";
import type { RunEventBus } from "../../core/domain/services/runs/RunEventBus.js";
import type { RunStreamObservabilityRecorder } from "../../core/domain/services/runs/RunStreamObservabilityRecorder.js";
import type { RunCancellationBus } from "../../core/domain/services/runs/RunCancellationBus.js";
import type { UserEventBus } from "../../core/domain/services/user-events/UserEventBus.js";
import { ToolRegistry } from "../../core/infrastructure/ai/tools/registry/ToolRegistry.js";
import { builtInMcpServers } from "../../core/infrastructure/mcp/config/mcpServersConfig.js";
import { resolveEffectiveMcpServersConfig } from "../mcp/config/mcpConfigResolver.js";
import type { MusicProviderRegistry } from "../../core/domain/services/media/MusicProviderRegistry.js";
import { EmbeddingModelProvider, ToolSpec, SpeechCloningProvider, SpeechToTextProvider, TextToSpeechProvider, VideoGenerationProvider } from "../../main.js";
import { RedisClientManager } from "../../shared/cache/redis/RedisClientManager.js";
import type { SocketInvocationRouterRegistry } from '../routing/SocketInvocationRouterRegistry.js';
import { SharedTypes } from "../../shared/di/types.js";
import { ConnectedDeviceRuntimeCatalogService } from "../../shared/application/services/devices/ConnectedDeviceRuntimeCatalogService.js";
import { getBullmqWorkerRuntimeOptions } from "../../shared/runtime/workers/getBullmqWorkerRuntimeOptions.js";
import { createContainer } from "../di/inversify.config.js";
import { RootTypes } from "../di/types.js";
import { DatabaseClient } from "../persistence/client/DatabaseClient.js";
import { clearActiveRuntimeContext, getActiveRuntimeContext, setActiveRuntimeContext } from "../runtime/runtimeContext.js";
import { GaiaBackendHandle, GaiaBackendOptions, GaiaServerHandle } from "../types/GaiaBackendOptions.js";
import { bootstrapInitialOwner } from './bootstrapInitialOwner.js';
import { WatcherWakeups } from "../../modules/watchers/infrastructure/workers/WatcherWakeups.js";
import { workflowWakeups } from "../../modules/workflows/infrastructure/runtime/WorkflowHost.js";
import type { ScheduledTaskWakeupScheduler } from "../../core/domain/ports/services/scheduling/ScheduledTaskWakeupScheduler.js";
import {
  createGaiaBackendContext,
  createGaiaBackendHandle,
  startGaiaServer,
  startInlineWorkerHosts,
  stopWorkerHosts,
} from "./gaiaBackendLifecycle.js";
import {
  resolveSchedulerHostMode,
} from "../../core/infrastructure/workers/scheduler/startSchedulerWorkerHost.js";
import {
  resolveMaintenanceHostMode,
} from "../workers/maintenance/startMaintenanceWorkerHost.js";
import { InMemoryInterruptedRunCleanupService } from "../../core/infrastructure/orchestration/cleanup/InMemoryInterruptedRunCleanupService.js";
import { GaiaPromptOverrides } from "../../core/domain/models/prompts/GaiaPromptTemplates.js";
import type { ConversationRecapGenerator } from "../../core/application/ports/conversation-recall/ConversationRecapGenerator.js";
import {
  gaiaPromptTemplatesEqual,
  resolveGaiaPromptTemplates,
} from "../../core/infrastructure/prompts/GaiaPromptTemplateLoader.js";
import { validateCodeReviewConfiguration } from "../../modules/code-review/infrastructure/di/validateCodeReviewConfiguration.js";
import {
  GaiaRuntimeProfile,
  resolveGaiaRuntimeProfile,
} from "../runtime/GaiaRuntimeProfile.js";
import { gaiaProcessHealth } from "../runtime/GaiaProcessHealth.js";
import type { DistributedScheduledTaskLiveDeliveryHost } from "../websockets/services/delivery/DistributedScheduledTaskLiveDeliveryService.js";
import type { ObjectStorageLifecycleService } from "../../core/infrastructure/services/storage/ObjectStorageLifecycleService.js";
import type { RuntimeExecutionBackend } from '../../core/domain/ports/services/runtime/RuntimeExecutionBackend.js';
import type { RunApprovalService } from "../../core/domain/services/runs/RunApprovalService.js";
import type { RunApprovalContinuationProtector } from "../../core/domain/ports/services/runs/RunApprovalContinuationProtector.js";
import type { ToolInvocationService } from "../../core/domain/services/tools/ToolInvocationService.js";
import type { ToolExecutor } from "../../core/infrastructure/ai/tools/base/ToolExecutor.js";
import type { ToolProcessor } from "../../core/infrastructure/ai/tools/processing/ToolProcessor.js";
import { ScopedApprovalAwareToolCallCoordinator } from "../../core/infrastructure/services/runs/approval/ScopedApprovalAwareToolCallCoordinator.js";
import {
  assertExternalProviderContinuationKey,
  validateExternalProviderFactoryRegistration,
} from "./ExternalLLMProviderFactoryPolicy.js";
import { registerExternalRunProvider } from '../../core/domain/services/runs/ProviderRunTurn.js';
import { markFactoryProviderApprovalAware } from "../../core/domain/services/runs/RunToolApprovalProviderCapability.js";
import { readFileSync } from "node:fs";
import type { Container } from "inversify";
import { DeviceTypes } from "../../modules/devices/infrastructure/di/types.js";
import { MqttCredentialProvisionerRegistry } from "../../modules/devices/application/ports/services/MqttCredentialProvisioner.js";
import { MosquittoDynamicSecurityProvisioner } from "../../modules/devices/infrastructure/services/MosquittoDynamicSecurityProvisioner.js";
import { AzureEventGridMqttCredentialProvisioner } from "../../modules/devices/infrastructure/services/AzureEventGridMqttCredentialProvisioner.js";
import { ConnectedDeviceMqttGatewayFactoryRegistry } from "../../modules/devices/application/ports/services/ConnectedDeviceMqttGateway.js";
import { createAzureEventGridTokenCredential } from "../../modules/devices/infrastructure/services/createAzureEventGridTokenCredential.js";
import type { RealtimeMediaFactoryConfiguration } from "../../modules/realtime-media/application/ports/RealtimeMediaFactories.js";
import { startVoiceMediaHosting } from '../workers/voice/startVoiceMediaHosting.js';
import type { VoiceMediaWorkerDirectory } from '../../core/infrastructure/services/voice/media/VoiceMediaWorkerDirectory.js';
import type { RealtimeMediaProvider } from "../../modules/realtime-media/application/ports/RealtimeMediaProvider.js";
import type { RealtimeMediaStagingStore } from "../../modules/realtime-media/application/ports/RealtimeMediaStagingStore.js";
import type { RealtimeMediaAppService } from "../../modules/realtime-media/application/services/RealtimeMediaAppService.js";
import { RealtimeMediaTypes } from "../../modules/realtime-media/infrastructure/di/types.js";
import { RealtimeMediaControlBridge, type RealtimeMediaControlIngress } from "../../shared/application/services/media/RealtimeMediaControlBridge.js";
import { RealtimeMediaRuleEffectBridge } from "../../shared/application/services/media/RealtimeMediaRuleEffectBridge.js";

export interface GaiaRuntimeContext {
  loggerService: LoggerService;
  databaseClient: DatabaseClient;
  redisClientManager?: RedisClientManager;
  runtimeProfile: GaiaRuntimeProfile;
  distributedLiveDeliveryHost?: DistributedScheduledTaskLiveDeliveryHost;
}

interface BackgroundWorkerRuntimeOptions {
  backendOptions?: GaiaBackendOptions;
  initializeMcpServers?: boolean;
}

interface RuntimeInitializationOptions {
  backendOptions?: GaiaBackendOptions;
  bootstrapInitialOwner?: boolean;
  initializeKnowledgeGraph?: boolean;
  initializeMcpServers?: boolean;
}

interface GaiaBackendServerStartupOptions {
  registerProcessHandlers?: boolean;
}

let backgroundWorkerRuntimePromise: Promise<GaiaRuntimeContext> | null = null;
let backgroundWorkerRuntimeHasMcp = false;
let backgroundWorkerShutdownPromise: Promise<void> | null = null;
let promptInitializationLogged = false;

// A failed/unknown accepted recovery preparation is never reset by worker-runtime cleanup.
let originalRecoveryRuntimeConfiguration:ConfigService|undefined;

async function prepareConfiguredRecoveryRuntimeContext(promptOverrides?:GaiaPromptOverrides):Promise<ReturnType<typeof initializeGaiaRuntimeContext>>{
  let active:ReturnType<typeof getActiveRuntimeContext>|undefined;
  try{active=getActiveRuntimeContext();}catch{active=undefined;}
  const configService=active?.configService??originalRecoveryRuntimeConfiguration??createConfigServiceFromFiles();
  // Ordinary initialization stays synchronous before this async wrapper yields, preserving concurrent
  // default startup's original single-context behavior without touching an issuer installation.
  if(!configurationRequiresRecoveryAuthority(configService))return initializeGaiaRuntimeContext(configService,promptOverrides);
  originalRecoveryRuntimeConfiguration??=configService;
  await prepareRecoveryOwnedConfigurationStartup(configService);

  return initializeGaiaRuntimeContext(configService,promptOverrides);
}

export function initializeGaiaRuntimeContext(
  configService: ConfigService,
  promptOverrides?: GaiaPromptOverrides,
) {
  assertOriginalRecoveryOwnedConfigurationStartup(configService);
  let activeContext;

  try {
    activeContext = getActiveRuntimeContext();
  } catch {
    activeContext = undefined;
  }

  if (activeContext) {
    if (activeContext.configService !== configService) {
      throw new Error(
        'GAIA runtime context has already been initialized with a different ConfigService instance.',
      );
    }

    if (promptOverrides) {
      const requestedTemplates = resolveGaiaPromptTemplates(promptOverrides);

      if (!gaiaPromptTemplatesEqual(activeContext.promptTemplates, requestedTemplates)) {
        throw new Error(
          "GAIA runtime context has already been initialized with different prompt templates.",
        );
      }
    }

    return activeContext;
  }

  const promptTemplates = resolveGaiaPromptTemplates(promptOverrides);
  const container = createContainer(configService, promptTemplates);
  const context = { container, configService, promptTemplates };
  setActiveRuntimeContext(context);

  return context;
}

function ensureRuntimeContext(promptOverrides?: GaiaPromptOverrides) {
  let activeContext;

  try {
    activeContext = getActiveRuntimeContext();
  } catch {
    const configService = createConfigServiceFromFiles();

    return initializeGaiaRuntimeContext(configService, promptOverrides);
  }

  return promptOverrides
    ? initializeGaiaRuntimeContext(activeContext.configService, promptOverrides)
    : activeContext;
}

function getRuntimeContainer(promptOverrides?: GaiaPromptOverrides) {
  return ensureRuntimeContext(promptOverrides).container;
}

function getRuntimeConfigService(promptOverrides?: GaiaPromptOverrides) {
  return ensureRuntimeContext(promptOverrides).configService;
}

export async function prepareConfiguredLocalObjectStorage(): Promise<{
  readonly status: "created" | "existing" | "skipped";
}> {
  await prepareConfiguredRecoveryRuntimeContext();
  const container = getRuntimeContainer();
  const configService = container.get<ConfigService>(CoreTypes.ConfigService);

  if (
    !configService.getBoolean("objectStorage.enabled")
    || (
      configService.getString("objectStorage.provider") !== "filesystem"
      && !(
        configService.getString("objectStorage.provider") === "azure"
        && configService.getString("objectStorage.azure.mode") === "azurite"
      )
    )
  ) {
    return { status: "skipped" };
  }

  const lifecycleService = container.get<ObjectStorageLifecycleService>(
    CoreTypes.ObjectStorageLifecycleService,
  );
  const result = await lifecycleService.ensureTargetExists();

  return { status: result.created ? "created" : "existing" };
}

function logRunExecutionMode(
  loggerService: LoggerService,
  configService: ConfigService,
): void {
  const queueProvider =
    configService.getOptionalString("queues.defaultProvider") || "memory";
  const redisEnabled = configService.getOptionalBoolean("cache.redis.enabled") ?? false;
  const nodeEnv = configService.getString("nodeEnv");

  loggerService.info("[Runs] Task execution uses database checkpoints, processing leases and recovery", {
    queueProvider,
    redisEnabled,
    nodeEnv,
    dispatch: redisEnabled && queueProvider === 'bullmq' ? 'queued' : 'inline',
  });
}

function logScheduledTaskExecutionMode(
  loggerService: LoggerService,
  configService: ConfigService,
): void {
  const scheduledTasksEnabled =
    configService.getOptionalBoolean("scheduledTasks.enabled") ?? true;

  if (!scheduledTasksEnabled) {
    loggerService.info("[ScheduledTasks] Scheduled tasks are disabled by configuration");

    return;
  }

  const runtimeOptions = getBullmqWorkerRuntimeOptions(configService);
  const effectiveHostMode = resolveSchedulerHostMode(configService);

  if (effectiveHostMode === "dedicated-worker") {
    loggerService.info(
      "[ScheduledTasks] Durable worker mode is enabled; use the dedicated scheduler worker process for due task polling",
      {
        effectiveHostMode,
        queueProvider: runtimeOptions.queueProvider,
        redisEnabled: runtimeOptions.redisEnabled,
      },
    );

    return;
  }

  loggerService.info(
    "[ScheduledTasks] Durable worker mode is disabled; the API process will host the inline scheduler loop",
    {
      effectiveHostMode,
      queueProvider: runtimeOptions.queueProvider,
      redisEnabled: runtimeOptions.redisEnabled,
    },
  );
}

function logMaintenanceExecutionMode(
  loggerService: LoggerService,
  configService: ConfigService,
): void {
  const maintenanceEnabled =
    configService.getOptionalBoolean("maintenance.enabled") ?? true;

  if (!maintenanceEnabled) {
    loggerService.info("[MaintenanceWorker] Maintenance is disabled by configuration");

    return;
  }

  const effectiveHostMode = resolveMaintenanceHostMode(configService);
  const runtimeOptions = getBullmqWorkerRuntimeOptions(configService);

  loggerService.info(
    effectiveHostMode === "dedicated-worker"
      ? "[MaintenanceWorker] Dedicated worker mode is enabled; run the maintenance worker process for periodic maintenance tasks"
      : "[MaintenanceWorker] Inline mode is enabled; the API process will host the maintenance loop",
    {
      effectiveHostMode,
      queueProvider: runtimeOptions.queueProvider,
      redisEnabled: runtimeOptions.redisEnabled,
    },
  );
}

async function startStartupRunCleanup() {
  const container = getRuntimeContainer();
  const cleanupService = container.get<InMemoryInterruptedRunCleanupService>(
    CoreTypes.InMemoryInterruptedRunCleanupService,
  );

  return cleanupService.startStartupCleanup();
}

function isToolInstance(obj: any): obj is Tool {
  return typeof obj?.getFunctionMappings === "function";
}

function isToolSpec(obj: any): obj is ToolSpec {
  return obj && typeof obj.id === "string" && Array.isArray(obj.functions);
}

export async function prepareGaiaBackendHandle(options?: GaiaBackendOptions): Promise<GaiaBackendHandle> {
  await prepareConfiguredRecoveryRuntimeContext(options?.promptOverrides);
  const configService = getRuntimeConfigService(options?.promptOverrides);
  validatePooledRunConfiguration(configService);

  const runtime = await initializeRuntime({
    backendOptions: options,
    bootstrapInitialOwner: true,
    initializeKnowledgeGraph: configService.getOptionalBoolean("knowledgeGraph.enabled") ?? false,
    initializeMcpServers: configService.getBoolean("mcp.enabled"),
  });
  let workerHosts: Awaited<ReturnType<typeof startInlineWorkerHosts>> = [];

  try {
    if (!runtime.runtimeProfile.hostsApi) {
      throw new Error(
        `The backend API entrypoint cannot run with runtime.processRole=${runtime.runtimeProfile.processRole}`,
      );
    }

    if (runtime.runtimeProfile.hostsWorkers) {
      workerHosts.push(await startStartupRunCleanup());
      workerHosts.push(...await startInlineWorkerHosts());
    }

    if (configService.getOptionalBoolean('objectStorage.enabled')) {
      workerHosts.push(startVoiceRecordingRecoveryHost(
        getRuntimeContainer().get<VoiceRecordingService>(CoreTypes.VoiceRecordingService), runtime.loggerService));
    }

    workerHosts.push(await startVoiceMediaHosting(
      getRuntimeContainer(),
      configService,
      getRuntimeContainer().get<VoiceMediaWorkerDirectory>(CoreTypes.VoiceMediaWorkerDirectory),
      options?.voiceMedia?.workerEntrypoint
    ));

    const context = createGaiaBackendContext({
      openapi: options?.openapi,
      loggerService: runtime.loggerService,
      configService,
      databaseClient: runtime.databaseClient,
      workerHosts,
    });

    return createGaiaBackendHandle(context, async () => {
      const container = getRuntimeContainer();

      await Promise.allSettled([
        runtime.distributedLiveDeliveryHost?.stop() ?? Promise.resolve(),
      ]);
      await stopCoreRuntimeResources(container);

      if (runtime.redisClientManager) {
        await runtime.redisClientManager.disconnect();
      }

      clearActiveRuntimeContext();
    });
  } catch (error) {
    await stopWorkerHosts(workerHosts);
    await Promise.allSettled([
      runtime.distributedLiveDeliveryHost?.stop() ?? Promise.resolve(),
      runtime.databaseClient.disconnect(),
      runtime.redisClientManager?.disconnect() ?? Promise.resolve(),
    ]);

    clearActiveRuntimeContext();

    throw error;
  }
}

async function stopCoreRuntimeResources(container: ReturnType<typeof getRuntimeContainer>): Promise<void> {
  const resources: Array<Promise<void>> = [];

  if (container.isBound(WatcherWakeups)) {
    resources.push(container.get(WatcherWakeups).stop());
  }
  if (container.isBound(workflowWakeups)) {
    resources.push(container.get<ScheduledTaskWakeupScheduler>(workflowWakeups).stop());
  }

  if (container.isBound(RootTypes.SocketInvocationRouterRegistry)) {
    resources.push(container.get<SocketInvocationRouterRegistry>(RootTypes.SocketInvocationRouterRegistry).stop());
  }

  if (container.isBound(CoreTypes.RunEventBus)) {
    resources.push(container.get<RunEventBus>(CoreTypes.RunEventBus).stop?.() ?? Promise.resolve());
  }
  if (container.isBound(CoreTypes.UserEventBus)) {
    resources.push(container.get<UserEventBus>(CoreTypes.UserEventBus).stop?.() ?? Promise.resolve());
  }
  if (container.isBound(CoreTypes.RunCancellationBus)) {
    resources.push(container.get<RunCancellationBus>(CoreTypes.RunCancellationBus).stop?.() ?? Promise.resolve());
  }
  if (container.isBound(CoreTypes.RunStreamObservabilityRecorder)) {
    resources.push(container.get<RunStreamObservabilityRecorder>(CoreTypes.RunStreamObservabilityRecorder).stop());
  }
  if (container.isBound(CoreTypes.McpService)) {
    resources.push(container.get<McpService>(CoreTypes.McpService).shutdownClients());
  }

  await Promise.allSettled(resources);
}

async function startPreparedGaiaServer(
  options?: GaiaBackendOptions,
  serverOptions?: GaiaBackendServerStartupOptions,
): Promise<GaiaServerHandle> {
  return startGaiaServer(await prepareGaiaBackendHandle(options), {
    registerProcessHandlers: serverOptions?.registerProcessHandlers,
  });
}

// Runtime startup surface: prepares and starts a backend with runtime process handlers enabled.
export async function startGaiaBackendRuntimeServer(options?: GaiaBackendOptions): Promise<GaiaServerHandle> {
  return startPreparedGaiaServer(options, {
    registerProcessHandlers: true,
  });
}

export async function initializeRunWorkerRuntime(
  options?: GaiaBackendOptions,
): Promise<GaiaRuntimeContext> {
  await prepareConfiguredRecoveryRuntimeContext(options?.promptOverrides);
  const configService = getRuntimeConfigService(options?.promptOverrides);
  validatePooledRunConfiguration(configService);

  return initializeBackgroundWorkerRuntime({
    backendOptions: options,
    initializeMcpServers: configService.getBoolean("mcp.enabled"),
  });
}

export async function initializeWebhookWorkerRuntime(
  options?: GaiaBackendOptions,
): Promise<GaiaRuntimeContext> {
  return initializeBackgroundWorkerRuntime({
    backendOptions: options,
    initializeMcpServers: false,
  });
}

export async function initializeMaintenanceWorkerRuntime(
  options?: GaiaBackendOptions,
): Promise<GaiaRuntimeContext> {
  return initializeBackgroundWorkerRuntime({
    backendOptions: options,
    initializeMcpServers: false,
  });
}

export async function runGaiaDatabaseMigrationCommand(
  options?: GaiaBackendOptions,
): Promise<void> {
  await prepareConfiguredRecoveryRuntimeContext(options?.promptOverrides);
  const container = getRuntimeContainer(options?.promptOverrides);
  const databaseClient = container.get<DatabaseClient>(RootTypes.DatabaseClient);
  const loggerService = container.get<LoggerService>(CoreTypes.LoggerService);
  let operationError: unknown;

  try {
    await databaseClient.connect();
  } catch (error) {
    operationError = error;
  }

  const cleanupResults = await Promise.allSettled([
    databaseClient.disconnect(),
    loggerService.shutdown?.() ?? Promise.resolve(),
  ]);
  clearActiveRuntimeContext();

  if (operationError)
    throw operationError;

  if (cleanupResults.some(result => result.status === "rejected")) {
    throw new Error("Database migration cleanup failed");
  }
}

function logEmailDeliveryMode(
  loggerService: LoggerService,
  configService: ConfigService,
): void {
  const deliveryEnabled = configService.getBoolean('email.enabled');
  const emailAuthenticationEnabled = configService.getBoolean('gaiaAuthEmailEnabled');

  if (!deliveryEnabled && emailAuthenticationEnabled) {
    loggerService.warn(
      '[Auth] Email/password authentication is enabled without outbound email delivery; registration confirmation, password recovery, and account email changes are unavailable',
      { emailAuthenticationEnabled, deliveryEnabled },
    );
  }
}

export async function initializeBackgroundWorkerRuntime(
  options?: BackgroundWorkerRuntimeOptions,
): Promise<GaiaRuntimeContext> {
  const initializeMcpServers = options?.initializeMcpServers ?? false;

  if (!backgroundWorkerRuntimePromise) {
    backgroundWorkerRuntimeHasMcp = initializeMcpServers;
    backgroundWorkerRuntimePromise = initializeRuntime({
      backendOptions: options?.backendOptions,
      bootstrapInitialOwner: false,
      initializeKnowledgeGraph: false,
      initializeMcpServers,
    })
      .catch(error => {
        backgroundWorkerRuntimePromise = null;
        backgroundWorkerRuntimeHasMcp = false;

        throw error;
      });

    return backgroundWorkerRuntimePromise;
  }

  const runtime = await backgroundWorkerRuntimePromise;

  if (options?.backendOptions?.promptOverrides) {
    ensureRuntimeContext(options.backendOptions.promptOverrides);
  }

  if (initializeMcpServers && !backgroundWorkerRuntimeHasMcp) {
    await setupMcp(runtime.loggerService, options?.backendOptions);

    backgroundWorkerRuntimeHasMcp = true;
  }

  return runtime;
}

async function initializeRuntime(
  options: RuntimeInitializationOptions,
): Promise<GaiaRuntimeContext> {
  await prepareConfiguredRecoveryRuntimeContext(options.backendOptions?.promptOverrides);
  const container = getRuntimeContainer(options.backendOptions?.promptOverrides);
  const loggerService = container.get<LoggerService>(CoreTypes.LoggerService);
  const configService = container.get<ConfigService>(CoreTypes.ConfigService);
  const databaseClient = container.get<DatabaseClient>(RootTypes.DatabaseClient);
  const runtimeProfile = resolveGaiaRuntimeProfile(configService);
  const objectStorageLifecycleService = configService.getBoolean("objectStorage.enabled")
    ? container.get<ObjectStorageLifecycleService>(CoreTypes.ObjectStorageLifecycleService)
    : undefined;
  let runtimeExecutionBackend: RuntimeExecutionBackend | undefined;

  if (configService.getBoolean('runtimeExecutor.enabled')) {
    const mode = configService.getString('runtimeExecutor.mode');
    const serviceType = mode === 'aci' ? CoreTypes.ACIRuntimeExecutor : CoreTypes.DockerRuntimeExecutor;
    runtimeExecutionBackend = container.get<RuntimeExecutionBackend>(serviceType);
  }

  let redisClientManager: RedisClientManager | undefined;
  let distributedLiveDeliveryHost: DistributedScheduledTaskLiveDeliveryHost | undefined;

  try {
    assertRunContinuationConfiguration(configService, runtimeProfile);
    await configureExternalTools(loggerService, options.backendOptions);
    await configureLLMProviders(loggerService, options.backendOptions);
    await configureConnectedDeviceMqtt(container, loggerService, configService, options.backendOptions);
    await configureRealtimeMedia(container, configService, options.backendOptions);

    logEmailDeliveryMode(loggerService, configService);
    container.get<MessageContextService>(CoreTypes.MessageContextService).initializeTokenizer();
    logPromptInitialization(loggerService, options.backendOptions);

    if (configService.getOptionalBoolean("conversationRecall.recap.enabled") ?? false) {
      container.get<ConversationRecapGenerator>(CoreTypes.ConversationRecapGenerator).validateConfiguration();
    }

    await validateCodeReviewConfiguration(container);
    await databaseClient.connect();

    if (
      objectStorageLifecycleService
      && configService.getString("objectStorage.provider") === "filesystem"
    ) {
      await objectStorageLifecycleService.ensureTargetExists();
    }

    if (container.isBound(CoreTypes.RedisClientManager)) {
      redisClientManager = container.get<RedisClientManager>(CoreTypes.RedisClientManager);

      await redisClientManager.connect();
    }
    if (runtimeProfile.distributed && runtimeProfile.hostsApi) {
      distributedLiveDeliveryHost = container.get<DistributedScheduledTaskLiveDeliveryHost>(
        RootTypes.DistributedScheduledTaskLiveDeliveryHost,
      );

      await distributedLiveDeliveryHost.start();
    }
    if (runtimeExecutionBackend) {
      await runtimeExecutionBackend.reconcileStaleExecutions().catch(() => {
        loggerService.warn('[RuntimeExecutor] Stale resource reconciliation was deferred', {
          category: 'runtime_cleanup_deferred',
        });
      });
    }

    configureRuntimeHealth({
      configService,
      runtimeProfile,
      databaseClient,
      objectStorageLifecycleService,
      redisClientManager,
      distributedLiveDeliveryHost,
      runtimeExecutionBackend,
    });

    logRunExecutionMode(loggerService, configService);
    logScheduledTaskExecutionMode(loggerService, configService);
    logMaintenanceExecutionMode(loggerService, configService);

    if (options.bootstrapInitialOwner) {
      await bootstrapInitialOwner();
    }

    if (configService.getOptionalBoolean('objectStorage.enabled')) {
      for (const provider of options.backendOptions?.musicGenerationProviders ?? []) {
        getRuntimeContainer().get<MusicProviderRegistry>(CoreTypes.MusicProviderRegistry).register(provider);
      }
    }

    await Promise.all([
      configureEmbeddingModelProviders(loggerService, options.backendOptions),
      configureVideoGenerationProviders(loggerService, options.backendOptions),
      configureImageGenerationProviders(loggerService, options.backendOptions),
      configureSpeechProviders(loggerService, options.backendOptions),
      configureDeviceRuntimeCatalog(loggerService, options.backendOptions),
    ]);

    if (options.initializeKnowledgeGraph) {
      await configureKnowledgeGraph(loggerService);
    }

    if (options.initializeMcpServers) {
      await setupMcp(loggerService, options.backendOptions);
    }

    gaiaProcessHealth.markInitialized();

    return {
      loggerService,
      databaseClient,
      redisClientManager,
      runtimeProfile,
      distributedLiveDeliveryHost,
    };
  } catch (error) {
    await Promise.allSettled([
      distributedLiveDeliveryHost?.stop() ?? Promise.resolve(),
      databaseClient.disconnect(),
      redisClientManager?.disconnect() ?? Promise.resolve(),
    ]);

    gaiaProcessHealth.reset();
    clearActiveRuntimeContext();

    throw error;
  }
}

async function configureRealtimeMedia(
  container: Container,
  configService: ConfigService,
  backendOptions?: GaiaBackendOptions,
): Promise<void> {
  if (configService.getOptionalBoolean("realtimeMedia.enabled") ?? false) {
    const configuration = readRealtimeMediaFactoryConfiguration(configService);
    const providerFactory = backendOptions?.realtimeMedia?.providerFactory;

    if (providerFactory) {
      const binding = await container.rebind<RealtimeMediaProvider>(RealtimeMediaTypes.Provider);
      binding.toConstantValue(await providerFactory({ configuration }));
    }

    const stagingStoreFactory = backendOptions?.realtimeMedia?.stagingStoreFactory;

    if (stagingStoreFactory) {
      const binding = await container.rebind<RealtimeMediaStagingStore>(RealtimeMediaTypes.StagingStore);
      binding.toConstantValue(await stagingStoreFactory({ configuration }));
    }
  }

  const service = container.get<RealtimeMediaAppService & RealtimeMediaControlIngress>(RealtimeMediaTypes.AppService);
  container.get<RealtimeMediaControlBridge>(SharedTypes.RealtimeMediaControlBridge)
    .registerIngress(service);
  container.get<RealtimeMediaRuleEffectBridge>(SharedTypes.RealtimeMediaRuleEffectBridge)
    .registerHandler(service);
}

function readRealtimeMediaFactoryConfiguration(config: ConfigService): Readonly<RealtimeMediaFactoryConfiguration> {
  return Object.freeze({
    provider: "livekit" as const,
    deployment: config.getString("realtimeMedia.deployment") as "self_hosted" | "cloud",
    apiUrl: config.getString("realtimeMedia.apiUrl"),
    websocketUrl: config.getString("realtimeMedia.websocketUrl"),
    webhookPublicUrl: config.getString("realtimeMedia.webhookPublicUrl"),
    apiKey: config.getString("realtimeMedia.apiKey"),
    apiSecret: config.getString("realtimeMedia.apiSecret"),
    staging: Object.freeze({
      provider: config.getString("realtimeMedia.stagingProvider") as "s3" | "azure",
      bucketOrContainer: config.getString("realtimeMedia.staging.bucketOrContainer"),
      endpoint: config.getString("realtimeMedia.staging.endpoint"),
      region: config.getString("realtimeMedia.staging.region"),
      accessKey: config.getString("realtimeMedia.staging.accessKey"),
      secretKey: config.getString("realtimeMedia.staging.secretKey"),
      accountName: config.getString("realtimeMedia.staging.accountName"),
      accountKey: config.getString("realtimeMedia.staging.accountKey"),
      forcePathStyle: config.getBoolean("realtimeMedia.staging.forcePathStyle"),
    }),
  });
}

export async function shutdownGaiaBackgroundWorkerRuntime(): Promise<void> {
  if (backgroundWorkerShutdownPromise) {
    await backgroundWorkerShutdownPromise;

    return;
  }

  const runtimePromise = backgroundWorkerRuntimePromise;

  if (!runtimePromise) {
    clearActiveRuntimeContext();
    gaiaProcessHealth.reset();

    return;
  }

  backgroundWorkerShutdownPromise = (async () => {
    const runtime = await runtimePromise;
    const container = getRuntimeContainer();
    gaiaProcessHealth.beginDrain();

    await stopCoreRuntimeResources(container);
    await Promise.allSettled([
      runtime.redisClientManager?.disconnect() ?? Promise.resolve(),
      runtime.databaseClient.disconnect(),
    ]);
  })().finally(() => {
    backgroundWorkerRuntimePromise = null;
    backgroundWorkerRuntimeHasMcp = false;
    backgroundWorkerShutdownPromise = null;
    clearActiveRuntimeContext();
    gaiaProcessHealth.reset();
  });

  await backgroundWorkerShutdownPromise;
}

function logPromptInitialization(
  loggerService: LoggerService,
  backendOptions?: GaiaBackendOptions,
): void {
  if (promptInitializationLogged)
    return;

  const overrides = backendOptions?.promptOverrides;
  loggerService.info("GAIA framework prompts initialized", {
    defaultSystemMessageSource: overrides?.defaultSystemMessage === undefined
      ? "bundled"
      : "override",
    memoryMessagePrefixSource: overrides?.memoryMessagePrefix === undefined
      ? "bundled"
      : "override",
    conversationRecapInstructionsSource: overrides?.conversationRecapInstructions === undefined
      ? "bundled"
      : "override",
  });
  promptInitializationLogged = true;
}

function configureRuntimeHealth(input: {
  configService: ConfigService;
  runtimeProfile: GaiaRuntimeProfile;
  databaseClient: DatabaseClient;
  objectStorageLifecycleService?: ObjectStorageLifecycleService;
  redisClientManager?: RedisClientManager;
  distributedLiveDeliveryHost?: DistributedScheduledTaskLiveDeliveryHost;
  runtimeExecutionBackend?: RuntimeExecutionBackend;
}): void {
  const dependencyChecks = [
    {
      name: "database",
      check: () => input.databaseClient.isReady?.() ?? Promise.resolve(true),
    }
  ];

  if (input.objectStorageLifecycleService) {
    dependencyChecks.push({
      name: "object-storage",
      check: () => input.objectStorageLifecycleService!.checkTarget(),
    });
  }
  if (input.runtimeProfile.distributed) {
    dependencyChecks.push({
      name: "redis",
      check: async () => {
        if (!input.redisClientManager?.isConnected())
          return false;

        return await input.redisClientManager.getClient().ping() === "PONG";
      },
    });
  }
  if (input.runtimeProfile.distributed && input.runtimeProfile.hostsApi) {
    dependencyChecks.push({
      name: "distributed-live-delivery",
      check: async () => input.distributedLiveDeliveryHost?.isReady() === true,
    });
  }
  if (input.runtimeExecutionBackend) {
    dependencyChecks.push({
      name: 'runtime-executor',
      check: async () => {
        await input.runtimeExecutionBackend!.checkReadiness();

        return true;
      },
    });
  }

  gaiaProcessHealth.configure({
    runtimeProfile: input.runtimeProfile,
    drainFilePath: input.configService.getString("runtime.health.drainFilePath"),
    dependencyChecks,
  });
}

async function configureExternalTools(
  loggerService: LoggerService,
  options?: GaiaBackendOptions
) {
  const container = getRuntimeContainer();
  const externalTools: Tool[] = (options?.tools ?? []).map((spec) => {
    if (isToolInstance(spec)) {
      return spec;
    }
    if (isToolSpec(spec)) {
      return new SpecTool(spec);
    }

    throw new Error("Unknown tool spec type");
  });

  externalTools.forEach((tool) => {
    container.bind<Tool>(CoreTypes.ToolSymbol).toConstantValue(tool);
    const mappingKeys = Object.keys(tool.getFunctionMappings());
    loggerService.info(
      `Bound external tool (${tool.constructor.name}) with functions: ${mappingKeys.join(', ')}`
    );
  });

  container
    .get<ToolRegistry>(CoreTypes.ToolRegistry)
    .refreshTools(container.getAll<Tool>(CoreTypes.ToolSymbol));
}

async function configureConnectedDeviceMqtt(
  container: Container,
  loggerService: LoggerService,
  configService: ConfigService,
  backendOptions?: GaiaBackendOptions,
): Promise<void> {
  if (!(configService.getOptionalBoolean("connectedDevices.mqtt.enabled") ?? false))
    return;

  const registry = container.get<MqttCredentialProvisionerRegistry>(
    DeviceTypes.MqttCredentialProvisionerRegistry,
  );
  const gatewayRegistry = container.get<ConnectedDeviceMqttGatewayFactoryRegistry>(
    DeviceTypes.ConnectedDeviceMqttGatewayFactoryRegistry,
  );
  const configuration = {
    internalBrokerUrl: configService.getString("connectedDevices.mqtt.provider") === "azure_event_grid"
      ? configService.getString("connectedDevices.mqtt.azureEventGrid.endpoint")
      : configService.getString("connectedDevices.mqtt.internalBrokerUrl"),
    publicBrokerUrl: configService.getString("connectedDevices.mqtt.provider") === "azure_event_grid"
      ? configService.getString("connectedDevices.mqtt.azureEventGrid.endpoint")
      : configService.getString("connectedDevices.mqtt.publicBrokerUrl"),
    topicRoot: configService.getString("connectedDevices.mqtt.topicRoot"),
  } as const;
  const factory = backendOptions?.connectedDeviceTransports?.mqtt?.credentialProvisionerFactory;
  const configuredProvisioner = configService.getString("connectedDevices.mqtt.provisioning.provider") as "mosquitto_dynamic_security" | "azure_event_grid_arm";
  const registrationSource = factory ?? configuredProvisioner;
  const registrationKey = JSON.stringify({
    ...configuration,
    provider: configService.getString("connectedDevices.mqtt.provisioning.provider"),
    tlsCaPath: configService.getOptionalString("connectedDevices.mqtt.tlsCaPath") ?? "",
  });

  if (!registry.isRegistered(registrationKey, registrationSource)) {
    const provisioner = factory
      ? await factory({ configuration })
      : configuredProvisioner === "azure_event_grid_arm"
        ? new AzureEventGridMqttCredentialProvisioner({
          namespaceResourceId: configService.getString("connectedDevices.mqtt.azureEventGrid.namespaceResourceId"),
          publicBrokerUrl: configuration.publicBrokerUrl,
          topicRoot: configuration.topicRoot,
          certificateValidityDays: configService.getNumber("connectedDevices.mqtt.azureEventGrid.certificateValidityDays"),
          credential: createAzureEventGridTokenCredential(
            configService.getOptionalString("connectedDevices.mqtt.azureEventGrid.provisionerManagedIdentityClientId")
            || undefined,
          ),
        })
        : new MosquittoDynamicSecurityProvisioner({
          ...configuration,
          adminUsername: configService.getString("connectedDevices.mqtt.provisioning.adminUsername"),
          adminPassword: configService.getString("connectedDevices.mqtt.provisioning.adminPassword"),
          ...(configService.getOptionalString("connectedDevices.mqtt.tlsCaPath")
            ? { ca: readFileSync(configService.getString("connectedDevices.mqtt.tlsCaPath"), "utf8") }
            : {}),
        });
    registry.register(provisioner, registrationKey, registrationSource);
  }

  const gatewayFactory = backendOptions?.connectedDeviceTransports?.mqtt?.gatewayFactory;

  if (gatewayFactory)
    gatewayRegistry.register(gatewayFactory);

  loggerService.info("MQTT connected-device credential provisioning is configured", {
    provider: configuredProvisioner,
  });
}

async function configureDeviceRuntimeCatalog(
  loggerService: LoggerService,
  options?: GaiaBackendOptions,
) {
  if (!options || !Object.prototype.hasOwnProperty.call(options, "deviceRuntimes")) {
    return;
  }

  const container = getRuntimeContainer();
  const catalogService = container.get<ConnectedDeviceRuntimeCatalogService>(
    SharedTypes.ConnectedDeviceRuntimeCatalogService,
  );
  const runtimes = options.deviceRuntimes ?? [];

  catalogService.setRuntimes(runtimes);

  if (runtimes.length > 0) {
    loggerService.info(
      `Registered ${runtimes.length} device runtime${runtimes.length === 1 ? "" : "s"}: ${runtimes.map(runtime => runtime.name).join(", ")}`
    );
  }
}

async function configureLLMProviders(
  loggerService: LoggerService,
  options?: GaiaBackendOptions
) {
  const container = getRuntimeContainer();
  const services = options?.llmProviders ?? [];
  const factories = options?.llmProviderFactories ?? [];
  if (!services.length && !factories.length) return;

  const existingServices = container.getAll<LLMProvider>(CoreTypes.LLMProvider);
  const existingIdentifiers = new Set([...builtInLLMProviderIds, ...existingServices.map(s => s.id)]);

  for (const service of services) {
    if (existingIdentifiers.has(service.id)) {
      throw new Error(`LLMProvider conflict: A provider with id "${service.id}" is already registered.`);
    }

    loggerService.info(`Registering external LLM provider: ${service.id}`);

    container.bind<LLMProvider>(CoreTypes.LLMProvider).toConstantValue(registerExternalRunProvider(service));
    existingIdentifiers.add(service.id);
  }

  if (factories.length === 0)
    return;

  const encryptionKey = container.get<ConfigService>(CoreTypes.ConfigService)
    .getOptionalString("toolApprovals.providerContinuationEncryptionKey") ?? "";
  assertExternalProviderContinuationKey(encryptionKey);

  const runApprovalService = container.get<RunApprovalService>(CoreTypes.RunApprovalService);
  const continuationProtector = container.get<RunApprovalContinuationProtector>(
    CoreTypes.RunApprovalContinuationProtector,
  );
  const toolProcessor = container.get<ToolProcessor>(CoreTypes.ToolProcessor);
  const toolExecutor = container.get<ToolExecutor>(CoreTypes.ToolExecutor);
  const toolInvocationService = container.get<ToolInvocationService>(CoreTypes.ToolInvocationService);

  for (const registration of factories) {
    validateExternalProviderFactoryRegistration(registration, existingIdentifiers);
    const coordinator = new ScopedApprovalAwareToolCallCoordinator(
      registration.id,
      registration.toolApprovals.continuationCodec,
      runApprovalService,
      continuationProtector,
      toolProcessor,
      toolExecutor,
      toolInvocationService,
    );
    const provider = await registration.create({ toolCalls: coordinator });

    if (provider.id !== registration.id) {
      throw new Error(`LLM provider factory "${registration.id}" returned provider "${provider.id}".`);
    }

    container.bind<LLMProvider>(CoreTypes.LLMProvider).toConstantValue(
      markFactoryProviderApprovalAware(provider, registration.toolApprovals.continuationCodec.version),
    );
    existingIdentifiers.add(provider.id);
    loggerService.info(`Registered approval-aware external LLM provider: ${provider.id}`);
  }
}

async function configureEmbeddingModelProviders(
  loggerService: LoggerService,
  options?: GaiaBackendOptions
) {
  const container = getRuntimeContainer();
  const services = options?.embeddingModelProviders ?? [];
  const existingServices = container.getAll<EmbeddingModelProvider>(CoreTypes.EmbeddingModelProvider);
  const existingIdentifiers = new Set(existingServices.map(s => s.id));

  for (const service of services) {
    if (existingIdentifiers.has(service.id)) {
      loggerService.warn(`Skipping duplicate Embedding Model provider: "${service.id}" already registered.`);
      continue;
    }

    loggerService.info(`Registering external Embedding Model provider: ${service.id}`);

    container.bind<EmbeddingModelProvider>(CoreTypes.EmbeddingModelProvider).toConstantValue(service);
    existingIdentifiers.add(service.id);
  }
}

async function configureVideoGenerationProviders(
  loggerService: LoggerService,
  options?: GaiaBackendOptions
) {
  const container = getRuntimeContainer();
  const services = options?.videoGenerationProviders ?? [];
  const existingServices = container.getAll<VideoGenerationProvider>(CoreTypes.VideoGenerationProvider);
  const existingIdentifiers = new Set(existingServices.map(s => s.id));

  for (const service of services) {
    if (existingIdentifiers.has(service.id)) {
      loggerService.warn(`Skipping duplicate Video Generation provider: "${service.id}" already registered.`);
      continue;
    }

    loggerService.info(`Registering external Video Generation provider: ${service.id}`);

    container.bind<VideoGenerationProvider>(CoreTypes.VideoGenerationProvider).toConstantValue(service);
    existingIdentifiers.add(service.id);
  }
}

async function configureImageGenerationProviders(
  loggerService: LoggerService,
  options?: GaiaBackendOptions
) {
  const container = getRuntimeContainer();
  const services = options?.imageGenerationProviders ?? [];
  const existingServices = container.getAll<ImageGenerationProvider>(CoreTypes.ImageGenerationProvider);
  const existingIdentifiers = new Set(existingServices.map(s => s.id));

  for (const service of services) {
    if (existingIdentifiers.has(service.id)) {
      loggerService.warn(`Skipping duplicate Image Generation provider: "${service.id}" already registered.`);
      continue;
    }

    loggerService.info(`Registering external Image Generation provider: ${service.id}`);

    container.bind<ImageGenerationProvider>(CoreTypes.ImageGenerationProvider).toConstantValue(service);
    existingIdentifiers.add(service.id);
  }
}

async function configureSpeechProviders(
  loggerService: LoggerService,
  options?: GaiaBackendOptions
) {
  await Promise.all([
    configureTextToSpeechProviders(loggerService, options),
    configureSpeechToTextProviders(loggerService, options),
    configureSpeechCloningProviders(loggerService, options)
  ]);
}

async function configureTextToSpeechProviders(
  loggerService: LoggerService,
  options?: GaiaBackendOptions
) {
  const container = getRuntimeContainer();
  const ttsProviders = options?.textToSpeechProviders ?? [];
  const existingTtsProviders = container.getAll<TextToSpeechProvider>(CoreTypes.TextToSpeechProvider);
  const existingTtsIdentifiers = new Set(existingTtsProviders.map(s => s.id));

  for (const service of ttsProviders) {
    if (existingTtsIdentifiers.has(service.id)) {
      loggerService.warn(`Skipping duplicate Text-to-Speech provider: "${service.id}" already registered.`);
      continue;
    }

    loggerService.info(`Registering external Text-to-Speech provider: ${service.id}`);
    container.bind<TextToSpeechProvider>(CoreTypes.TextToSpeechProvider).toConstantValue(service);
    existingTtsIdentifiers.add(service.id);
  }
}

async function configureSpeechToTextProviders(
  loggerService: LoggerService,
  options?: GaiaBackendOptions
) {
  const container = getRuntimeContainer();
  const sttProviders = options?.speechToTextProviders ?? [];
  const existingSttProviders = container.getAll<SpeechToTextProvider>(CoreTypes.SpeechToTextProvider);
  const existingSttIdentifiers = new Set(existingSttProviders.map(s => s.id));

  for (const service of sttProviders) {
    if (existingSttIdentifiers.has(service.id)) {
      loggerService.warn(`Skipping duplicate Speech-to-Text provider: "${service.id}" already registered.`);
      continue;
    }

    loggerService.info(`Registering external Speech-to-Text provider: ${service.id}`);
    container.bind<SpeechToTextProvider>(CoreTypes.SpeechToTextProvider).toConstantValue(service);
    existingSttIdentifiers.add(service.id);
  }
}

async function configureSpeechCloningProviders(
  loggerService: LoggerService,
  options?: GaiaBackendOptions
) {
  const container = getRuntimeContainer();
  const scProviders = options?.speechCloningProviders ?? [];
  const existingScProviders = container.getAll<SpeechCloningProvider>(CoreTypes.SpeechCloningProvider);
  const existingScIdentifiers = new Set(existingScProviders.map(s => s.id));

  for (const service of scProviders) {
    if (existingScIdentifiers.has(service.id)) {
      loggerService.warn(`Skipping duplicate Speech Cloning provider: "${service.id}" already registered.`);
      continue;
    }

    loggerService.info(`Registering external Speech Cloning provider: ${service.id}`);
    container.bind<SpeechCloningProvider>(CoreTypes.SpeechCloningProvider).toConstantValue(service);
    existingScIdentifiers.add(service.id);
  }
}

async function setupMcp(
  loggerService: LoggerService,
  options?: GaiaBackendOptions
) {
  const container = getRuntimeContainer();
  const mcpService = container.get<McpService>(CoreTypes.McpService);

  try {
    loggerService.info('[MCP] MCP enabled. Attempting to connect to servers...');

    // Resolve effective config here (composition root) instead of inside McpService.
    // Precedence (lowest -> highest): shipped defaults -> .gaia/mcp.{yaml|yml|json} -> options.mcpServers
    const resolved = resolveEffectiveMcpServersConfig({
      defaults: builtInMcpServers,
      options: options?.mcpServers,
    });

    if (resolved.local.config?.replaceDefaults) {
      loggerService.info(
        `[MCP] Local MCP config requested replaceDefaults=true (lower-priority layers will be ignored).`
      );
    }

    if (resolved.local.error) {
      loggerService.warn(`[MCP] ${resolved.local.error}`);
    }
    if (resolved.local.config?.servers && Object.keys(resolved.local.config.servers).length > 0) {
      loggerService.info(`[MCP] Loaded MCP config file: ${resolved.local.path}`);
    }

    if (options?.mcpServers?.replaceDefaults) {
      loggerService.info(
        `[MCP] Options MCP config requested replaceDefaults=true (shipped defaults and .gaia layers will be ignored).`
      );
    }
    if (options?.mcpServers?.servers && Object.keys(options.mcpServers.servers).length > 0) {
      loggerService.info(
        `[MCP] Adding ${Object.keys(options.mcpServers.servers).length} extra MCP servers from options.`
      );
    }

    if (!resolved.effective.servers || Object.keys(resolved.effective.servers).length === 0) {
      loggerService.warn(
        "[MCP] Effective MCP config contains zero servers after resolution; skipping MCP connections."
      );

      return;
    }

    await mcpService.connectToAllServers(resolved.effective);
  } catch (err) {
    loggerService.error(
      `[MCP] Failed to connect to MCP servers: ${err} ${JSON.stringify(err)}`
    );
  }
}

async function configureKnowledgeGraph(loggerService: LoggerService) {
  loggerService.info('Configuring knowledge graph...');
  const container = getRuntimeContainer();
  const neo4jService = container.get<Neo4jService>(CoreTypes.Neo4jService);

  try {
    await neo4jService.ensureConstraints();

    loggerService.info('Knowledge graph configured successfully.');
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    loggerService.warn(
      `Knowledge graph constraint initialization failed; backend startup will continue. Verify Neo4j connectivity, credentials, and schema permissions. ${reason}`,
    );
  }
}
