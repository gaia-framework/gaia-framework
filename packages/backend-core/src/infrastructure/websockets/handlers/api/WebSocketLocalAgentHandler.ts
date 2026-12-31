import { inject, injectable, optional } from "inversify";
import { WebSocketHandlerContext } from "../../base/contexts/WebsocketHandlerContext.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { RootTypes } from "../../../di/types.js";
import { EmitterMessageHandler } from "../../base/handlers/EmitterMessageHandler.js";
import { MessageHandler } from "../../base/handlers/MessageHandler.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { LocalAgentToolService } from "../../../../core/infrastructure/ai/tools/implementations/localagent/LocalAgentToolService.js";
import { ConnectedDeviceAppService } from "../../../../modules/devices/application/services/ConnectedDeviceAppService.js";
import { DeviceTypes } from "../../../../modules/devices/infrastructure/di/types.js";
import type {
  ArtifactChunkResult,
  ArtifactCommitResult,
  ArtifactStartResult,
  ConnectedDeviceArtifactIngress,
} from "../../../../modules/devices/application/ports/services/ConnectedDeviceArtifactIngress.js";
import {
  decodeArtifactChunkFrame,
  decodeControlMessage,
  encodeControlMessage,
} from "@gaia-framework/connected-device-protocol";
import { folderRegistry } from "../../../code/workspace/FolderRegistry.js";
import { randomUUID } from "node:crypto";
import { RealtimeMediaControlBridge } from "../../../../shared/application/services/media/RealtimeMediaControlBridge.js";
import { SharedTypes } from "../../../../shared/di/types.js";

@injectable()
export class WebSocketLocalAgentHandler extends EmitterMessageHandler<WebSocketHandlerContext> {
  private readonly handlers: MessageHandler<WebSocketHandlerContext>[];

  constructor(
    @inject(RootTypes.WebsocketAgentResponseHandler) private readonly responseHandler: MessageHandler<WebSocketHandlerContext>,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.LocalAgentToolService) private readonly localAgentToolService: LocalAgentToolService,
    @inject(DeviceTypes.ConnectedDeviceAppService) private readonly connectedDeviceAppService: ConnectedDeviceAppService,
    @inject(DeviceTypes.ConnectedDeviceArtifactIngress) private readonly artifactIngress: ConnectedDeviceArtifactIngress,
    @inject(SharedTypes.RealtimeMediaControlBridge) @optional() private readonly realtimeMediaBridge?: RealtimeMediaControlBridge,
  ) {
    super();

    this.handlers = [this.responseHandler];
  }

  private canRegisterFolders(socket: WebSocketHandlerContext["socket"]) {
    const registry = folderRegistry(this.localAgentToolService);
    if (!registry || !this.localAgentToolService.isCurrentCodeSocket(socket)) return false;
    try {
      return !!registry.device(socket.userId, socket.deviceId);
    } catch {
      this.loggerService.warn("Code folder registration is temporarily unavailable.");
      return false;
    }
  }

  canHandle(context: WebSocketHandlerContext): boolean {
    return context.socket.route === 'local-agent';
  }

  async handle(context: WebSocketHandlerContext) {
    if (context.messageType === "audio" && Buffer.isBuffer(context.message.data)) {
      if (!context.socket.sessionId || !context.socket.deviceId) return;
      const frame = decodeArtifactChunkFrame(context.message.data);
      const result = await this.artifactIngress.acceptChunk({
        ...(await this.artifactContext(context)),
        transferId: frame.transferId,
        sequence: frame.sequence,
        offset: frame.offset,
        sha256: frame.sha256,
        bytes: Buffer.from(frame.bytes),
      });
      this.sendArtifactControl(context, frame.transferId, result);
      return;
    }

    if (["artifact_start", "artifact_cancel", "artifact_complete"].includes(context.message.data?.type)) {
      const message = decodeControlMessage(JSON.stringify(context.message.data));
      if (!context.socket.sessionId || !context.socket.deviceId) return;
      if (message.type === "artifact_cancel") {
        await this.artifactIngress.cancel({
          ...(await this.artifactContext(context)),
          transferId: message.payload.transferId,
        });
        return;
      }
      const result = message.type === "artifact_start"
        ? await this.artifactIngress.start({
            ...(await this.artifactContext(context)),
            transferId: message.payload.transferId,
            purpose: message.payload.purpose,
            contentType: message.payload.contentType,
            size: message.payload.size,
            sha256: message.payload.sha256,
            parent: {
              type: message.payload.parent.type as "command" | "event",
              id: message.payload.parent.id as string,
            },
          })
        : await this.artifactIngress.complete({
            ...(await this.artifactContext(context)),
            transferId: message.payload.transferId as string,
          });
      if (result) this.sendArtifactControl(context, message.payload.transferId as string, result);
      return;
    }
    if (context.message.data?.type === "local_agent_code_folders") {
      const { socket } = context;
      let sessionKey: string | undefined;
      try {
        await socket.assertAuthorized?.();
        if (this.localAgentToolService.isCurrentCodeSocket(socket)) {
          sessionKey = folderRegistry(this.localAgentToolService)?.register(
            socket, context.message.data.payload?.repositories,
          );
        }
      } catch {
        this.loggerService.warn("Local Agent folder registration declined.");
      }
      socket.send(JSON.stringify({ type: "local_agent_code_folders_result", payload: { sessionKey } }));
      return;
    }

    if (context.message.data?.type === "local_agent_hello") {
      if (!context.socket.sessionId) {
        this.loggerService.error("Local agent hello received without a sessionId");
        return;
      }

      const payload = context.message.data.payload ?? {};
      const session = this.localAgentToolService.getSessionById(context.socket.sessionId);
      try {
        if (session?.deviceId && payload.deviceId && payload.deviceId !== session.deviceId) {
          throw new Error("Local agent hello device id does not match the session-bound device");
        }

        const result = await this.connectedDeviceAppService.registerLocalAgentConnection({
          userId: context.socket.userId,
          sessionId: context.socket.sessionId,
          connectionId: context.socket.connectionId,
          ownerGeneration: context.socket.ownerGeneration ?? 0,
          deviceId: session?.deviceId ?? payload.deviceId,
          label: session?.label,
          conversationId: session?.conversationId,
          expiresAt: session?.expiresAt,
          hello: payload,
        });

        this.localAgentToolService.updateSessionHello(context.socket.sessionId, payload, result.device.id);
        context.socket.deviceId = result.device.id;
        context.socket.connectedDeviceConnectionId = result.connection.id;
        const allowFolders = this.canRegisterFolders(context.socket);
        this.loggerService.info(`Local agent hello accepted: sessionId=${context.socket.sessionId}, userId=${context.socket.userId}, deviceId=${result.device.id}`);
        context.socket.send(JSON.stringify({
          type: "local_agent_device_registered",
          payload: {
            deviceId: result.device.id,
            protocol: {
              version: 1,
              eventAcknowledgments: true,
              features: ["device_event_ack", "command_deduplication", "artifact_transfer_v1", "realtime_media_v1",
                ...(allowFolders ? ["code_folder_registration_v1"] : [])],
              artifactChunkBytes: this.artifactIngress.capabilities().maximumChunkBytes,
            },
          },
        }));
      } catch (error: any) {
        this.loggerService.warn(`Local agent device registration failed: ${error?.message ?? String(error)}`);
        context.socket.send(JSON.stringify({
          type: "error",
          data: "Local agent device registration failed.",
        }));
        context.socket.close(1008, "Local agent device registration failed");
      }
      return;
    }

    if (context.message.data?.type === "local_agent_capability_update") {
      if (!context.socket.sessionId) {
        this.loggerService.warn("Local agent capability update received without a sessionId");
        return;
      }

      const payload = context.message.data.payload ?? {};
      const session = this.localAgentToolService.getSessionById(context.socket.sessionId);
      try {
        const result = await this.connectedDeviceAppService.refreshDeviceCapabilities(context.socket.sessionId, {
          snapshotVersion: payload.snapshotVersion,
          correlationId: payload.correlationId,
          supportedActions: payload.supportedActions,
          actionDescriptors: payload.actionDescriptors,
          actionAvailability: payload.actionAvailability,
          supportedEvents: payload.supportedEvents,
          eventDescriptors: payload.eventDescriptors,
          components: payload.components,
          realtimeMediaSources: payload.realtimeMediaSources,
        });

        if (result.ack.status === "accepted" || result.ack.status === "duplicate") {
          this.localAgentToolService.updateSessionCapabilities(context.socket.sessionId, payload, result.device.id);
          context.socket.deviceId = result.device.id;
        }
        this.loggerService.info(`Local agent capability update ${result.ack.status}: sessionId=${context.socket.sessionId}, userId=${context.socket.userId}, deviceId=${result.device.id}, snapshotVersion=${result.ack.snapshotVersion}`);
        context.socket.send(JSON.stringify({
          type: "local_agent_capability_update_ack",
          payload: result.ack,
        }));
      } catch (error: any) {
        this.loggerService.warn(`Local agent capability update rejected: sessionId=${context.socket.sessionId}, userId=${context.socket.userId}, deviceId=${session?.deviceId ?? "unknown"}, error=${error?.message ?? String(error)}`);
        context.socket.send(JSON.stringify({
          type: "error",
          data: "Local agent capability update rejected.",
        }));
      }
      return;
    }

    if (context.message.data?.type === "local_agent_heartbeat") {
      if (!context.socket.sessionId) {
        this.loggerService.warn("Local agent heartbeat received without a sessionId");
        return;
      }

      await this.connectedDeviceAppService.markLocalAgentHeartbeat(
        context.socket.sessionId,
        context.socket.ownerGeneration ?? 0,
        context.message.data.payload?.eventDeliveryHealth,
      );
      return;
    }

    if (["realtime_media_start_ack", "realtime_media_state", "realtime_media_stop_ack"].includes(context.message.data?.type)) {
      await this.handleRealtimeMediaMessage(context);
      return;
    }

    if (context.message.data?.type === "device_event") {
      if (!context.socket.sessionId) {
        this.loggerService.warn("Device event received without a sessionId");
        return;
      }

      const payload = context.message.data ?? {};
      const allowedEventKeys = new Set([
        "type",
        "event",
        "sourceEventId",
        "payload",
        "severity",
        "occurredAt",
        "streamKey",
        "deliveryMode",
      ]);
      if (Object.keys(payload).some(key => !allowedEventKeys.has(key))) {
        this.loggerService.warn("Device event received with an unknown field");
        if (typeof payload.sourceEventId === "string") {
          context.socket.send(JSON.stringify({
            type: "device_event_ack",
            payload: { sourceEventId: payload.sourceEventId, status: "rejected" },
          }));
        }
        return;
      }
      const eventType = typeof payload.event === "string" ? payload.event.trim() : "";
      if (!eventType) {
        this.loggerService.warn("Device event received without a valid event type");
        return;
      }

      try {
        const result = await this.connectedDeviceAppService.ingestDeviceEvent({
          userId: context.socket.userId,
          sessionId: context.socket.sessionId,
          ownerGeneration: context.socket.ownerGeneration ?? 0,
          eventType,
          payload: payload.payload,
          severity: payload.severity,
          occurredAt: typeof payload.occurredAt === "string" ? payload.occurredAt : undefined,
          sourceEventId: typeof payload.sourceEventId === "string" ? payload.sourceEventId : undefined,
          streamKey: typeof payload.streamKey === "string" ? payload.streamKey : undefined,
          deliveryMode: payload.deliveryMode,
          ingressTransport: "local_agent_websocket",
        });
        if (typeof payload.sourceEventId === "string") {
          context.socket.send(JSON.stringify({
            type: "device_event_ack",
            payload: { sourceEventId: payload.sourceEventId, status: result.status },
          }));
        }
      } catch (error: any) {
        this.loggerService.warn(`Device event rejected: ${error?.message ?? String(error)}`);
        if (typeof payload.sourceEventId === "string") {
          context.socket.send(JSON.stringify({
            type: "device_event_ack",
            payload: { sourceEventId: payload.sourceEventId, status: "rejected" },
          }));
        }
      }
      return;
    }

    for (const handler of this.handlers) {
      if (handler.canHandle(context)) {
        await handler.handle(context);
        this.touchResponseLiveness(context);
        return;
      }
    }

    this.loggerService.error(`No handler found for message: ${JSON.stringify(context.message)}`);
  }

  private async handleRealtimeMediaMessage(context: WebSocketHandlerContext): Promise<void> {
    if (!context.socket.sessionId || !context.socket.deviceId) return;
    try {
      const message = decodeControlMessage(JSON.stringify(context.message.data));
      if (message.type !== "realtime_media_start_ack"
        && message.type !== "realtime_media_state"
        && message.type !== "realtime_media_stop_ack") return;
      if (!this.realtimeMediaBridge) throw new Error("Realtime media is not enabled");
      await this.realtimeMediaBridge.accept({
        userId: context.socket.userId,
        deviceId: context.socket.deviceId,
        sessionId: message.payload.sessionId,
        transport: "local_agent_websocket",
        message,
      });
    } catch {
      this.loggerService.warn("Local agent realtime media message rejected");
      context.socket.send(JSON.stringify({ type: "error", data: "Local agent realtime media message rejected." }));
    }
  }

  private touchResponseLiveness(context: WebSocketHandlerContext): void {
    if (!context.socket.sessionId) return;
    void this.connectedDeviceAppService.markLocalAgentHeartbeat(
      context.socket.sessionId,
      context.socket.ownerGeneration ?? 0,
    ).catch(error => {
      this.loggerService.warn("Local-agent response liveness update was deferred", {
        reason: error instanceof Error ? error.name : "UnknownError",
      });
    });
  }

  private async artifactContext(context: WebSocketHandlerContext) {
    if (!context.socket.deviceId || !context.socket.connectedDeviceConnectionId) {
      throw new Error("Local-agent artifact session was not found");
    }
    return {
      userId: context.socket.userId,
      deviceId: context.socket.deviceId,
      sessionId: context.socket.sessionId!,
      connectionId: context.socket.connectedDeviceConnectionId,
      transport: "local_agent_websocket" as const,
    };
  }

  private sendArtifactControl(
    context: WebSocketHandlerContext,
    transferId: string,
    result: ArtifactStartResult | ArtifactChunkResult | ArtifactCommitResult,
  ): void {
    context.socket.send(Buffer.from(encodeControlMessage({
      type: "artifact_control",
      messageId: randomUUID(),
      sentAt: new Date().toISOString(),
      payload: { ...result, transferId, status: result.status },
    })).toString("utf8"));
  }
}
