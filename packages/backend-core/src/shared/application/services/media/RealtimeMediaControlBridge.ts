import type {
  RealtimeMediaLeaseControlMessage,
  RealtimeMediaStartAcknowledgmentControlMessage,
  RealtimeMediaStartControlMessage,
  RealtimeMediaStateControlMessage,
  RealtimeMediaStopAcknowledgmentControlMessage,
  RealtimeMediaStopControlMessage,
} from "@gaia-framework/connected-device-protocol";

export type RealtimeMediaDownlinkMessage = RealtimeMediaStartControlMessage | RealtimeMediaLeaseControlMessage | RealtimeMediaStopControlMessage;
export type RealtimeMediaUplinkMessage = RealtimeMediaStartAcknowledgmentControlMessage | RealtimeMediaStateControlMessage | RealtimeMediaStopAcknowledgmentControlMessage;

export interface AuthenticatedRealtimeMediaUplink {
  userId: string;
  deviceId: string;
  sessionId: string;
  transport: "local_agent_websocket" | "mqtt";
  message: RealtimeMediaUplinkMessage;
}

export interface RealtimeMediaControlIngress {
  accept(input: AuthenticatedRealtimeMediaUplink): Promise<void>;
}

export class RealtimeMediaControlBridge {
  private ingress?: RealtimeMediaControlIngress;
  private mqttPublisher?: (deviceId: string, message: RealtimeMediaDownlinkMessage) => Promise<void>;

  registerIngress(ingress: RealtimeMediaControlIngress): void {
    if (this.ingress && this.ingress !== ingress) throw new Error("Realtime media ingress is already registered");
    this.ingress = ingress;
  }

  registerMqttPublisher(publisher: (deviceId: string, message: RealtimeMediaDownlinkMessage) => Promise<void>): () => void {
    if (this.mqttPublisher) throw new Error("Realtime media MQTT publisher is already registered");
    this.mqttPublisher = publisher;
    return () => {
      if (this.mqttPublisher === publisher) this.mqttPublisher = undefined;
    };
  }

  async accept(input: AuthenticatedRealtimeMediaUplink): Promise<void> {
    if (!this.ingress) throw new Error("Realtime media is not enabled");
    await this.ingress.accept(input);
  }

  async sendMqtt(deviceId: string, message: RealtimeMediaDownlinkMessage): Promise<void> {
    if (!this.mqttPublisher) throw new Error("MQTT realtime media gateway is unavailable");
    await this.mqttPublisher(deviceId, message);
  }
}
