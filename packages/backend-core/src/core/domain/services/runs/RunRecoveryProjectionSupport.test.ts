import { expect } from 'chai';
import {
  buildRunRecoveryProjectionFromSnapshot,
  buildRunRecoverySnapshotFromProjection,
  createBaseRunRecoveryProjection,
  foldRunRecoveryProjection,
} from './RunRecoveryProjectionSupport.js';
import type { Run } from '../../models/runs/Run.js';
import type { RunEvent } from '../../models/runs/RunEvent.js';
import type { ToolInvocationContentItem } from '../../models/messages/Message.js';

const baseDate = new Date('2026-05-04T12:00:00.000Z');

function makeRun(overrides: Partial<Run> = {}): Run {
  return {
    id: 'run-1',
    conversationId: 'conversation-1',
    triggerMessageId: 'message-user-1',
    userId: 'user-1',
    status: 'running',
    engineType: 'native',
    createdAt: baseDate,
    updatedAt: baseDate,
    ...overrides,
  } as Run;
}

function makeEvent(overrides: Partial<RunEvent>): RunEvent {
  return {
    id: `event-${overrides.sequence ?? 1}`,
    runId: 'run-1',
    sequence: overrides.sequence ?? 1,
    type: overrides.type ?? 'message.delta',
    payload: overrides.payload ?? {},
    createdAt: overrides.createdAt ?? new Date('2026-05-04T12:00:01.000Z'),
    ...overrides,
  } as RunEvent;
}

function makeToolInvocation(overrides: Partial<ToolInvocationContentItem> = {}): ToolInvocationContentItem {
  return {
    type: 'tool_invocation',
    toolInvocationId: 'ti_1',
    contentItemId: 'gaia_tool_invocation_1',
    toolId: 'demo-tool',
    functionName: 'demo_function',
    status: 'started',
    displayArguments: {
      value: { city: 'Seattle' },
      redactions: [],
      collapsed: [],
    },
    ...overrides,
  };
}

describe('RunRecoveryProjectionSupport', () => {
  it('upserts tool invocation updates into the recovery projection', () => {
    const run = makeRun();
    const projection = createBaseRunRecoveryProjection(run);
    const started = makeToolInvocation({ status: 'started' });
    const completed = makeToolInvocation({
      status: 'completed',
      displayResult: {
        value: { ok: true },
        redactions: [],
        collapsed: [],
      },
    });

    const afterStarted = foldRunRecoveryProjection(
      projection,
      run,
      makeEvent({
        sequence: 1,
        type: 'message.tool_invocation.updated',
        payload: { toolInvocation: started },
      }),
    );
    const afterCompleted = foldRunRecoveryProjection(
      afterStarted,
      run,
      makeEvent({
        sequence: 2,
        type: 'message.tool_invocation.updated',
        payload: { toolInvocation: completed },
      }),
    );

    expect(afterCompleted.partialContentItems).to.deep.equal([completed]);
    expect(afterCompleted.latestSequence).to.equal(2);
  });

  it('preserves ordered display content from completed messages', () => {
    const run = makeRun({ resultMessageId: 'message-assistant-1' });
    const firstToolInvocation = makeToolInvocation({ toolInvocationId: 'ti_1', contentItemId: 'gaia_tool_invocation_1' });
    const secondToolInvocation = makeToolInvocation({
      toolInvocationId: 'ti_2',
      contentItemId: 'gaia_tool_invocation_2',
      functionName: 'other_function',
      status: 'completed',
    });

    const projection = foldRunRecoveryProjection(
      createBaseRunRecoveryProjection(run),
      run,
      makeEvent({
        sequence: 3,
        type: 'message.completed',
        payload: {
          message: {
            id: 'message-assistant-1',
            content: [
              { type: 'reasoning_text', text: 'I need a tool.' },
              { type: 'intermediate_text', contentItemId: 'msg-commentary-1', text: 'Checking the first thing.' },
              firstToolInvocation,
              { type: 'intermediate_text', contentItemId: 'msg-commentary-2', text: 'Checking the second thing.' },
              secondToolInvocation,
              { type: 'text', contentItemId: 'gaia_text_1', text: 'Done.' },
            ],
          },
        },
      }),
    );

    expect(projection.partialMessageId).to.equal('message-assistant-1');
    expect(projection.partialContentItems).to.deep.equal([
      { type: 'reasoning_text', text: 'I need a tool.' },
      { type: 'intermediate_text', contentItemId: 'msg-commentary-1', text: 'Checking the first thing.' },
      firstToolInvocation,
      { type: 'intermediate_text', contentItemId: 'msg-commentary-2', text: 'Checking the second thing.' },
      secondToolInvocation,
      { type: 'text', contentItemId: 'gaia_text_1', text: 'Done.' },
    ]);
  });

  it('preserves multiple reasoning content items as separate ordered recovery content', () => {
    const run = makeRun({ resultMessageId: 'message-assistant-2' });

    const projection = foldRunRecoveryProjection(
      createBaseRunRecoveryProjection(run),
      run,
      makeEvent({
        sequence: 4,
        type: 'message.completed',
        payload: {
          message: {
            id: 'message-assistant-2',
            content: [
              { type: 'reasoning_text', text: 'First reasoning block.' },
              { type: 'intermediate_text', contentItemId: 'msg-commentary-1', text: 'Checking a tool.' },
              { type: 'reasoning_text', text: 'Second reasoning block.' },
              { type: 'text', contentItemId: 'gaia_text_1', text: 'Done.' },
            ],
          },
        },
      }),
    );

    expect(projection.partialContentItems).to.deep.equal([
      { type: 'reasoning_text', text: 'First reasoning block.' },
      { type: 'intermediate_text', contentItemId: 'msg-commentary-1', text: 'Checking a tool.' },
      { type: 'reasoning_text', text: 'Second reasoning block.' },
      { type: 'text', contentItemId: 'gaia_text_1', text: 'Done.' },
    ]);
  });

  it('folds assistant text deltas into a stable text content item', () => {
    const run = makeRun();
    const events = [
      makeEvent({
        sequence: 1,
        type: 'message.delta',
        payload: { contentItemId: 'gaia_text_1', delta: 'Hello' },
      }),
      makeEvent({
        sequence: 2,
        type: 'message.delta',
        payload: { contentItemId: 'gaia_text_1', delta: ' world' },
      }),
    ];

    const projection = events.reduce(
      (currentProjection, event) => foldRunRecoveryProjection(currentProjection, run, event),
      createBaseRunRecoveryProjection(run),
    );

    expect(projection.partialContentItems).to.deep.equal([
      { type: 'text', contentItemId: 'gaia_text_1', text: 'Hello world' },
    ]);
  });

  it('reclassifies a streamed text item as intermediate without duplicating it', () => {
    const run = makeRun();
    const events = [
      makeEvent({
        sequence: 1,
        type: 'message.delta',
        payload: { contentItemId: 'gaia_text_1', delta: 'Preparing the tool call.' },
      }),
      makeEvent({
        sequence: 2,
        type: 'message.intermediate.completed',
        payload: {
          message: {
            content: [{
              type: 'intermediate_text',
              contentItemId: 'gaia_text_1',
              text: 'Preparing the tool call.',
            }],
          },
        },
      }),
    ];

    const projection = events.reduce(
      (currentProjection, event) => foldRunRecoveryProjection(currentProjection, run, event),
      createBaseRunRecoveryProjection(run),
    );

    expect(projection.partialContentItems).to.deep.equal([{
      type: 'intermediate_text',
      contentItemId: 'gaia_text_1',
      text: 'Preparing the tool call.',
    }]);
  });

  it('promotes each reasoning done event to a separate ordered recovery content item', () => {
    const run = makeRun();
    const firstProjection = foldRunRecoveryProjection(
      createBaseRunRecoveryProjection(run),
      run,
      makeEvent({
        sequence: 1,
        type: 'message.reasoning_text.done',
        payload: {
          event: 'message.reasoning_text.done',
          type: 'message.reasoning_text.done',
          text: 'First reasoning block.',
        },
      }),
    );

    const projection = foldRunRecoveryProjection(
      firstProjection,
      run,
      makeEvent({
        sequence: 2,
        type: 'message.reasoning_text.done',
        payload: {
          event: 'message.reasoning_text.done',
          type: 'message.reasoning_text.done',
          text: 'Second reasoning block.',
        },
      }),
    );

    expect(projection.partialContentItems).to.deep.equal([
      { type: 'reasoning_text', text: 'First reasoning block.' },
      { type: 'reasoning_text', text: 'Second reasoning block.' },
    ]);
  });

  it('stores in-progress reasoning deltas in ordered recovery content items', () => {
    const run = makeRun();
    const afterDelta = foldRunRecoveryProjection(
      createBaseRunRecoveryProjection(run),
      run,
      makeEvent({
        sequence: 1,
        type: 'message.reasoning_text.delta',
        payload: { contentItemId: 'provider_reasoning_1', delta: 'Thinking' },
      }),
    );

    const projection = foldRunRecoveryProjection(
      afterDelta,
      run,
      makeEvent({
        sequence: 2,
        type: 'message.reasoning_text.done',
        payload: {
          event: 'message.reasoning_text.done',
          type: 'message.reasoning_text.done',
          contentItemId: 'provider_reasoning_1',
          text: 'Thinking through the answer.',
        },
      }),
    );

    expect(projection.partialContentItems).to.deep.equal([
      { type: 'reasoning_text', contentItemId: 'provider_reasoning_1', text: 'Thinking through the answer.' },
    ]);
  });

  for (const type of ['run.waiting_for_subagents', 'run.waiting_for_voice_context'] as const) {
    it(`does not multiply reasoning on repeated ${type} checkpoints`, () => {
      const run = makeRun();
      const first = { type: 'reasoning_text', contentItemId: 'gaia_reasoning_1', text: 'Summary.' };
      const second = { ...first, contentItemId: 'gaia_reasoning_3' };
      const tool = makeToolInvocation({ status: 'completed' });
      let projection = foldRunRecoveryProjection(createBaseRunRecoveryProjection(run), run,
        makeEvent({ sequence: 1, type: 'message.reasoning_text.done', payload: first }));
      for (let sequence = 2; sequence <= 6; sequence++) {
        projection = foldRunRecoveryProjection(projection, run, makeEvent({
          sequence, type, payload: { contentItems: [first, tool, second] },
        }));
      }
      expect(projection.partialContentItems).to.deep.equal([first, tool, second]);
    });
  }

  it('keeps reasoning deltas with different content item ids separate', () => {
    const run = makeRun();
    const events = [
      makeEvent({
        sequence: 1,
        type: 'message.reasoning_text.delta',
        payload: { contentItemId: 'provider_reasoning_1', delta: 'First' },
      }),
      makeEvent({
        sequence: 2,
        type: 'message.reasoning_text.done',
        payload: { contentItemId: 'provider_reasoning_1', text: 'First summary.' },
      }),
      makeEvent({
        sequence: 3,
        type: 'message.reasoning_text.delta',
        payload: { contentItemId: 'provider_reasoning_2', delta: 'Second' },
      }),
      makeEvent({
        sequence: 4,
        type: 'message.reasoning_text.done',
        payload: { contentItemId: 'provider_reasoning_2', text: 'Second summary.' },
      }),
    ];

    const projection = events.reduce(
      (current, event) => foldRunRecoveryProjection(current, run, event),
      createBaseRunRecoveryProjection(run),
    );

    expect(projection.partialContentItems).to.deep.equal([
      { type: 'reasoning_text', contentItemId: 'provider_reasoning_1', text: 'First summary.' },
      { type: 'reasoning_text', contentItemId: 'provider_reasoning_2', text: 'Second summary.' },
    ]);
  });

  it('folds intermediate chunks and tool invocations in event order', () => {
    const run = makeRun();
    const firstToolInvocation = makeToolInvocation({ toolInvocationId: 'ti_1', contentItemId: 'gaia_tool_invocation_1' });
    const secondToolInvocation = makeToolInvocation({
      toolInvocationId: 'ti_2',
      contentItemId: 'gaia_tool_invocation_2',
      functionName: 'other_function',
      status: 'started',
    });

    const events = [
      makeEvent({
        sequence: 1,
        type: 'message.intermediate.completed',
        payload: {
          message: {
            content: [{ type: 'intermediate_text', contentItemId: 'msg-commentary-1', text: 'Checking the first thing.' }],
          },
        },
      }),
      makeEvent({
        sequence: 2,
        type: 'message.tool_invocation.updated',
        payload: { toolInvocation: firstToolInvocation },
      }),
      makeEvent({
        sequence: 3,
        type: 'message.intermediate.completed',
        payload: {
          message: {
            content: [{ type: 'intermediate_text', contentItemId: 'msg-commentary-2', text: 'Checking the second thing.' }],
          },
        },
      }),
      makeEvent({
        sequence: 4,
        type: 'message.tool_invocation.updated',
        payload: { toolInvocation: secondToolInvocation },
      }),
    ];

    const projection = events.reduce(
      (currentProjection, event) => foldRunRecoveryProjection(currentProjection, run, event),
      createBaseRunRecoveryProjection(run),
    );

    expect(projection.partialContentItems).to.deep.equal([
      { type: 'intermediate_text', contentItemId: 'msg-commentary-1', text: 'Checking the first thing.' },
      firstToolInvocation,
      { type: 'intermediate_text', contentItemId: 'msg-commentary-2', text: 'Checking the second thing.' },
      secondToolInvocation,
    ]);
  });

  it('round-trips snapshot content items through recovery projections', () => {
    const run = makeRun();
    const toolInvocation = makeToolInvocation({ status: 'requires_approval' });

    const projection = buildRunRecoveryProjectionFromSnapshot(run, {
      runId: run.id,
      conversationId: run.conversationId,
      status: 'running',
      latestSequence: 9,
      partialMessage: {
        messageId: null,
        contentItems: [toolInvocation],
      },
      resultMessageId: null,
      errorMessage: null,
    });
    const snapshot = buildRunRecoverySnapshotFromProjection(projection);

    expect(snapshot.partialMessage).to.deep.include({ messageId: null });
    expect(snapshot.partialMessage?.contentItems).to.deep.equal([toolInvocation]);
  });
});
