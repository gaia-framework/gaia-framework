import { expect } from 'chai';
import sinon from 'sinon';
import { UserSessionWebSocketController } from './UserSessionWebSocketController.js';
import type { LoggerService } from '../../../core/domain/ports/services/LoggerService.js';
import type { UserSessionPresenceService } from '../../../core/domain/ports/services/realtime/UserSessionPresenceService.js';
import { UserSessionSocketStore } from '../store/UserSessionSocketStore.js';
import type { SocketWrapper } from '../../../shared/types/SocketWrapper.js';
import type { UserEventBus } from '../../../core/domain/services/user-events/UserEventBus.js';
import type { UserEventStore } from '../../../core/domain/ports/repositories/users/UserEventStore.js';
import type { UserEvent } from '../../../core/domain/models/events/UserEvent.js';
import type { MetricsService } from '../../../core/domain/ports/metrics/MetricsService.js';

describe('UserSessionWebSocketController', () => {
  const buildUserEvent = (sequence: number, family: UserEvent['family'] = 'notification'): UserEvent => ({
    id: `event-${sequence}`,
    userId: 'user-1',
    sequence,
    family,
    type: family === 'conversation' ? 'conversation.metadata.updated' : 'notification.created',
    aggregateType: family === 'conversation' ? 'conversation' : 'notification',
    aggregateId: `${family}-${sequence}`,
    payloadVersion: 1,
    payload: family === 'conversation'
      ? {
        conversationId: `conversation-${sequence}`,
        reason: 'activity',
        summary: {
          id: `conversation-${sequence}`,
          title: 'Conversation',
          userId: 'user-1',
          model: 'openai/gpt-5.5',
        },
      }
      : {
        notification: {
          id: `notification-${sequence}`,
          userId: 'user-1',
          type: 'notification.created',
          title: 'Title',
          preview: 'Preview',
          read: false,
          archived: false,
          priority: 'normal',
          createdAt: new Date('2026-04-18T22:30:00.000Z'),
          updatedAt: new Date('2026-04-18T22:30:00.000Z'),
        },
      },
    occurredAt: new Date('2026-04-18T22:30:00.000Z'),
    createdAt: new Date('2026-04-18T22:30:00.000Z'),
  });

  const buildSocket = (send = sinon.stub()): SocketWrapper => ({
    connectionId: 'connection-1',
    userId: 'user-1',
    route: 'session',
    send,
    on: sinon.stub(),
    close: sinon.stub(),
  });

  const buildMetricsService = () => ({
    incrementRouteRequest: sinon.stub(),
    incrementModelRequest: sinon.stub(),
    recordRequestDuration: sinon.stub(),
    incrementError: sinon.stub(),
    incrementActiveRequests: sinon.stub(),
    decrementActiveRequests: sinon.stub(),
    recordRequestSize: sinon.stub(),
    recordResponseSize: sinon.stub(),
    incrementCounter: sinon.stub(),
    recordHistogram: sinon.stub(),
    addUpDownCounter: sinon.stub(),
    setGauge: sinon.stub(),
  }) as unknown as sinon.SinonStubbedInstance<MetricsService>;

  it('acknowledges accepted presence snapshots and binds the socket session metadata', async () => {
    const send = sinon.stub();
    const socket = buildSocket(send);
    const loggerService = {
      info: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const presenceService = {
      recordSnapshot: sinon.stub().resolves({
        accepted: true,
        snapshot: {
          userId: 'user-1',
          deviceId: 'device-1',
          sessionId: 'session-1',
          platform: 'web',
          clientClass: 'web',
          appState: 'foreground',
          activeConversationId: 'conversation-1',
          visibilityState: 'visible',
          hasFocus: true,
          lastInteractionAt: new Date('2026-04-18T22:30:00.000Z'),
          seq: 1,
          serverSeenAt: new Date('2026-04-18T22:30:05.000Z'),
        },
      }),
      listSnapshotsForUser: sinon.stub().resolves([]),
      removeSnapshot: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserSessionPresenceService>;
    const socketStore = new UserSessionSocketStore();
    const userEventBus = {
      subscribe: sinon.stub().resolves(() => {}),
      publish: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserEventBus>;
    const userEventStore = {
      append: sinon.stub(),
      getLatestSequence: sinon.stub().resolves(0),
      listAfter: sinon.stub().resolves([]),
      listPending: sinon.stub(),
      markDelivered: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<UserEventStore>;
    const metricsService = buildMetricsService();
    const controller = new UserSessionWebSocketController(loggerService, presenceService, socketStore, userEventBus, userEventStore, metricsService);

    await controller.handleConnection(socket);
    await controller.handleMessageReceived({
      type: 'presence.hello',
      payload: {
        deviceId: 'device-1',
        sessionId: 'session-1',
        platform: 'web',
        clientClass: 'web',
        appState: 'foreground',
        activeConversationId: 'conversation-1',
        visibilityState: 'visible',
        hasFocus: true,
        lastInteractionAt: '2026-04-18T22:30:00.000Z',
        seq: 1,
      },
    }, socket);

    expect(send.callCount).to.equal(2);
    const ackMessage = JSON.parse(send.secondCall.args[0]);
    expect(ackMessage.type).to.equal('ack');
    expect(ackMessage.payload.accepted).to.equal(true);
    expect(socket.deviceId).to.equal('device-1');
    expect(socket.sessionId).to.equal('session-1');
    expect(socket.conversationId).to.equal('conversation-1');
  });

  it('replays and streams user events after subscribe', async () => {
    const send = sinon.stub();
    const socket = buildSocket(send);
    const loggerService = {
      info: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const presenceService = {
      recordSnapshot: sinon.stub(),
      listSnapshotsForUser: sinon.stub().resolves([]),
      removeSnapshot: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserSessionPresenceService>;
    let liveListener: ((event: UserEvent) => void) | undefined;
    const userEventBus = {
      subscribe: sinon.stub().callsFake(async (_userId: string, listener: (event: UserEvent) => void) => {
        liveListener = listener;
        return () => {
          liveListener = undefined;
        };
      }),
      publish: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserEventBus>;
    const userEventStore = {
      append: sinon.stub(),
      getLatestSequence: sinon.stub().resolves(0),
      listAfter: sinon.stub()
        .onFirstCall().resolves([buildUserEvent(4), buildUserEvent(5)])
        .onSecondCall().resolves([]),
      listPending: sinon.stub(),
      markDelivered: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<UserEventStore>;
    const socketStore = new UserSessionSocketStore();
    const metricsService = buildMetricsService();
    const controller = new UserSessionWebSocketController(loggerService, presenceService, socketStore, userEventBus, userEventStore, metricsService);

    await controller.handleConnection(socket);
    await controller.handleMessageReceived({
      type: 'user_events.subscribe',
      payload: {
        afterSequence: 3,
      },
    }, socket);

    liveListener?.(buildUserEvent(6));

    expect(send.callCount).to.equal(5);
    expect(JSON.parse(send.secondCall.args[0])).to.deep.include({ type: 'user_events.event' });
    expect(JSON.parse(send.thirdCall.args[0]).payload.event.sequence).to.equal(5);
    expect(JSON.parse(send.getCall(3).args[0]).type).to.equal('user_events.replay');
    expect(JSON.parse(send.getCall(4).args[0]).payload.event.sequence).to.equal(6);
  });

  it('filters replay by family-specific cursors while scanning the shared sequence stream', async () => {
    const send = sinon.stub();
    const socket = buildSocket(send);
    const loggerService = {
      info: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const presenceService = {
      recordSnapshot: sinon.stub(),
      listSnapshotsForUser: sinon.stub().resolves([]),
      removeSnapshot: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserSessionPresenceService>;
    const userEventBus = {
      subscribe: sinon.stub().resolves(() => {}),
      publish: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserEventBus>;
    const userEventStore = {
      append: sinon.stub(),
      getLatestSequence: sinon.stub().resolves(6),
      listAfter: sinon.stub()
        .onFirstCall().resolves([
          buildUserEvent(3, 'insight'),
          buildUserEvent(4, 'notification'),
          buildUserEvent(5, 'notification'),
          buildUserEvent(6, 'conversation'),
        ])
        .onSecondCall().resolves([]),
      listPending: sinon.stub(),
      markDelivered: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<UserEventStore>;
    const socketStore = new UserSessionSocketStore();
    const metricsService = buildMetricsService();
    const controller = new UserSessionWebSocketController(loggerService, presenceService, socketStore, userEventBus, userEventStore, metricsService);

    await controller.handleConnection(socket);
    await controller.handleMessageReceived({
      type: 'user_events.subscribe',
      payload: {
        cursors: {
          conversation: 0,
          notification: 5,
        },
      },
    }, socket);

    expect(send.callCount).to.equal(3);
    expect(JSON.parse(send.secondCall.args[0]).payload.event.sequence).to.equal(6);
    expect(JSON.parse(send.thirdCall.args[0]).payload.cursors).to.deep.equal({
      conversation: 6,
      notification: 5,
    });
  });
});
