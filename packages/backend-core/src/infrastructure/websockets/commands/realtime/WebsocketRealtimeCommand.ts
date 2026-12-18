import { monitorLiveMemory } from '../../../../core/domain/ports/services/RunMemoryContext.js';
import { inject, injectable } from "inversify";
import { BaseEmitterCommand } from "../../base/commands/BaseEmitterCommand.js";
import { WebsocketEmitterCommand } from "../../base/commands/WebsocketEmitterCommand.js";
import { WebSocketHandlerContext } from "../../base/contexts/WebsocketHandlerContext.js";
import { SpeechAppService } from "../../../../core/application/services/media/SpeechAppService.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { RealtimeSessionConfig } from "../../../../core/domain/models/speech/RealtimeSessionConfig.js";
import { WebSocketConnectionContextStore } from "../../store/WebSocketConnectionContextStore.js";
import { RootTypes } from "../../../di/types.js";
import { ToolReference } from "../../../../core/domain/models/tools/ToolReference.js";

@injectable()
export class WebsocketRealtimeCommand extends BaseEmitterCommand<WebSocketHandlerContext> implements WebsocketEmitterCommand {
  private readonly stopMemoryMonitor = new WeakMap<object,()=>void>();
  public readonly prefix = 'realtime';

  constructor(
    @inject(CoreTypes.SpeechAppService) private readonly speechAppService: SpeechAppService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(RootTypes.WebSocketConnectionContextStore) private readonly contextStore: WebSocketConnectionContextStore
  ) {
    super();
  }

  async execute(context: WebSocketHandlerContext) {
    context.socket.abortSignal?.throwIfAborted();
    const platform = context.socket.platform;
    const conversationId = context.socket.conversationId;
    const messageData = context.message.data;
    const connectionContext = this.contextStore.get(context.connectionId);

    this.loggerService.info('[WebsocketRealtimeCommand] Handling realtime message', {
      connectionId: context.connectionId,
      platform: platform ?? null,
      conversationId: conversationId ?? null,
      messageType: context.messageType,
      hasRealtimeConfig: Boolean(connectionContext?.realtimeConfig),
      jsonType: context.messageType === 'json' && typeof messageData === 'object' && messageData && 'type' in messageData
        ? String(messageData.type)
        : null,
    });

    if (context.messageType === 'audio') {
      if (!connectionContext?.realtimeConfig) {
        return {
          type: 'error',
          data: 'Realtime session not configured. Send realtime.configure before streaming audio.'
        };
      }

      if (connectionContext.realtimeConfig.useAudio !== true) {
        return {
          type: 'error',
          data: 'Realtime session is not configured for audio. Send realtime.configure with useAudio set to true before streaming audio.'
        };
      }

      const audioData: Uint8Array = context.message.data;

      this.loggerService.debug(`Received audio chunk for realtime speech, size: ${audioData.length} bytes`);

      await this.speechAppService.processRealtimeSpeechData(
        audioData,
        context.connectionId,
        platform,
        conversationId
      );

      this.loggerService.debug(`Audio chunk processed for realtime speech with platform: ${platform}`);
    } else if (context.messageType === 'json') {
      if (this.isRealtimeConfigureMessage(messageData)) {
        const realtimeConfig = this.toRealtimeSessionConfig(messageData.payload);

        this.loggerService.info('[WebsocketRealtimeCommand] Received realtime.configure', {
          connectionId: context.connectionId,
          platform: platform ?? null,
          conversationId: conversationId ?? null,
          useAudio: realtimeConfig.useAudio ?? true,
          hasInstructions: Boolean(realtimeConfig.instructions?.trim()),
          useUserInstructions: realtimeConfig.useUserInstructions ?? false,
          toolCount: Array.isArray(realtimeConfig.tools) ? realtimeConfig.tools.length : null,
          model: realtimeConfig.model ?? null,
          voice: realtimeConfig.voice ?? null,
        });

        try {
          const activeSession = this.findActiveRealtimeSession(context.connectionId, context.socket.userId, conversationId);

          this.contextStore.set(context.connectionId, {
            socket: context.socket,
            realtimeConfig,
          });

          const realtimeContext = await this.speechAppService.openConnectionToProvider(
            context.connectionId,
            platform,
            context.socket.userId,
            conversationId,
            realtimeConfig,
            context.socket.abortSignal,
          );
          context.socket.abortSignal?.throwIfAborted();
          this.stopMemoryMonitor.get(context.socket)?.();
          if (realtimeContext.checkMemory) {
            const stop=monitorLiveMemory(realtimeContext.checkMemory,()=>context.socket.close(1012,'Memory changed. Reconnect to refresh context.'));
            const lifetime=context.socket.abortSignal;
            const dispose=()=>{stop();lifetime?.removeEventListener('abort',dispose);this.stopMemoryMonitor.delete(context.socket);};
            if (lifetime) lifetime.addEventListener('abort',dispose,{once:true}); else context.socket.on('close',dispose);
            this.stopMemoryMonitor.set(context.socket,dispose);
          }

          return {
            type: 'realtime.configured',
            data: {
              platform,
              useAudio: realtimeConfig.useAudio ?? true,
              hasCustomInstructions: Boolean(realtimeConfig.instructions?.trim()),
              toolCount: Array.isArray(realtimeConfig.tools) ? realtimeConfig.tools.length : null,
              voice: realtimeConfig.voice ?? null,
              resume: {
                mode: activeSession ? 'active_session_reconnected' : 'history_rehydrated',
                activeSessionReconnected: Boolean(activeSession),
                replayedMessageCount: realtimeContext?.timelineReplay.items.length ?? 0,
                latestTimelineItemId: realtimeContext?.timelineReplay.latest?.timelineItemId ?? null,
                latestTurnId: realtimeContext?.timelineReplay.latest?.turnId ?? null,
                latestEntryId: realtimeContext?.timelineReplay.latest?.entryId ?? null,
              },
            }
          };
        } catch (error) {
          if (context.socket.abortSignal?.aborted) throw error;

          this.contextStore.set(context.connectionId, {
            socket: context.socket,
          });

          const errorMessage = error instanceof Error
            ? error.message
            : 'Failed to configure realtime session.';

          this.loggerService.error(`Failed to configure realtime session: ${errorMessage}`);

          return {
            type: 'error',
            data: `Failed to configure realtime session: ${errorMessage}`
          };
        }
      }

      if (this.isRealtimeToolApprovalDecisionMessage(messageData)) {
        if (!connectionContext?.realtimeConfig) {
          return {
            type: 'error',
            data: 'Realtime session not configured. Send realtime.configure before submitting tool approval decisions.'
          };
        }

        await this.speechAppService.submitRealtimeToolApprovalDecision(
          context.connectionId,
          platform,
          {
            approvalRequestId: messageData.approvalRequestId,
            decision: messageData.decision,
            userId: context.socket.userId,
            conversationId: conversationId ?? null,
            source: 'ui',
          }
        );

        return {
          type: 'realtime.tool_approval_decision.accepted',
          data: {
            approvalRequestId: messageData.approvalRequestId,
            decision: messageData.decision,
          }
        };
      }

      if (this.isRealtimePlaybackContinuationMessage(messageData)) {
        if (!connectionContext?.realtimeConfig) {
          return {
            type: 'error',
            data: 'Realtime session not configured. Send realtime.configure before continuing realtime responses.'
          };
        }

        await this.speechAppService.continueRealtimeResponseAfterClientPlayback(
          context.connectionId,
          platform,
          messageData.continuationId,
          ...(messageData.type === 'realtime.response.continuation.playback_cancelled' ? [true] : []),
        );

        return {
          type: 'realtime.response.continuation.accepted',
          data: {
            continuationId: messageData.continuationId,
          }
        };
      }

      if (!connectionContext?.realtimeConfig) {
        return {
          type: 'error',
          data: 'Realtime session not configured. Send realtime.configure before sending text.'
        };
      }

      this.loggerService.debug(`Received text data for realtime speech with platform: ${platform}`);

      const textData: string = messageData.text;
      if (!textData) {
        return {
          type: 'error',
          data: 'Realtime text payload must include a text field.'
        };
      }

      await this.speechAppService.processRealtimeTextData(
        textData,
        context.connectionId,
        undefined,
        platform,
        conversationId
      );

      this.loggerService.debug(`Text data processed for realtime speech with platform: ${platform}`);
    }
  }

  private isRealtimeConfigureMessage(messageData: unknown): messageData is { type: 'realtime.configure'; payload?: unknown } {
    return Boolean(
      messageData
      && typeof messageData === 'object'
      && 'type' in messageData
      && messageData.type === 'realtime.configure'
    );
  }

  private isRealtimeToolApprovalDecisionMessage(messageData: unknown): messageData is { type: 'realtime.tool_approval_decision'; approvalRequestId: string; decision: 'approve' | 'reject' } {
    if (!messageData || typeof messageData !== 'object' || !('type' in messageData) || messageData.type !== 'realtime.tool_approval_decision') {
      return false;
    }

    const candidate = messageData as { approvalRequestId?: unknown; decision?: unknown };
    return typeof candidate.approvalRequestId === 'string'
      && candidate.approvalRequestId.trim().length > 0
      && (candidate.decision === 'approve' || candidate.decision === 'reject');
  }

  private isRealtimePlaybackContinuationMessage(messageData: unknown): messageData is { type: 'realtime.response.continuation.playback_completed' | 'realtime.response.continuation.playback_cancelled'; continuationId: string } {
    if (!messageData || typeof messageData !== 'object' || !('type' in messageData) || (messageData.type !== 'realtime.response.continuation.playback_completed' &&
      messageData.type !== 'realtime.response.continuation.playback_cancelled')) {
      return false;
    }

    const candidate = messageData as { continuationId?: unknown };
    return typeof candidate.continuationId === 'string' && candidate.continuationId.trim().length > 0;
  }

  private findActiveRealtimeSession(currentConnectionId: string, userId: string, conversationId?: string): boolean {
    if (!conversationId) {
      return false;
    }

    for (const context of this.contextStore.values()) {
      if (
        context.socket.connectionId !== currentConnectionId
        && context.socket.userId === userId
        && context.socket.conversationId === conversationId
        && context.realtimeConfig
      ) {
        return true;
      }
    }

    return false;
  }

  private toRealtimeSessionConfig(payload?: unknown): RealtimeSessionConfig {
    const maybePayload = payload && typeof payload === 'object'
      ? payload as RealtimeSessionConfig
      : undefined;

    return {
      instructions: typeof maybePayload?.instructions === 'string' ? maybePayload.instructions : undefined,
      useUserInstructions: typeof maybePayload?.useUserInstructions === 'boolean'
        ? maybePayload.useUserInstructions
        : undefined,
      tools: this.normalizeToolReferences(maybePayload?.tools),
      useAudio: typeof maybePayload?.useAudio === 'boolean' ? maybePayload.useAudio : true,
      model: typeof maybePayload?.model === 'string' && maybePayload.model.trim().length > 0 ? maybePayload.model : undefined,
      voice: typeof maybePayload?.voice === 'string' && maybePayload.voice.trim().length > 0 ? maybePayload.voice.trim() : undefined,
    };
  }

  private normalizeToolReferences(tools: unknown): ToolReference[] | undefined {
    if (!Array.isArray(tools)) {
      return undefined;
    }

    return tools.flatMap((tool): ToolReference[] => {
      if (!tool || typeof tool !== 'object' || !('name' in tool) || typeof tool.name !== 'string') {
        return [];
      }

      const name = tool.name.trim();
      return name.length > 0 ? [{ name }] : [];
    });
  }
}
