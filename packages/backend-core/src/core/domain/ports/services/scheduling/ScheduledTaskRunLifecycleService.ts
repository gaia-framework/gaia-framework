export interface ScheduledTaskRunLifecycleService {
  handleRunCompleted(runId: string, resultMessageId: string): Promise<void>;
  handleRunFailed(runId: string, errorMessage: string): Promise<void>;
  handleRunCancelled(runId: string, reason?: string): Promise<void>;
}
