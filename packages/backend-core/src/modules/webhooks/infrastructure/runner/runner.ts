import { randomUUID } from "node:crypto";
import { BlobStorageService } from "../../../../core/domain/ports/services/storage/BlobStorageService.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { startLeaseHeartbeat } from "../../../../shared/runtime/leases/LeaseHeartbeat.js";
import { ExecutionRunAppService } from "../../../executions/application/services/ExecutionRunAppService.js";
import { WebhookDeliveryAppService } from "../../application/services/WebhookDeliveryAppService.js";
import { WebhookDelivery } from "../../domain/models/WebhookDelivery.js";
import { WebhookJobProcessor } from "../jobs/processor/WebhookJobProcessor.js";

const DEFAULT_PROCESSING_LEASE_MS = 60_000;

interface WebhookJobServices {
  loggerService: LoggerService;
  executionRunAppService: ExecutionRunAppService;
  webhookDeliveryAppService: WebhookDeliveryAppService;
  blobStorageService: BlobStorageService;
  webhookJobProcessor: WebhookJobProcessor;
  attempts?: number;
  jobId?: string;
  ownerId?: string;
  leaseDurationMs?: number;
  abortSignal?: AbortSignal;
}

interface WebhookJobIdentity {
  runId: string;
  deliveryId: string;
  attempts: number;
  leaseDurationMs: number;
  token: string;
  ownerId: string;
}

type WebhookHeartbeat = ReturnType<typeof startLeaseHeartbeat>;

export async function runWebhookJob(
  payload: unknown,
  services: WebhookJobServices,
): Promise<void> {
  const identity = parseWebhookJobIdentity(payload, services);
  const heartbeat = await claimWebhookProcessing(identity, services);
  if (!heartbeat) return;

  const { runId, deliveryId, attempts, token } = identity;
  const abortSignal = combineAbortSignals(heartbeat.signal, services.abortSignal);

  services.loggerService.info("Starting webhook job processing", {
    runId,
    deliveryId,
    attempt: attempts,
  });

  try {
    abortSignal.throwIfAborted();
    const delivery = await services.webhookDeliveryAppService.getById(deliveryId);
    if (!delivery) throw new Error("WebhookDeliveryNotFound");
    const deliveryPayload = await loadWebhookPayload(delivery, services.blobStorageService);

    abortSignal.throwIfAborted();
    await services.webhookJobProcessor.process(
      delivery.event,
      { provider: delivery.provider, event: delivery.event, payload: deliveryPayload },
      abortSignal,
    );
    await heartbeat.assertOwned();
    abortSignal.throwIfAborted();

    const completed = await services.webhookDeliveryAppService.completeProcessing({
      runId,
      deliveryId,
      token,
      now: new Date(),
      runStatus: "succeeded",
      deliveryStatus: "processed",
      attempts,
    });
    if (!completed) throw new Error("WebhookProcessingAuthorityLost");
  } catch (error: unknown) {
    await handleWebhookFailure(error, identity, heartbeat, services);
    throw error;
  } finally {
    await heartbeat.stop();
  }
}

function parseWebhookJobIdentity(payload: unknown, services: WebhookJobServices): WebhookJobIdentity {
  const candidate = payload as { runId?: unknown; deliveryId?: unknown } | null;
  const runId = typeof candidate?.runId === "string" ? candidate.runId : undefined;
  const deliveryId = typeof candidate?.deliveryId === "string" ? candidate.deliveryId : undefined;
  if (!payload || typeof payload !== "object" || !runId || !deliveryId) {
    services.loggerService.error("Invalid webhook job payload", {
      jobId: services.jobId,
      hasRunId: Boolean(runId),
      hasDeliveryId: Boolean(deliveryId),
    });
    throw new Error("Invalid job payload");
  }

  return {
    runId,
    deliveryId,
    attempts: services.attempts ?? 0,
    leaseDurationMs: services.leaseDurationMs ?? DEFAULT_PROCESSING_LEASE_MS,
    token: randomUUID(),
    ownerId: services.ownerId ?? services.jobId ?? `webhook-${process.pid}`,
  };
}

async function claimWebhookProcessing(
  identity: WebhookJobIdentity,
  services: WebhookJobServices,
): Promise<WebhookHeartbeat | null> {
  const claimNow = new Date();
  const claimed = await services.webhookDeliveryAppService.claimProcessing({
    runId: identity.runId,
    deliveryId: identity.deliveryId,
    attempts: identity.attempts,
    token: identity.token,
    ownerId: identity.ownerId,
    now: claimNow,
    leaseExpiresAt: new Date(claimNow.getTime() + identity.leaseDurationMs),
  });
  if (!claimed) {
    services.loggerService.info("Webhook execution is already claimed or terminal", {
      runId: identity.runId,
      deliveryId: identity.deliveryId,
      attempt: identity.attempts,
    });
    return null;
  }

  return startLeaseHeartbeat({
    targetIds: [`${identity.runId}:${identity.deliveryId}`],
    leaseDurationMs: identity.leaseDurationMs,
    renew: async (_targetIds, leaseExpiresAt) => await services.webhookDeliveryAppService.renewProcessing({
      runId: identity.runId,
      deliveryId: identity.deliveryId,
      token: identity.token,
      now: new Date(),
      leaseExpiresAt,
    }) ? 1 : 0,
    lostError: "Webhook processing authority was lost",
    renewalError: "Webhook processing authority could not be renewed",
  });
}

async function loadWebhookPayload(
  delivery: WebhookDelivery,
  blobStorageService: BlobStorageService,
): Promise<unknown> {
  if (delivery.payload || !delivery.payloadRef) return delivery.payload;
  const blob = await blobStorageService.downloadBlob(delivery.payloadRef);
  if (!blob) throw new Error("WebhookPayloadBlobNotFound");
  try {
    return JSON.parse(blob.toString());
  } catch {
    throw new Error("WebhookPayloadInvalid");
  }
}

async function handleWebhookFailure(
  error: unknown,
  identity: WebhookJobIdentity,
  heartbeat: WebhookHeartbeat,
  services: WebhookJobServices,
): Promise<void> {
  const sanitizedError = sanitizeWebhookError(error);
  services.loggerService.error("Webhook job failed", {
    runId: identity.runId,
    deliveryId: identity.deliveryId,
    error: sanitizedError,
  });
  if (!canPersistWebhookFailure(error, heartbeat, services.abortSignal)) return;

  try {
    const completed = await services.webhookDeliveryAppService.completeProcessing({
      runId: identity.runId,
      deliveryId: identity.deliveryId,
      token: identity.token,
      now: new Date(),
      runStatus: "failed",
      deliveryStatus: "failed",
      sanitizedError,
      attempts: identity.attempts,
    });
    if (!completed) {
      services.loggerService.warn("Stale webhook attempt could not persist failure", {
        runId: identity.runId,
        deliveryId: identity.deliveryId,
      });
    }
  } catch (statusError) {
    services.loggerService.error("Failed to persist webhook job failure", {
      runId: identity.runId,
      deliveryId: identity.deliveryId,
      error: statusError instanceof Error ? statusError.name : "UnknownError",
    });
  }
}

function canPersistWebhookFailure(
  error: unknown,
  heartbeat: WebhookHeartbeat,
  shutdownSignal?: AbortSignal,
): boolean {
  const authorityLost = error instanceof Error && error.message === "WebhookProcessingAuthorityLost";
  return !authorityLost && !heartbeat.signal.aborted && !shutdownSignal?.aborted;
}

function sanitizeWebhookError(error: unknown): string {
  if (!(error instanceof Error)) return "WebhookProcessingError";
  if (error.message.startsWith("Webhook")) return error.message;
  return error.name || "WebhookProcessingError";
}

function combineAbortSignals(primary: AbortSignal, secondary?: AbortSignal): AbortSignal {
  if (!secondary) return primary;
  if (primary.aborted) return primary;
  if (secondary.aborted) return secondary;
  const controller = new AbortController();
  const abort = (signal: AbortSignal) => controller.abort(signal.reason);
  primary.addEventListener("abort", () => abort(primary), { once: true, signal: controller.signal });
  secondary.addEventListener("abort", () => abort(secondary), { once: true, signal: controller.signal });
  return controller.signal;
}
