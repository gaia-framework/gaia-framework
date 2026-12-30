export interface RealtimeMediaVisionRunner {
  prepare(input: {
    userId: string;
    sessionId: string;
    analysisId: string;
  }): Promise<{ conversationId: string }>;
  start(input: {
    userId: string;
    sessionId: string;
    conversationId: string;
    prompt: string;
    mediaIds: string[];
    retainEvidence: boolean;
  }): Promise<{ runId: string }>;
  status(userId: string, runId: string): Promise<"queued" | "running" | "completed" | "failed" | "canceled" | "missing">;
  cancel(userId: string, runId: string): Promise<void>;
  releaseInputMedia(userId: string, runId: string, mediaIds: string[]): Promise<string[]>;
}

export type RealtimeMediaVisionRunnerErrorCode =
  | "vision_model_unavailable"
  | "vision_model_not_image_capable";

export class RealtimeMediaVisionRunnerError extends Error {
  constructor(readonly code: RealtimeMediaVisionRunnerErrorCode) {
    super(code);
    this.name = "RealtimeMediaVisionRunnerError";
  }
}
