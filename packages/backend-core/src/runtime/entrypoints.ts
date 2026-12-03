import { parseCombinedWorkerRoles } from "../infrastructure/workers/combinedWorkerRoles.js";
import type { GaiaBackendOptions, GaiaServerHandle } from '../infrastructure/types/index.js';
import {
  initializeMaintenanceWorkerRuntime,
  initializeRunWorkerRuntime,
  initializeWebhookWorkerRuntime,
  prepareConfiguredLocalObjectStorage,
  runGaiaDatabaseMigrationCommand,
  shutdownGaiaBackgroundWorkerRuntime,
  startGaiaBackendRuntimeServer,
} from '../infrastructure/bootstrap/bootstrapGaiaBackend.js';
import { startCombinedWorkerHost } from '../infrastructure/workers/startCombinedWorkerHost.js';
import { startMaintenanceWorkerHost } from '../infrastructure/workers/maintenance/startMaintenanceWorkerHost.js';
import { runWorkerEntrypoint } from '../shared/runtime/workers/runWorkerEntrypoint.js';
import { PasskeyAaguidCatalogSyncService } from '../modules/auth/application/services/passkeys/PasskeyAaguidCatalogSyncService.js';
import AuthTypes from '../modules/auth/infrastructure/di/types.js';
import { startWebhookWorkerHost } from '../modules/webhooks/infrastructure/workers/startWebhookWorkerHost.js';
import { startRunsWorkerHost } from '../infrastructure/workers/runs/startRunsWorkerHost.js';
import { startSchedulerWorkerHost } from '../core/infrastructure/workers/scheduler/startSchedulerWorkerHost.js';
import { startUserEventsWorkerHost } from '../core/infrastructure/workers/user-events/startUserEventsWorkerHost.js';
import { startMemoryIndexingWorkerHost } from '../infrastructure/workers/memory/startMemoryIndexingWorkerHost.js';
import { startEmbeddingIndexingWorkerHost } from '../infrastructure/workers/embeddings/startEmbeddingIndexingWorkerHost.js';
import { startConversationRecallIndexingWorkerHost } from '../infrastructure/workers/conversation-recall/startConversationRecallIndexingWorkerHost.js';
import { LoggerService } from '../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../core/infrastructure/di/types.js';
import { shutdownGaiaTelemetry } from '../infrastructure/telemetry/instrumentation.js';
import { clearActiveRuntimeContext, getActiveContainer } from '../infrastructure/runtime/runtimeContext.js';
import type { ConversationRecallBackfillService } from '../core/application/services/conversation-recall/ConversationRecallBackfillService.js';
import { startCodeReviewWorkerHost } from '../infrastructure/workers/code-review/startCodeReviewWorkerHost.js';
import { startConnectedDeviceMqttGatewayHost } from '../modules/devices/infrastructure/workers/startConnectedDeviceMqttGatewayHost.js';
import { startWorkerHealthServer } from '../infrastructure/server/startWorkerHealthServer.js';
import { WorkerHostHandle } from '../shared/runtime/workers/WorkerHostHandle.js';
import { ConfigService } from '@gaia-framework/config';
import type { Knex } from "knex";
import { createConfigServiceFromFiles } from "../config/config.js";
import { prepareRecoveryOwnedConfigurationStartup } from '../shared/runtime/RecoverySourceConfigurationClient.js';
import { createContainer } from "../infrastructure/di/inversify.config.js";
import { resolveGaiaPromptTemplates } from "../core/infrastructure/prompts/GaiaPromptTemplateLoader.js";
import { SharedTypes } from "../shared/di/types.js";
import type { ContentMediaService } from "../core/domain/ports/services/media/ContentMediaService.js";
import type { MediaReferenceRecorder } from "../core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js";
import type { MetricsService } from "../core/domain/ports/metrics/MetricsService.js";
import {
  ContentMediaMaintenanceService,
  type ContentMediaMaintenanceMode,
  type ContentMediaMaintenanceResult,
} from "../core/infrastructure/services/media/ContentMediaMaintenanceService.js";
import type { InitialOwnerBootstrapService } from '../modules/user/application/services/InitialOwnerBootstrapService.js';
import { validateKnexMigrations } from '../infrastructure/persistence/client/knex/runKnexMigrations.js';
import { createKnexClient } from '../shared/persistence/knex/knexClient.js';
import { WinstonLoggerService } from '../core/infrastructure/services/logging/WinstonLoggerService.js';
import { resolveOwnerSignInCapabilities } from '../modules/user/infrastructure/di/index.js';
import { OwnerBootstrapRepositoryImpl } from '../modules/user/infrastructure/persistence/repositories/OwnerBootstrapRepositoryImpl.js';
import { InitialOwnerBootstrapService as InitialOwnerBootstrapServiceImpl } from '../modules/user/application/services/InitialOwnerBootstrapService.js';
import type { EmbeddingProjectionFeature } from '../core/domain/models/embeddings/EmbeddingProjectionGeneration.js';
import type { EmbeddingProjectionGenerationRepository } from '../core/domain/ports/repositories/knowledge/EmbeddingProjectionGenerationRepository.js';
import type { EmbeddingService } from '../core/domain/services/memory/EmbeddingService.js';
import { EMBEDDING_CHUNKER_VERSION } from '../core/domain/services/memory/EmbeddingTextChunker.js';
import { CONVERSATION_RECALL_CHUNKER_VERSION, CONVERSATION_RECALL_PROJECTION_SCHEMA_VERSION } from '../core/domain/services/conversation-recall/ConversationRecallPolicy.js';
import {
  isOrganizationTenantAllowed,
  MICROSOFT_CONSUMER_TENANT_ID,
  resolveMicrosoftIdentityPolicy,
} from '../modules/auth/infrastructure/providers/MicrosoftIdentityPolicyResolver.js';
import {
  runFcmAccessPreflight,
  summarizeFcmAccessFailure,
  type FcmAccessFailureSummary,
  type FcmAccessPreflightResult,
} from '../modules/notifications/infrastructure/services/push/FcmAccessPreflight.js';

function getLoggerService(): LoggerService {
  return getActiveContainer().get<LoggerService>(CoreTypes.LoggerService);
}

async function shutdownWorkerRuntime(): Promise<void> {
  await shutdownGaiaBackgroundWorkerRuntime();
}

function runManagedWorkerEntrypoint(
  options: Parameters<typeof runWorkerEntrypoint>[0],
): Promise<void> {
  return runWorkerEntrypoint({
    ...options,
    cleanup: shutdownWorkerRuntime,
  });
}

// Runtime entrypoint for direct process startup and explicit lifecycle ownership.
export async function startGaiaBackend(options?: GaiaBackendOptions): Promise<GaiaServerHandle> {
  return startGaiaBackendRuntimeServer(options);
}

export async function migrateGaiaDatabase(options?: GaiaBackendOptions): Promise<void> {
  try {
    await runGaiaDatabaseMigrationCommand(options);
  } finally {
    await shutdownGaiaTelemetry();
  }
}

export async function prepareLocalObjectStorage(): Promise<{
  readonly status: "created" | "existing" | "skipped";
}> {
  try {
    return await prepareConfiguredLocalObjectStorage();
  } finally {
    clearActiveRuntimeContext();
  }
}

export async function maintainContentMedia(
  mode: ContentMediaMaintenanceMode,
): Promise<ContentMediaMaintenanceResult> {
  const configService = createConfigServiceFromFiles();
  await prepareRecoveryOwnedConfigurationStartup(configService);
  const container = createContainer(configService, resolveGaiaPromptTemplates());
  let knex: Knex | undefined;
  let operationResult: ContentMediaMaintenanceResult | undefined;
  let operationError: unknown;
  let operationFailed = false;

  try {
    knex = container.get<Knex>(SharedTypes.KnexClient);
    const contentMediaService = container.get<ContentMediaService>(CoreTypes.ContentMediaService);
    const mediaReferenceRecorder = container.get<MediaReferenceRecorder>(CoreTypes.MediaReferenceRecorder);
    const metricsService = container.isBound(CoreTypes.MetricsService)
      ? container.get<MetricsService>(CoreTypes.MetricsService)
      : undefined;
    await knex.raw("select 1");
    operationResult = await new ContentMediaMaintenanceService(
      knex,
      contentMediaService,
      mediaReferenceRecorder,
      metricsService,
    ).run(mode);
  } catch (error) {
    operationFailed = true;
    operationError = error;
  }

  const cleanupResults = await Promise.allSettled([
    knex?.destroy() ?? Promise.resolve(),
    container.get<LoggerService>(CoreTypes.LoggerService).shutdown?.() ?? Promise.resolve(),
    shutdownGaiaTelemetry(),
  ]);
  clearActiveRuntimeContext();

  if (operationFailed) throw operationError;
  if (cleanupResults.some(result => result.status === "rejected")) {
    throw new Error("Content-media maintenance cleanup failed");
  }
  if (!operationResult) throw new Error("Content-media maintenance produced no result");
  return operationResult;
}

export async function recoverGaiaOwner(input: { email: string; password: string }): Promise<void> {
  await runOwnerAuthorityCommand(service => service.recoverOwner(input));
}

export async function resetGaiaOwnerPassword(input: { email: string; password: string }): Promise<void> {
  await runOwnerAuthorityCommand(service => service.resetOwnerPassword(input));
}

async function runOwnerAuthorityCommand(
  operation: (service: InitialOwnerBootstrapService) => Promise<void>,
): Promise<void> {
  const configService = createConfigServiceFromFiles();
  await prepareRecoveryOwnedConfigurationStartup(configService);
  const knex = createKnexClient(configService);
  const loggerService = new WinstonLoggerService(configService);
  let operationError: unknown;

  try {
    await validateKnexMigrations(loggerService, knex);
    const capabilities = resolveOwnerSignInCapabilities(configService);
    const service = new InitialOwnerBootstrapServiceImpl(
      new OwnerBootstrapRepositoryImpl(knex, capabilities),
      loggerService,
      capabilities,
    );
    await operation(service);
  } catch (error) {
    operationError = error;
  }

  const cleanupResults = await Promise.allSettled([
    knex.destroy(),
    loggerService.shutdown(),
    shutdownGaiaTelemetry(),
  ]);
  clearActiveRuntimeContext();

  if (operationError) throw operationError;
  if (cleanupResults.some(result => result.status === 'rejected')) {
    throw new Error('Owner authority command cleanup failed');
  }
}

export async function runEmbeddingOperationsCommand(input: {
  command: "status" | "reindex" | "rollback" | "indexes";
  feature?: EmbeddingProjectionFeature;
  profile?: string;
}): Promise<Record<string, unknown>> {
  const configService = createConfigServiceFromFiles();
  await prepareRecoveryOwnedConfigurationStartup(configService);
  const container = createContainer(configService, resolveGaiaPromptTemplates());
  const knex = container.get<Knex>(SharedTypes.KnexClient);
  const logger = container.get<LoggerService>(CoreTypes.LoggerService);
  try {
    await validateKnexMigrations(logger, knex);
    const generations = container.get<EmbeddingProjectionGenerationRepository>(CoreTypes.EmbeddingProjectionGenerationRepository);
    if (input.command === "status") {
      const targets = await generations.listTargets();
      return {
        targetCount: targets.length,
        targets: targets.map(target => ({
          feature: target.feature,
          scopeKey: target.scopeKey,
          desiredProfileId: target.desiredProfileId,
          activeGenerationId: target.activeGeneration?.id ?? null,
          buildingGenerationId: target.buildingGeneration?.id ?? null,
          previousGenerationId: target.previousGeneration?.id ?? null,
          coverage: target.buildingGeneration ? {
            required: target.buildingGeneration.requiredCount,
            ready: target.buildingGeneration.readyCount,
            failed: target.buildingGeneration.failedCount,
          } : null,
        })),
      };
    }
    if (input.command === "indexes") return await reconcileEmbeddingIndexes(knex);
    if (!input.feature) throw new Error("Embedding feature is required.");
    if (input.command === "rollback") {
      const targets = await generations.listTargets(input.feature);
      let rolledBack = 0;
      for (const target of targets) if (await generations.rollback(input.feature, target.scopeKey)) rolledBack += 1;
      return { feature: input.feature, targetCount: targets.length, rolledBack };
    }
    if (!input.profile) throw new Error("Embedding profile is required.");
    const service = container.get<EmbeddingService>(CoreTypes.EmbeddingService);
    const space = await service.resolveSpace({ profile: input.profile });
    const scopes = await listEmbeddingScopes(knex, input.feature);
    const versions = projectionVersions(input.feature);
    for (const scopeKey of scopes) {
      await generations.ensureTarget({ feature: input.feature, scopeKey, space, ...versions });
    }
    return { feature: input.feature, profile: input.profile, embeddingSpaceKey: space.key, targetCount: scopes.length, status: "building" };
  } finally {
    await Promise.allSettled([knex.destroy(), logger.shutdown?.() ?? Promise.resolve(), shutdownGaiaTelemetry()]);
    clearActiveRuntimeContext();
  }
}

export type MicrosoftTenantOperationsCommand =
  | 'status'
  | 'prepare-multitenancy'
  | 'revoke-disallowed';

export async function runMicrosoftTenantOperationsCommand(
  command: MicrosoftTenantOperationsCommand,
): Promise<Record<string, number | string | boolean>> {
  const configService = createConfigServiceFromFiles();
  await prepareRecoveryOwnedConfigurationStartup(configService);
  const knex = createKnexClient(configService);
  const logger = new WinstonLoggerService(configService);
  try {
    await validateKnexMigrations(logger, knex);
    const policy = resolveMicrosoftIdentityPolicy(configService);
    const now = new Date();
    const activeSessions = await knex('auth_sessions')
      .select('id', 'authenticationAccountType', 'authenticationTenantId')
      .where({ authenticationProvider: 'msentra' })
      .whereNull('revokedAt')
      .andWhere('idleExpiresAt', '>', now)
      .andWhere('absoluteExpiresAt', '>', now) as Array<{
        id: string;
        authenticationAccountType?: 'organization' | 'personal' | null;
        authenticationTenantId?: string | null;
      }>;

    const unqualifiedSessionIds = activeSessions
      .filter(session => !session.authenticationAccountType || !session.authenticationTenantId)
      .map(session => session.id);
    const disallowedSessionIds = activeSessions
      .filter(session => !isStoredMicrosoftSessionAllowed(policy, session))
      .map(session => session.id);

    if (command === 'prepare-multitenancy') {
      const revoked = await revokeMicrosoftSessions(knex, unqualifiedSessionIds, 'msentra_multitenancy_preparation', now);
      const remaining = await countActiveUnqualifiedMicrosoftSessions(knex, now);
      return { command, revoked, remaining, ready: remaining === 0 };
    }
    if (command === 'revoke-disallowed') {
      const revoked = await revokeMicrosoftSessions(knex, disallowedSessionIds, 'msentra_tenant_policy_changed', now);
      return { command, revoked };
    }

    const identityRows = await knex('user_identities')
      .where({ provider: 'msentra' })
      .select('providerNamespace') as Array<{ providerNamespace: string }>;
    return {
      command,
      mode: policy.organizationTenantPolicy.mode,
      personalAccountsEnabled: policy.enablePersonalAccounts,
      microsoftIdentityCount: identityRows.length,
      activeMicrosoftSessionCount: activeSessions.length,
      unqualifiedActiveSessionCount: unqualifiedSessionIds.length,
      disallowedActiveSessionCount: disallowedSessionIds.length,
      readyForMultitenancy: unqualifiedSessionIds.length === 0,
    };
  } finally {
    await Promise.allSettled([knex.destroy(), logger.shutdown(), shutdownGaiaTelemetry()]);
    clearActiveRuntimeContext();
  }
}

export async function runFcmAccessPreflightCommand(): Promise<FcmAccessPreflightResult> {
  const configService = createConfigServiceFromFiles();
  await prepareRecoveryOwnedConfigurationStartup(configService);
  try {
    return await runFcmAccessPreflight(configService);
  } finally {
    await shutdownGaiaTelemetry();
    clearActiveRuntimeContext();
  }
}

export function summarizeFcmAccessPreflightFailure(error: unknown): FcmAccessFailureSummary {
  return summarizeFcmAccessFailure(error);
}

function isStoredMicrosoftSessionAllowed(
  policy: ReturnType<typeof resolveMicrosoftIdentityPolicy>,
  session: {
    authenticationAccountType?: 'organization' | 'personal' | null;
    authenticationTenantId?: string | null;
  },
): boolean {
  if (!policy.enabled) return false;
  if (!session.authenticationAccountType || !session.authenticationTenantId) {
    return false;
  }
  if (session.authenticationAccountType === 'personal') {
    return policy.enablePersonalAccounts
      && session.authenticationTenantId.toLowerCase() === MICROSOFT_CONSUMER_TENANT_ID;
  }
  return isOrganizationTenantAllowed(policy, session.authenticationTenantId);
}

async function revokeMicrosoftSessions(
  knex: Knex,
  sessionIds: readonly string[],
  reason: string,
  now: Date,
): Promise<number> {
  if (sessionIds.length === 0) return 0;
  return knex.transaction(async transaction => {
    const activeIds = (await transaction('auth_sessions')
      .select('id')
      .whereIn('id', sessionIds)
      .where({ authenticationProvider: 'msentra' })
      .whereNull('revokedAt')
      .forUpdate() as Array<{ id: string }>).map(row => row.id);
    if (activeIds.length === 0) return 0;
    await transaction('auth_sessions').whereIn('id', activeIds).update({
      revokedAt: now,
      revocationReason: reason,
      updatedAt: now,
    });
    await transaction('auth_refresh_tokens').whereIn('sessionId', activeIds).whereNull('revokedAt').update({
      revokedAt: now,
      updatedAt: now,
    });
    return activeIds.length;
  });
}

async function countActiveUnqualifiedMicrosoftSessions(knex: Knex, now: Date): Promise<number> {
  const row = await knex('auth_sessions')
    .where({ authenticationProvider: 'msentra' })
    .whereNull('revokedAt')
    .andWhere('idleExpiresAt', '>', now)
    .andWhere('absoluteExpiresAt', '>', now)
    .andWhere(builder => builder.whereNull('authenticationAccountType').orWhereNull('authenticationTenantId'))
    .count<{ count: string | number }[]>({ count: '*' })
    .first();
  return Number(row?.count ?? 0);
}

async function listEmbeddingScopes(knex: Knex, feature: EmbeddingProjectionFeature): Promise<string[]> {
  if (feature === "conversation-recall") return ["primary"];
  const table = feature === "knowledge" ? "embeddings" : "memories";
  const rows = await knex(table).distinct("userId").whereNotNull("userId").orderBy("userId");
  return rows.map(row => String(row.userId));
}

function projectionVersions(feature: EmbeddingProjectionFeature): {
  sourceSchemaVersion: number;
  chunkerVersion: number;
  projectionVersion: number;
} {
  if (feature === "conversation-recall") return {
    sourceSchemaVersion: CONVERSATION_RECALL_PROJECTION_SCHEMA_VERSION,
    chunkerVersion: CONVERSATION_RECALL_CHUNKER_VERSION,
    projectionVersion: 1,
  };
  return { sourceSchemaVersion: 1, chunkerVersion: EMBEDDING_CHUNKER_VERSION, projectionVersion: 1 };
}

async function reconcileEmbeddingIndexes(knex: Knex): Promise<Record<string, unknown>> {
  if (knex.client.config.client !== "pg") return { database: "sqlite", ensured: 0, status: "not_required" };
  return knex.transaction(async transaction => {
    await transaction.raw("SELECT pg_advisory_xact_lock(hashtext(?))", ["gaia_embedding_index_reconcile"]);
    const spaces = await transaction("embedding_spaces as s")
      .join("embedding_projection_generations as g", "g.embeddingSpaceKey", "s.key")
      .whereIn("g.status", ["active", "building"])
      .distinct("s.key", "s.dimension", "s.metric")
      .orderBy("s.key");
    const tables = ["embedding_projections", "memory_embeddings", "conversation_recall_embeddings"] as const;
    let ensured = 0;
    for (const row of spaces) {
      const key = String(row.key);
      const dimension = Number(row.dimension);
      const metric = String(row.metric);
      if (!/^es_[a-f0-9]{64}$/.test(key) || !Number.isSafeInteger(dimension) || dimension <= 0 || dimension > 2_000 || !["cosine", "dot_product", "euclidean"].includes(metric)) continue;
      const operatorClass = metric === "cosine" ? "vector_cosine_ops" : metric === "dot_product" ? "vector_ip_ops" : "vector_l2_ops";
      for (const table of tables) {
        const indexName = `gaia_${table.slice(0, 12)}_${key.slice(3, 15)}_${dimension}_hnsw`;
        await transaction.raw(`CREATE INDEX IF NOT EXISTS "${indexName}" ON "${table}" USING hnsw (("embedding"::vector(${dimension})) ${operatorClass}) WHERE "embeddingSpaceKey" = '${key}' AND "dimension" = ${dimension} AND "status" = 'ready'`);
        ensured += 1;
      }
    }
    return { database: "postgresql", consideredSpaces: spaces.length, consideredTables: tables.length, ensured };
  });
}

export async function startRunsWorker(options?: GaiaBackendOptions): Promise<void> {
  await initializeRunWorkerRuntime(options);

  await runManagedWorkerEntrypoint({
    logger: getLoggerService(),
    start: () => startRunsWorkerHost({ initializeRuntime: false }),
    initErrorMessage: 'Run worker initialization failed:',
    shutdownMessage: '[RunWorker] Shutting down run worker',
  });
}

export async function startSchedulerWorker(options?: GaiaBackendOptions): Promise<void> {
  await initializeMaintenanceWorkerRuntime(options);

  await runManagedWorkerEntrypoint({
    logger: getLoggerService(),
    start: () => startSchedulerWorkerHost({ initializeRuntime: false, mode: 'dedicated-worker' }),
    initErrorMessage: 'Scheduled task worker initialization failed:',
    shutdownMessage: '[ScheduledTaskWorker] Shutting down scheduled task worker',
  });
}

export async function startUserEventsWorker(options?: GaiaBackendOptions): Promise<void> {
  await initializeMaintenanceWorkerRuntime(options);

  await runManagedWorkerEntrypoint({
    logger: getLoggerService(),
    start: () => startUserEventsWorkerHost({ initializeRuntime: false, mode: 'dedicated-worker' }),
    initErrorMessage: 'User events worker initialization failed:',
    shutdownMessage: '[UserEventDeliveryWorker] Shutting down user-event worker',
  });
}

export async function startWebhookWorker(options?: GaiaBackendOptions): Promise<void> {
  await initializeWebhookWorkerRuntime(options);

  await runManagedWorkerEntrypoint({
    logger: getLoggerService(),
    start: () => startWebhookWorkerHost({ initializeRuntime: false }),
    initErrorMessage: 'Webhook worker initialization failed:',
    shutdownMessage: '[WebhookWorker] Shutting down webhook worker',
  });
}

export async function startMaintenanceWorker(options?: GaiaBackendOptions): Promise<void> {
  await initializeMaintenanceWorkerRuntime(options);

  await runManagedWorkerEntrypoint({
    logger: getLoggerService(),
    start: () => startMaintenanceWorkerHost({ initializeRuntime: false, mode: 'dedicated-worker' }),
    initErrorMessage: 'Maintenance worker initialization failed:',
    shutdownMessage: '[MaintenanceWorker] Shutting down maintenance worker',
  });
}

export async function startMemoryIndexingWorker(options?: GaiaBackendOptions): Promise<void> {
  await initializeMaintenanceWorkerRuntime(options);

  await runManagedWorkerEntrypoint({
    logger: getLoggerService(),
    start: () => startMemoryIndexingWorkerHost({ initializeRuntime: false, mode: 'dedicated-worker' }),
    initErrorMessage: 'Memory indexing worker initialization failed:',
    shutdownMessage: '[MemoryIndexingWorker] Shutting down memory indexing worker',
  });
}

export async function startEmbeddingIndexingWorker(options?: GaiaBackendOptions): Promise<void> {
  await initializeMaintenanceWorkerRuntime(options);
  await runManagedWorkerEntrypoint({
    logger: getLoggerService(),
    start: () => startEmbeddingIndexingWorkerHost({ initializeRuntime: false, mode: "dedicated-worker" }),
    initErrorMessage: "Embedding indexing worker initialization failed:",
    shutdownMessage: "[EmbeddingIndexingWorker] Shutting down embedding indexing worker",
  });
}

export async function startConversationRecallIndexingWorker(options?: GaiaBackendOptions): Promise<void> {
  await initializeMaintenanceWorkerRuntime(options);

  await runManagedWorkerEntrypoint({
    logger: getLoggerService(),
    start: () => startConversationRecallIndexingWorkerHost({ initializeRuntime: false, mode: 'dedicated-worker' }),
    initErrorMessage: 'Conversation recall indexing worker initialization failed:',
    shutdownMessage: '[ConversationRecallIndexingWorker] Shutting down conversation recall indexing worker',
  });
}

export async function startCodeReviewWorker(options?: GaiaBackendOptions): Promise<void> {
  await initializeMaintenanceWorkerRuntime(options);

  await runManagedWorkerEntrypoint({
    logger: getLoggerService(),
    start: () => startCodeReviewWorkerHost({ initializeRuntime: false, mode: 'dedicated-worker' }),
    initErrorMessage: 'Code-review worker initialization failed:',
    shutdownMessage: '[CodeReviewWorker] Shutting down code-review worker',
  });
}

export async function startConnectedDeviceMqttGatewayWorker(options?: GaiaBackendOptions): Promise<void> {
  await initializeMaintenanceWorkerRuntime(options);

  await runManagedWorkerEntrypoint({
    logger: getLoggerService(),
    start: startConnectedDeviceMqttGatewayHost,
    initErrorMessage: 'Connected-device MQTT gateway initialization failed:',
    shutdownMessage: '[ConnectedDevices] Shutting down MQTT gateway',
  });
}

export async function startCombinedWorkers(options?: GaiaBackendOptions): Promise<void> {
  const selection = parseCombinedWorkerRoles(process.env.GAIA_WORKER_ROLES);
  const runtime = selection === undefined || selection.includes("runs")
    ? await initializeRunWorkerRuntime(options)
    : await initializeMaintenanceWorkerRuntime(options);
  if (!runtime.runtimeProfile.hostsWorkers) {
    throw new Error(
      `The combined worker entrypoint cannot run with runtime.processRole=${runtime.runtimeProfile.processRole}`,
    );
  }

  await runManagedWorkerEntrypoint({
    logger: getLoggerService(),
    start: async () => {
      const workerHost = await startCombinedWorkerHost(selection);
      if (!workerHost) {
        return null;
      }

      let healthHost: WorkerHostHandle;
      try {
        healthHost = await startWorkerHealthServer(
          runtime.runtimeProfile.processRole === "worker"
            ? getActiveContainer()
                .get<ConfigService>(CoreTypes.ConfigService)
                .getNumber("runtime.health.workerPort")
            : 3002,
          getLoggerService(),
          selection === undefined ? undefined : workerHost.roleStatus,
        );
      } catch (error) {
        await workerHost.stop();
        throw error;
      }

      return {
        async stop() {
          await Promise.allSettled([
            workerHost.stop(),
            healthHost.stop(),
          ]);
        },
      };
    },
    initErrorMessage: 'Combined worker initialization failed:',
    shutdownMessage: '[Workers] Shutting down combined worker host',
  });
}

export async function backfillConversationRecall(options?: GaiaBackendOptions): Promise<void> {
  const runtime = await initializeMaintenanceWorkerRuntime(options);
  const logger = getLoggerService();
  try {
    const service = getActiveContainer().get<ConversationRecallBackfillService>(CoreTypes.ConversationRecallBackfillService);
    logger.info('[ConversationRecallBackfill] Marked eligible conversations for indexing', await service.run());
  } catch (error) {
    logger.error('[ConversationRecallBackfill] Backfill failed', {
      reason: error instanceof Error ? error.message : String(error),
    });
    process.exitCode = 1;
  } finally {
    const cleanupResults = await Promise.allSettled([
      runtime.redisClientManager?.disconnect() ?? Promise.resolve(),
      runtime.databaseClient.disconnect(),
    ]);
    clearActiveRuntimeContext();
    try {
      await shutdownGaiaTelemetry();
    } catch (error) {
      logger.warn('[ConversationRecallBackfill] Telemetry flush failed during shutdown', {
        reason: error instanceof Error ? error.name : 'UnknownError',
      });
    }
    if (cleanupResults.some(result => result.status === 'rejected')) {
      logger.error('[ConversationRecallBackfill] Failed to close runtime resources');
      process.exitCode = 1;
    }
  }
}

export async function syncPasskeyMetadata(options?: GaiaBackendOptions): Promise<void> {
  const loggerService = getLoggerService();

  try {
    await initializeMaintenanceWorkerRuntime(options);
    const syncService = getActiveContainer().get<PasskeyAaguidCatalogSyncService>(AuthTypes.PasskeyAaguidCatalogSyncService);
    const summary = await syncService.syncAll({ force: true });

    loggerService.info('[PasskeyAaguidCatalogSync] Completed manual sync', summary);
    process.exitCode = 0;
  } catch (error) {
    loggerService.error('[PasskeyAaguidCatalogSync] Manual sync failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    process.exitCode = 1;
  } finally {
    try {
      await shutdownGaiaTelemetry();
    } catch (error) {
      loggerService.error('[PasskeyAaguidCatalogSync] Failed to flush OpenTelemetry during shutdown', {
        error: error instanceof Error ? error.message : String(error),
      });

      if (process.exitCode === 0 || process.exitCode == null) {
        process.exitCode = 1;
      }
    }
  }
}
