import { expect } from 'chai';
import type { ContentItem, ToolInvocationContentItem } from '../../models/messages/Message.js';
import type { RunEvent } from '../../models/runs/RunEvent.js';
import { projectMessageContentForDelivery, projectToolInvocationForDelivery } from './MessageContentDeliveryProjection.js';
import { projectRunEventForDelivery, projectRunRecoveryForDelivery } from '../runs/RunEventDeliveryProjection.js';

const safeStart = { version: 1, runId: '11111111-1111-4111-8111-111111111111', status: 'running' };

function invocation(value: unknown, functionName = 'workspace_gui_get_vnc_password'): ToolInvocationContentItem {
  return { type: 'tool_invocation', toolId: 'workspace', toolInvocationId: 'invocation', functionName,
    contentItemId: 'content', status: 'completed', displayArguments: { value: { workspaceId: 'workspace' } },
    displayResult: { value, redactions: [{ path: 'legacy-private', reason: 'legacy-private' }],
      collapsed: [{ path: 'legacy-private', label: 'legacy-private', reason: 'legacy-private' }] } };
}

function assertWithheld(value: unknown): void {
  expect(JSON.stringify(value)).not.to.contain('legacy-private');
  expect(JSON.stringify(value)).to.contain('sensitive_tool_result_withheld');
}

describe('Reasoning history delivery', () => {
  it('discards exact checkpoint replays and separates reused IDs in history and event payloads', () => {
    const first = { type: 'reasoning_text' as const, contentItemId: 'gaia_reasoning_1', text: 'First' };
    const second = { ...first, text: 'Second' };
    const distinct = { ...first, contentItemId: 'gaia_reasoning_2' };
    const anonymous = { type: 'reasoning_text' as const, text: 'First' };
    const content = [first, invocation({}, 'lookup'), first, second, first, second, distinct, anonymous];
    const delivered = projectMessageContentForDelivery(content);
    expect(delivered).to.deep.equal([
      first, content[1], { ...second, contentItemId: 'gaia_recovered_reasoning_1' }, distinct, anonymous,
    ]);
    expect(projectMessageContentForDelivery(delivered)).to.deep.equal(delivered);
    // Raw source links require a separate permission check even when restoring team history.
    const message = { content, conversationSources: [{ conversationId: 'revoked' }] };
    const event = { type: 'message.completed', payload: { message } } as RunEvent;
    expect(projectRunEventForDelivery(event).payload).to.deep.equal({ message: { content: delivered } });
    expect(message.conversationSources).to.have.length(1);
    expect(second.contentItemId).to.equal(first.contentItemId);
    expect(content).to.have.length(8);
  });
});

describe('GUI public display projection', () => {
  for (const [label, value, functionName] of [
    ['scalar', 'legacy-private', 'workspace_gui_get_vnc_password'],
    ['object', { connection: 'legacy-private' }, 'workspace_gui_get_vnc_password'],
    ['extended-start', { ...safeStart, password: 'legacy-private' }, 'workspace_gui_run_start'],
  ] as const) {
    it(`withholds legacy ${label} GUI output and metadata without changing canonical content`, () => {
      const item = invocation(value, functionName);
      const before = JSON.stringify(item);
      const result = projectMessageContentForDelivery([item])[0] as ToolInvocationContentItem;
      assertWithheld(result);
      expect(result).to.include({ toolInvocationId: item.toolInvocationId, contentItemId: item.contentItemId,
        functionName: item.functionName, status: item.status });
      expect(result.displayArguments).to.equal(item.displayArguments);
      expect(JSON.stringify(item)).to.equal(before);
    });
  }

  it('allows only the strict completed version-1 run-start shape, discarding legacy metadata', () => {
    const item = invocation(safeStart, 'workspace_gui_run_start');
    const projected = projectMessageContentForDelivery([item])[0] as ToolInvocationContentItem;
    expect(projected.displayResult).to.deep.equal({ value: safeStart });
    expect(item.displayResult?.redactions).to.have.length(1);
    const failed = projectMessageContentForDelivery([{ ...item, status: 'failed' }]);
    expect(JSON.stringify(failed)).to.contain('sensitive_tool_result_withheld');
  });

  it('preserves ordinary tools, exact-name aliases, text, media and arguments by identity', () => {
    const ordinary = invocation('legacy-private', 'workspace_exec');
    const alias = invocation('legacy-private', 'workspace_gui_run_start_extra');
    const text: ContentItem = { type: 'text', text: 'ordinary legacy-private user text' };
    const media: ContentItem = { type: 'image', mediaId: 'image' };
    const result = projectMessageContentForDelivery([ordinary, alias, text, media]);
    expect(result[0]).to.equal(ordinary);
    expect(result[1]).to.equal(alias);
    expect(result[2]).to.equal(text);
    expect(result[3]).to.equal(media);
  });

  it('withholds a malformed GUI display envelope without requiring trusted status or identity fields', () => {
    const item = { type: 'tool_invocation', functionName: 'workspace_gui_get_vnc_password', status: 'unexpected',
      displayResult: 'legacy-private' };
    assertWithheld(projectToolInvocationForDelivery(item));
    expect(item.displayResult).to.equal('legacy-private');
  });

  for (const shape of ['toolInvocation', 'message', 'contentItems'] as const) {
    it(`projects the public ${shape} envelope and preserves event identity`, () => {
      const item = invocation('legacy-private');
      const payload = { [shape]: shape === 'message' ? { id: 'message', role: 'assistant', content: [item] }
        : shape === 'contentItems' ? [item] : item, ordinary: 'unchanged' };
      const event: RunEvent = { id: 'event', runId: 'run', sequence: 17, type: 'message.completed', payload, createdAt: new Date(0) };
      const before = JSON.stringify(event);
      const result = projectRunEventForDelivery(event);
      assertWithheld(result);
      expect(result).to.include({ id: event.id, runId: event.runId, sequence: event.sequence, type: event.type, createdAt: event.createdAt });
      expect(JSON.stringify(event)).to.equal(before);
    });
  }

  it('preserves unknown scalar event payloads and absent displays', () => {
    const event: RunEvent = { id: 'event', runId: 'run', sequence: 1, type: 'ordinary', payload: 'ordinary', createdAt: new Date(0) };
    expect(projectRunEventForDelivery(event)).to.equal(event);
    const item = { ...invocation('discarded'), displayResult: undefined };
    expect(projectMessageContentForDelivery([item])[0]).to.equal(item);
  });

  it('projects a new recovery copy while retaining voice metadata and canonical snapshot content', () => {
    const snapshot = { runId: 'run', conversationId: 'conversation', status: 'running' as const, latestSequence: 21,
      partialMessage: { messageId: 'message', contentItems: [invocation('legacy-private')],
        voice: { sessionId: 'session', kind: 'task_result' as const, taskId: 'task', contextRevision: 3 } } };
    const before = JSON.stringify(snapshot);
    const result = projectRunRecoveryForDelivery(snapshot);
    assertWithheld(result);
    expect(result.partialMessage?.voice).to.equal(snapshot.partialMessage.voice);
    expect(result.latestSequence).to.equal(21);
    expect(JSON.stringify(snapshot)).to.equal(before);
  });
});
