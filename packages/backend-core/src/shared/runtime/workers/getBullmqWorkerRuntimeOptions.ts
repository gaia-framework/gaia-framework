export interface WorkerRuntimeConfigReader {
  getString(path: string): string;
  getOptionalString(path: string): string | undefined;
  getOptionalBoolean(path: string): boolean | undefined;
}

export interface BullmqWorkerRuntimeOptions {
  redisUrl: string;
  redisPassword?: string;
  redisMode: string;
  redisServername?: string;
  queueProvider: string;
  redisEnabled: boolean;
  bullmqEnabled: boolean;
}

export type BullmqDerivedWorkerHostMode = "inline" | "dedicated-worker";

export function getBullmqWorkerRuntimeOptions(
  configReader: WorkerRuntimeConfigReader,
): BullmqWorkerRuntimeOptions {
  const redisUrl = configReader.getString("cache.redis.url");
  const redisPassword = configReader.getOptionalString("cache.redis.password");
  const redisMode = configReader.getString("cache.redis.mode") || "standalone";
  const redisServername = configReader.getOptionalString(
    "cache.redis.servername",
  );
  const queueProvider =
    configReader.getOptionalString("queues.defaultProvider") || "memory";
  const redisEnabled =
    configReader.getOptionalBoolean("cache.redis.enabled") ?? false;

  return {
    redisUrl,
    redisPassword,
    redisMode,
    redisServername,
    queueProvider,
    redisEnabled,
    bullmqEnabled: redisEnabled && queueProvider === "bullmq",
  };
}

export function resolveHostModeFromBullmqDurability(
  configReader: WorkerRuntimeConfigReader,
): BullmqDerivedWorkerHostMode {
  return getBullmqWorkerRuntimeOptions(configReader).bullmqEnabled
    ? "dedicated-worker"
    : "inline";
}