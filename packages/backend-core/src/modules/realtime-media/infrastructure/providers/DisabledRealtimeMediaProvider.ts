import { injectable } from "inversify";
import type {
  RealtimeMediaProvider,
  RealtimeMediaProvisionedSession,
  RealtimeMediaViewerGrant,
} from "../../application/ports/RealtimeMediaProvider.js";

@injectable()
export class DisabledRealtimeMediaProvider implements RealtimeMediaProvider {
  async readiness(): Promise<{ ready: boolean; reason?: string }> {
    return { ready: false, reason: "disabled" };
  }

  async provisionSession(): Promise<RealtimeMediaProvisionedSession> {
    return this.unavailable();
  }

  async deleteSession(): Promise<void> {
    return this.unavailable();
  }

  async createViewerGrant(): Promise<RealtimeMediaViewerGrant> {
    return this.unavailable();
  }

  async startRecording(): Promise<{ egressId: string }> {
    return this.unavailable();
  }

  async stopRecording(): Promise<{ status: "stop_requested" }> {
    return this.unavailable();
  }

  async stopEgress(): Promise<void> {
    return this.unavailable();
  }

  async captureFrame(): Promise<{ egressId: string; objectKey: string }> {
    return this.unavailable();
  }

  async reconcileSession(): Promise<{ publisherConnected: boolean }> {
    return this.unavailable();
  }

  async verifyWebhook(): Promise<{ id: string; type: string; occurredAt: Date }> {
    return this.unavailable();
  }

  private unavailable(): never {
    throw new Error("realtime_media_disabled");
  }
}
