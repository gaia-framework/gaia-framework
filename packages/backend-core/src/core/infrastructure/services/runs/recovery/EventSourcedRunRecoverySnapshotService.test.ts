import { expect } from 'chai';
import sinon from 'sinon';
import { EventSourcedRunRecoverySnapshotService } from './EventSourcedRunRecoverySnapshotService.js';
import { RunEventRepository } from '../../../../domain/ports/repositories/runs/RunEventRepository.js';

describe('EventSourcedRunRecoverySnapshotService', () => {
  let sandbox: sinon.SinonSandbox;
  let runEventRepository: sinon.SinonStubbedInstance<RunEventRepository>;
  let service: EventSourcedRunRecoverySnapshotService;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    runEventRepository = {
      append: sandbox.stub().resolves(),
      list: sandbox.stub().resolves([]),
      deleteTerminalRunEventsOlderThan: sandbox.stub().resolves(0),
    } as unknown as sinon.SinonStubbedInstance<RunEventRepository>;

    service = new EventSourcedRunRecoverySnapshotService(runEventRepository);
  });

  afterEach(() => {
    sandbox.restore();
  });

  for (const firstSequence of [1, 2]) {
    it(`retains only the contiguous active prefix when history starts at ${firstSequence} and then skips a sequence`, async () => {
      const run = { id: 'run-gap', conversationId: 'conversation', triggerMessageId: 'trigger',
        userId: 'user', status: 'running' as const, engineType: 'native' as const,
        createdAt: new Date(), updatedAt: new Date() };
      const event = (sequence: number, delta: string) => ({ id: `event-${sequence}`,
        runId: run.id, sequence, type: 'message.delta', payload: { delta }, createdAt: new Date() });
      const events = [event(firstSequence, 'first'), event(firstSequence + 2, 'last')];

      runEventRepository.list.resolves(events);

      const snapshot = await service.getSnapshot(run);

      expect(snapshot.latestSequence).to.equal(firstSequence === 1 ? 1 : 0);
      expect(snapshot.partialMessage?.contentItems ?? []).to.deep.equal(firstSequence === 1
        ? [{ type: 'text', contentItemId: 'gaia_text_1', text: 'first' }] : []);
      runEventRepository.list.resolves([event(1, 'first'), event(2, 'second'), event(3, 'last')]);

      const recovered = await service.getSnapshot(run);

      expect(recovered.latestSequence).to.equal(3);
      expect(recovered.partialMessage?.contentItems).to.deep.equal([
        { type: 'text', contentItemId: 'gaia_text_1', text: 'firstsecondlast' },
      ]);
    });
  }

  it('reconstructs partial text and reasoning from persisted delta events', async () => {
    runEventRepository.list.resolves([
      {
        id: 'event-1',
        runId: 'run-1',
        sequence: 1,
        type: 'message.delta',
        payload: { delta: 'Hello' },
        createdAt: new Date('2026-04-12T10:00:00.000Z'),
      },
      {
        id: 'event-2',
        runId: 'run-1',
        sequence: 2,
        type: 'message.reasoning_text.delta',
        payload: { delta: 'Thinking' },
        createdAt: new Date('2026-04-12T10:00:01.000Z'),
      },
      {
        id: 'event-3',
        runId: 'run-1',
        sequence: 3,
        type: 'message.delta',
        payload: { delta: ' world' },
        createdAt: new Date('2026-04-12T10:00:02.000Z'),
      },
    ] as any);

    const snapshot = await service.getSnapshot({
      id: 'run-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'message-1',
      userId: 'user-1',
      status: 'running',
      engineType: 'native',
      createdAt: new Date('2026-04-12T10:00:00.000Z'),
      updatedAt: new Date('2026-04-12T10:00:02.000Z'),
    });

    expect(snapshot).to.deep.equal({
      runId: 'run-1',
      conversationId: 'conversation-1',
      status: 'running',
      latestSequence: 3,
      partialMessage: {
        messageId: null,
        contentItems: [
          { type: 'text', contentItemId: 'gaia_text_1', text: 'Hello world' },
          { type: 'reasoning_text', text: 'Thinking' },
        ],
      },
      resultMessageId: null,
      errorMessage: null,
      errorCode: null,
      errorRetryable: null,
    });
  });

  it('prefers the completed assistant message payload when available', async () => {
    runEventRepository.list.resolves([
      {
        id: 'event-1',
        runId: 'run-2',
        sequence: 7,
        type: 'message.completed',
        payload: {
          message: {
            id: 'assistant-message-1',
            role: 'assistant',
            content: [
              { type: 'reasoning_text', text: 'Reasoning block' },
              { type: 'text', contentItemId: 'gaia_text_1', text: 'Final partial answer' },
            ],
          },
        },
        createdAt: new Date('2026-04-12T10:05:00.000Z'),
      },
      {
        id: 'event-2',
        runId: 'run-2',
        sequence: 8,
        type: 'run.completed',
        payload: {
          runId: 'run-2',
          resultMessageId: 'assistant-message-1',
        },
        createdAt: new Date('2026-04-12T10:05:01.000Z'),
      },
    ] as any);

    const snapshot = await service.getSnapshot({
      id: 'run-2',
      conversationId: 'conversation-2',
      triggerMessageId: 'message-2',
      userId: 'user-2',
      status: 'completed',
      engineType: 'native',
      resultMessageId: 'assistant-message-1',
      createdAt: new Date('2026-04-12T10:05:00.000Z'),
      updatedAt: new Date('2026-04-12T10:05:01.000Z'),
      completedAt: new Date('2026-04-12T10:05:01.000Z'),
    });

    expect(snapshot).to.deep.equal({
      runId: 'run-2',
      conversationId: 'conversation-2',
      status: 'completed',
      latestSequence: 8,
      partialMessage: {
        messageId: 'assistant-message-1',
        contentItems: [
          { type: 'reasoning_text', text: 'Reasoning block' },
          { type: 'text', contentItemId: 'gaia_text_1', text: 'Final partial answer' },
        ],
      },
      resultMessageId: 'assistant-message-1',
      errorMessage: null,
      errorCode: null,
      errorRetryable: null,
    });
  });

  it('returns an empty partial snapshot for runs that have not emitted assistant output', async () => {
    runEventRepository.list.resolves([
      {
        id: 'event-1',
        runId: 'run-3',
        sequence: 1,
        type: 'run.created',
        payload: { runId: 'run-3' },
        createdAt: new Date('2026-04-12T10:10:00.000Z'),
      },
    ] as any);

    const snapshot = await service.getSnapshot({
      id: 'run-3',
      conversationId: 'conversation-3',
      triggerMessageId: 'message-3',
      userId: 'user-3',
      status: 'queued',
      statusDetail: 'queued_backpressure',
      engineType: 'native',
      errorMessage: 'still queued',
      createdAt: new Date('2026-04-12T10:10:00.000Z'),
      updatedAt: new Date('2026-04-12T10:10:00.000Z'),
    });

    expect(snapshot).to.deep.equal({
      runId: 'run-3',
      conversationId: 'conversation-3',
      status: 'queued',
      statusDetail: 'queued_backpressure',
      latestSequence: 1,
      partialMessage: null,
      resultMessageId: null,
      errorMessage: 'still queued',
      errorCode: null,
      errorRetryable: null,
    });
  });
});
