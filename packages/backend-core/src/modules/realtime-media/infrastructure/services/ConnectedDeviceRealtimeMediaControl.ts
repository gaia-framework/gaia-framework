import { randomUUID } from "node:crypto";
import { inject, injectable } from "inversify";
import {
  buildRealtimeMediaLeaseControlMessage,
  decodeControlMessage,
  encodeControlMessage,
} from "@gaia-framework/connected-device-protocol";
import type { RealtimeMediaDownlinkMessage } from "../../../../shared/application/services/media/RealtimeMediaControlBridge.js";
import { RealtimeMediaControlBridge } from "../../../../shared/application/services/media/RealtimeMediaControlBridge.js";
import { SharedTypes } from "../../../../shared/di/types.js";
import { LocalAgentToolService } from "../../../../core/infrastructure/ai/tools/implementations/localagent/LocalAgentToolService.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import type { ConnectedDeviceAppService } from "../../../devices/application/services/ConnectedDeviceAppService.js";
import { DeviceTypes } from "../../../devices/infrastructure/di/types.js";
import type { RealtimeMediaDeviceControl } from "../../application/ports/RealtimeMediaDeviceControl.js";

@injectable()
export class ConnectedDeviceRealtimeMediaControl implements RealtimeMediaDeviceControl {
  constructor(
    @inject(DeviceTypes.ConnectedDeviceAppService) private readonly devices: ConnectedDeviceAppService,
    @inject(CoreTypes.LocalAgentToolService) private readonly localAgent: LocalAgentToolService,
    @inject(SharedTypes.RealtimeMediaControlBridge) private readonly bridge: RealtimeMediaControlBridge,
  ) {}

  async start(input: Parameters<RealtimeMediaDeviceControl["start"]>[0]): Promise<void> {
    await this.send(input.userId, input.deviceId, {
      type: "realtime_media_start",
      messageId: randomUUID(),
      sentAt: new Date().toISOString(),
      expiresAt: input.leaseExpiresAt.toISOString(),
      payload: {
        sessionId: input.sessionId,
        revision: input.revision,
        sourceId: input.sourceId,
        profileId: input.profile.id,
        leaseExpiresAt: input.leaseExpiresAt.toISOString(),
        grant: { ...input.grant },
        controlHash: input.controlSha256,
      },
    });
  }

  async renewLease(input: Parameters<RealtimeMediaDeviceControl["renewLease"]>[0]): Promise<void> {
    const leaseExpiresAt = input.leaseExpiresAt.toISOString();
    await this.send(input.userId, input.deviceId, buildRealtimeMediaLeaseControlMessage({
      messageId: randomUUID(),
      sentAt: new Date().toISOString(),
      sessionId: input.sessionId,
      revision: input.revision,
      leaseExpiresAt,
      restartPublisher: input.restartPublisher,
    }));
  }

  async stop(input: Parameters<RealtimeMediaDeviceControl["stop"]>[0]): Promise<void> {
    await this.send(input.userId, input.deviceId, {
      type: "realtime_media_stop",
      messageId: randomUUID(),
      sentAt: new Date().toISOString(),
      payload: { sessionId: input.sessionId, revision: input.revision, reason: input.reason },
    });
  }

  private async send(userId: string, deviceId: string, message: RealtimeMediaDownlinkMessage): Promise<void> {
    const wireMessage = decodeRealtimeMediaDownlink(encodeControlMessage(message));
    const device = await this.devices.getDevice(userId, deviceId);
    if (device.transport === "mqtt") {
      await this.bridge.sendMqtt(deviceId, wireMessage);
      return;
    }
    const sessionId = device.latestConnection?.sessionId;
    if (!sessionId || device.latestConnection?.status !== "connected") throw new Error("Connected device is offline");
    this.localAgent.sendMessageToWebSocket(sessionId, wireMessage);
  }
}

function decodeRealtimeMediaDownlink(encoded: Uint8Array): RealtimeMediaDownlinkMessage {
  const message = decodeControlMessage(encoded);
  if (message.type !== "realtime_media_start"
    && message.type !== "realtime_media_lease"
    && message.type !== "realtime_media_stop") {
    throw new Error("Realtime-media downlink type is invalid");
  }
  return message;
}
