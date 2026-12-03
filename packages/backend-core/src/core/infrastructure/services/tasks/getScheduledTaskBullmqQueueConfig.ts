export interface ScheduledTaskBullmqQueueConfigReader {
  getOptionalString(path: string): string | undefined;
  getOptionalNumber(path: string): number | undefined;
}

export interface ScheduledTaskBullmqQueueConfig {
  queueName: string;
  queuePrefix: string;
  removeOnComplete: number;
  removeOnFail: number;
  workerConcurrency: number;
  rehydrateBatchSize: number;
  cancellationScanLimit: number;
}

export function getScheduledTaskBullmqQueueConfig(
  configReader: ScheduledTaskBullmqQueueConfigReader,
): ScheduledTaskBullmqQueueConfig {
  const queueName =
    configReader.getOptionalString("scheduledTasks.bullmq.queueName") ??
    "scheduled-task-wakeups";
  const queuePrefix =
    configReader.getOptionalString("scheduledTasks.bullmq.prefix") ??
    `bull:{${queueName}}`;

  return {
    queueName,
    queuePrefix,
    removeOnComplete:
      configReader.getOptionalNumber("scheduledTasks.bullmq.removeOnComplete") ??
      1000,
    removeOnFail:
      configReader.getOptionalNumber("scheduledTasks.bullmq.removeOnFail") ?? 1000,
    workerConcurrency:
      configReader.getOptionalNumber("scheduledTasks.bullmq.workerConcurrency") ??
      10,
    rehydrateBatchSize:
      configReader.getOptionalNumber("scheduledTasks.rehydrateBatchSize") ?? 500,
    cancellationScanLimit:
      configReader.getOptionalNumber("scheduledTasks.bullmq.cancellationScanLimit") ??
      1000,
  };
}
