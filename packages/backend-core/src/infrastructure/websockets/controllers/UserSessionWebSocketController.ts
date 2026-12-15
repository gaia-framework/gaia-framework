import { inject, injectable } from 'inversify';
import type { LoggerService } from '../../../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../../../core/infrastructure/di/types.js';
import { SocketWrapper } from '../../../shared/types/SocketWrapper.js';
import { WebSocketMessage } from '../types/types.js';
import { UserSessionSocketStore } from '../store/UserSessionSocketStore.js';
import {
  userSessionPingEnvelopeSchema,
  userSessionPresenceEnvelopeSchema,
  userSessionUserEventsSubscribeEnvelopeSchema,
} from '../types/UserSessionMessages.js';
import { RootTypes } from '../../di/types.js';
import type { UserSessionPresenceService } from '../../../core/domain/ports/services/realtime/UserSessionPresenceService.js';
import type { UserEventBus } from '../../../core/domain/services/user-events/UserEventBus.js';
import type { UserEventStore } from '../../../core/domain/ports/repositories/users/UserEventStore.js';
import type { UserEvent, UserEventFamily } from '../../../core/domain/models/events/UserEvent.js';
import type { MetricsService } from '../../../core/domain/ports/metrics/MetricsService.js';
import { hashTelemetryIdentifier, resolveSocketClientClass, type TelemetryClientClass } from '../../../core/infrastructure/services/telemetry/TelemetryContextUtils.js';

type UserEventCursorMap = Record<Exclude<UserEventFamily, 'insight'>, number> & { insight?: number };

@injectable()
export class UserSessionWebSocketController {
  private readonly userEventSubscriptions = new Map<string, {
    unsubscribe: () => void;
    cursors: UserEventCursorMap;
    replayAfterSequence: number;
    replaying: boolean;
    bufferedEvents: UserEvent[];
  }>();

  constructor(
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.UserSessionPresenceService)
    private readonly userSessionPresenceService: UserSessionPresenceService,
    @inject(RootTypes.UserSessionSocketStore)
    private readonly userSessionSocketStore: UserSessionSocketStore,
    @inject(CoreTypes.UserEventBus)
    private readonly userEventBus: UserEventBus,
    @inject(CoreTypes.UserEventStore)
    private readonly userEventStore: UserEventStore,
    @inject(CoreTypes.MetricsService)
    private readonly metricsService: MetricsService,
  ) {}

  async handleConnection(socket: SocketWrapper): Promise<void> {
    this.userSessionSocketStore.set(socket);
    this.refreshSessionConnectionGauges();
    this.loggerService.info('[UserSessionWebSocketController] User session socket connected', {
      connectionId: socket.connectionId,
      client: resolveSocketClientClass(socket),
      userHash: hashTelemetryIdentifier(socket.userId),
      sessionId: socket.sessionId ?? null,
      route: socket.route,
    });

    this.send(socket, {
      type: 'session.connected',
      payload: {
        connectionId: socket.connectionId,
        route: socket.route,
        serverTime: new Date().toISOString(),
        capabilities: ['presence', 'ping', 'user_events'],
      },
    });
  }

  async handleClose(socket: SocketWrapper): Promise<void> {
    await this.unsubscribeUserEvents(socket.connectionId);
    this.userSessionSocketStore.remove(socket.connectionId);
    this.refreshSessionConnectionGauges();

    if (socket.deviceId && socket.sessionId) {
      await this.userSessionPresenceService.removeSnapshot(socket.userId, socket.deviceId, socket.sessionId);
    }

    this.metricsService.incrementCounter('session_disconnects_total', 1, {
      client: resolveSocketClientClass(socket),
      reason: 'socket_closed',
    });

    this.loggerService.info('[UserSessionWebSocketController] User session socket closed', {
      connectionId: socket.connectionId,
      client: resolveSocketClientClass(socket),
      userHash: hashTelemetryIdentifier(socket.userId),
      deviceId: socket.deviceId ?? null,
      sessionId: socket.sessionId ?? null,
    });
  }

  async handleMessageReceived(message: WebSocketMessage, socket: SocketWrapper): Promise<void> {
    const parsedMessage = this.parseMessage(message);

    if (!parsedMessage || typeof parsedMessage !== 'object' || Array.isArray(parsedMessage)) {
      this.sendError(socket, 'invalid_message', 'Expected a JSON object message');
      return;
    }

    const pingEnvelope = userSessionPingEnvelopeSchema.safeParse(parsedMessage);
    if (pingEnvelope.success) {
      this.send(socket, {
        type: 'pong',
        payload: {
          serverTime: new Date().toISOString(),
          clientTime: pingEnvelope.data.payload?.clientTime ?? null,
        },
      });
      return;
    }

    const userEventsSubscribeEnvelope = userSessionUserEventsSubscribeEnvelopeSchema.safeParse(parsedMessage);
    if (userEventsSubscribeEnvelope.success) {
      const payload = userEventsSubscribeEnvelope.data.payload;
      const cursors = this.normalizeRequestedCursors(payload?.afterSequence ?? 0, payload?.cursors);
      await this.subscribeUserEvents(socket, cursors, payload?.cursors ? 'family_cursors' : 'legacy_after_sequence');
      return;
    }

    const presenceEnvelope = userSessionPresenceEnvelopeSchema.safeParse(parsedMessage);
    if (!presenceEnvelope.success) {
      if ((parsedMessage as { type?: unknown }).type && String((parsedMessage as { type?: unknown }).type).startsWith('presence.')) {
        this.loggerService.warn('[UserSessionWebSocketController] Invalid presence payload rejected', {
          connectionId: socket.connectionId,
          userId: socket.userId,
          route: socket.route,
          rawType: (parsedMessage as { type?: unknown }).type ?? null,
          issues: presenceEnvelope.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
            code: issue.code,
          })),
        });
      }

      this.sendError(socket, 'unsupported_message', 'Unsupported session websocket message');
      return;
    }

    const { type, payload } = presenceEnvelope.data;
    const recordResult = await this.userSessionPresenceService.recordSnapshot({
      userId: socket.userId,
      deviceId: payload.deviceId,
      sessionId: payload.sessionId,
      platform: payload.platform,
      clientClass: payload.clientClass,
      appState: payload.appState,
      activeConversationId: payload.activeConversationId,
      visibilityState: payload.visibilityState,
      hasFocus: payload.hasFocus,
      lastInteractionAt: payload.lastInteractionAt ? new Date(payload.lastInteractionAt) : null,
      seq: payload.seq,
    });

    if (recordResult.accepted) {
      socket.deviceId = payload.deviceId;
      socket.sessionId = payload.sessionId;
      socket.platform = payload.platform;
      socket.conversationId = payload.activeConversationId ?? undefined;
      this.userSessionSocketStore.set(socket);

      this.loggerService.debug('[UserSessionWebSocketController] Accepted presence snapshot', {
        connectionId: socket.connectionId,
        userId: socket.userId,
        deviceId: payload.deviceId,
        sessionId: payload.sessionId,
        seq: payload.seq,
        messageType: type,
      });
    } else {
      this.loggerService.debug('[UserSessionWebSocketController] Rejected presence snapshot', {
        connectionId: socket.connectionId,
        userId: socket.userId,
        deviceId: payload.deviceId,
        sessionId: payload.sessionId,
        seq: payload.seq,
        messageType: type,
        reason: recordResult.reason ?? 'unknown',
      });
    }

    this.send(socket, {
      type: 'ack',
      payload: {
        ackedType: type,
        accepted: recordResult.accepted,
        reason: recordResult.reason ?? null,
        seq: payload.seq,
        serverTime: recordResult.snapshot.serverSeenAt.toISOString(),
      },
    });
  }

  private parseMessage(message: WebSocketMessage): Record<string, unknown> | null {
    if (typeof message === 'string') {
      try {
        return JSON.parse(message) as Record<string, unknown>;
      } catch {
        return null;
      }
    }

    if (Buffer.isBuffer(message)) {
      return null;
    }

    return message as Record<string, unknown>;
  }

  private send(socket: SocketWrapper, payload: Record<string, unknown>): void {
    socket.send(JSON.stringify(payload));
  }

  private sendError(socket: SocketWrapper, code: string, message: string): void {
    this.send(socket, {
      type: 'error',
      payload: {
        code,
        message,
        serverTime: new Date().toISOString(),
      },
    });
  }

  private async subscribeUserEvents(
    socket: SocketWrapper,
    requestedCursors: UserEventCursorMap,
    mode: 'legacy_after_sequence' | 'family_cursors',
  ): Promise<void> {
    await this.unsubscribeUserEvents(socket.connectionId);

    const client = resolveSocketClientClass(socket);
    const replayStartedAt = Date.now();
    const initialReplayAfterSequence = this.getReplayAfterSequence(requestedCursors);
    const latestConversationSequence = await this.userEventStore.getLatestSequence(socket.userId, 'conversation');
    const latestNotificationSequence = await this.userEventStore.getLatestSequence(socket.userId, 'notification');

    this.metricsService.incrementCounter('user_events_subscribe_total', 1, {
      client,
      mode,
    });
    this.metricsService.recordHistogram('user_events_cursor_lag', Math.max(0, latestConversationSequence - requestedCursors.conversation), {
      client,
      family: 'conversation',
    });
    this.metricsService.recordHistogram('user_events_cursor_lag', Math.max(0, latestNotificationSequence - requestedCursors.notification), {
      client,
      family: 'notification',
    });

    this.loggerService.info('[UserSessionWebSocketController] Starting user-event subscribe replay', {
      client,
      connectionId: socket.connectionId,
      sessionId: socket.sessionId ?? null,
      requestedCursors,
      mode,
      replayAfterSequence: initialReplayAfterSequence,
      latestCursors: {
        conversation: latestConversationSequence,
        notification: latestNotificationSequence,
      },
    });

    const subscriptionState = {
      unsubscribe: () => {},
      cursors: { ...requestedCursors },
      replayAfterSequence: initialReplayAfterSequence,
      replaying: true,
      bufferedEvents: [] as UserEvent[],
    };

    const unsubscribe = await this.userEventBus.subscribe(socket.userId, (event) => {
      const activeSubscription = this.userEventSubscriptions.get(socket.connectionId);
      if (activeSubscription !== subscriptionState || !this.shouldDeliverEvent(event, subscriptionState.cursors)) {
        return;
      }

      if (subscriptionState.replaying) {
        subscriptionState.bufferedEvents.push(event);
        return;
      }

      this.sendUserEvent(socket, event, false);
      subscriptionState.cursors[event.family] = event.sequence;
    });

    subscriptionState.unsubscribe = unsubscribe;
    this.userEventSubscriptions.set(socket.connectionId, subscriptionState);

    let replayedCount = 0;
    while (this.userEventSubscriptions.get(socket.connectionId) === subscriptionState) {
      const replayBatch = await this.userEventStore.listAfter(socket.userId, subscriptionState.replayAfterSequence, { limit: 250 });
      if (replayBatch.length === 0) {
        break;
      }

      this.metricsService.incrementCounter('user_events_replay_batches_total', 1, {
        client,
      });

      for (const event of replayBatch) {
        if (this.userEventSubscriptions.get(socket.connectionId) !== subscriptionState) {
          return;
        }

        subscriptionState.replayAfterSequence = event.sequence;

        if (!this.shouldDeliverEvent(event, subscriptionState.cursors)) {
          continue;
        }

        this.sendUserEvent(socket, event, true);
        subscriptionState.cursors[event.family] = event.sequence;
        replayedCount += 1;
        this.metricsService.incrementCounter('user_events_replay_events_total', 1, {
          client,
          family: event.family,
        });
      }

      if (replayBatch.length < 250) {
        break;
      }
    }

    if (this.userEventSubscriptions.get(socket.connectionId) !== subscriptionState) {
      return;
    }

    subscriptionState.replaying = false;

    const bufferedEvents = [...subscriptionState.bufferedEvents]
      .sort((left, right) => left.sequence - right.sequence);
    subscriptionState.bufferedEvents.length = 0;

    for (const event of bufferedEvents) {
      if (!this.shouldDeliverEvent(event, subscriptionState.cursors)) {
        continue;
      }

      this.sendUserEvent(socket, event, false);
      subscriptionState.cursors[event.family] = event.sequence;
    }

    this.send(socket, {
      type: 'user_events.replay',
      payload: {
        cursors: subscriptionState.cursors,
        replayedCount,
        lastSequence: Math.max(
          subscriptionState.cursors.conversation,
          subscriptionState.cursors.notification,
          subscriptionState.cursors.insight ?? 0,
        ),
        completed: true,
        serverTime: new Date().toISOString(),
      },
    });

    this.metricsService.recordHistogram('user_events_replay_size', replayedCount, {
      client,
      mode,
    });
    this.loggerService.info('[UserSessionWebSocketController] Completed user-event replay', {
      client,
      connectionId: socket.connectionId,
      sessionId: socket.sessionId ?? null,
      requestedCursors,
      resultingCursors: subscriptionState.cursors,
      replayAfterSequence: initialReplayAfterSequence,
      replayedCount,
      durationMs: Date.now() - replayStartedAt,
    });
  }

  private normalizeRequestedCursors(
    afterSequence: number,
    cursors?: Partial<Record<UserEventFamily, number>>,
  ): UserEventCursorMap {
    return {
      conversation: cursors?.conversation ?? afterSequence,
      notification: cursors?.notification ?? afterSequence,
      ...(cursors?.insight !== undefined && { insight: cursors.insight }),
    };
  }

  private getReplayAfterSequence(cursors: UserEventCursorMap): number {
    return Math.min(cursors.conversation, cursors.notification, cursors.insight ?? Infinity);
  }

  private shouldDeliverEvent(event: UserEvent, cursors: UserEventCursorMap): boolean {
    const cursor = cursors[event.family];
    return cursor !== undefined && event.sequence > cursor;
  }

  private async unsubscribeUserEvents(connectionId: string): Promise<void> {
    const existingSubscription = this.userEventSubscriptions.get(connectionId);
    if (!existingSubscription) {
      return;
    }

    this.userEventSubscriptions.delete(connectionId);

    try {
      existingSubscription.unsubscribe();
    } catch {
      // no-op
    }
  }

  private sendUserEvent(socket: SocketWrapper, event: UserEvent, replayed: boolean): void {
    this.send(socket, {
      type: 'user_events.event',
      payload: {
        replayed,
        event: {
          ...event,
          occurredAt: event.occurredAt.toISOString(),
          createdAt: event.createdAt.toISOString(),
        },
      },
    });
  }

  private refreshSessionConnectionGauges(): void {
    const counts: Record<TelemetryClientClass, number> = {
      web: 0,
      mobile: 0,
      desktop: 0,
      unknown: 0,
    };

    for (const socket of this.userSessionSocketStore.values()) {
      counts[resolveSocketClientClass(socket)] += 1;
    }

    for (const [client, value] of Object.entries(counts)) {
      this.metricsService.setGauge('session_connections_open', value, { client });
    }
  }
}
