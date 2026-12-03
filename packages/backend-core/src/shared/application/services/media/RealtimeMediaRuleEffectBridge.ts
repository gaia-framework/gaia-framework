export interface RealtimeMediaRuleEffectRequest {
  userId: string;
  deviceId: string;
  sourceId: string;
  profileId: string;
  operation: "start_stream" | "start_recording" | "analyze_stream";
  maximumSeconds: number;
  idempotencyKey: string;
  prompt?: string;
  frameCount?: number;
  retainEvidence?: boolean;
}

export interface RealtimeMediaRuleEffectHandler {
  execute(input: RealtimeMediaRuleEffectRequest): Promise<void>;
}

export class RealtimeMediaRuleEffectBridge implements RealtimeMediaRuleEffectHandler {
  private handler?: RealtimeMediaRuleEffectHandler;

  registerHandler(handler: RealtimeMediaRuleEffectHandler): void {
    if (this.handler && this.handler !== handler) {
      throw new Error("Realtime media rule-effect handler is already registered");
    }
    this.handler = handler;
  }

  async execute(input: RealtimeMediaRuleEffectRequest): Promise<void> {
    if (!this.handler) throw new Error("Realtime media is unavailable");
    await this.handler.execute(input);
  }
}
