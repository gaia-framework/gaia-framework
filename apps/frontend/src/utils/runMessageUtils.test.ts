import { describe, expect, it } from 'vitest';
import { buildRecoveredRunMessageContent, formatStoppedOutput, getRecoveredMessageMetadata, getRunResponseMetadata, reconcileSavedMessageMetadata, retainIntermediateContent } from './runMessageUtils';
import type { RunChatStreamResponse } from '../services/RunChatService';

describe('runMessageUtils', () => {
  it('keeps a live citation through status-only events but respects a refreshed answer without access', () => {
    const sources = [{ conversationId: 'source', messageId: 'evidence', title: 'Earlier chat' }];
    const live = { conversationSources: sources };
    expect(reconcileSavedMessageMetadata(live, 'a', undefined, 'a').conversationSources).toEqual(sources);
    expect(reconcileSavedMessageMetadata(live, 'a', {}, 'a').conversationSources).toBeUndefined();
    expect(reconcileSavedMessageMetadata(live, 'a', undefined, 'b').conversationSources).toBeUndefined();
  });

  it('retains reconciled response metadata through a sparse same-message result', () => {
    const webSources = { version: 1 as const, entries: [] };
    const voice = { sessionId: 'call', kind: 'task_result' as const };
    const response: RunChatStreamResponse = {
      runId: 'run', conversationId: 'chat', resultMessageId: 'saved', content: [], text: '', reasoningText: '',
      finalStatus: 'completed', webSources, voice,
      result: { runId: 'run', status: 'completed', message: { id: 'saved', content: [] } },
    };

    expect(getRunResponseMetadata(response)).toEqual({ webSources, voice });
    expect(getRunResponseMetadata({ ...response, result: { ...response.result!, message: { id: 'different', content: [] } } }))
      .toEqual({});
    expect(getRunResponseMetadata({ ...response, result: { ...response.result!, message: {
      id: 'saved', content: [], webSources: { version: 1, entries: [] }, voice: { sessionId: 'new-call', kind: 'task_result' },
    } } })).toEqual({ webSources: { version: 1, entries: [] }, voice: { sessionId: 'new-call', kind: 'task_result' } });
  });

  it('retains same-message sparse metadata and accepts authoritative empty sources', () => {
    const webSources = { version: 1 as const, entries: [{ sourceRef: 'source', toolInvocationId: 'lookup', url: 'https://example.com',
        observedKind: 'extracted_page' as const, observedAt: '2026-10-20T12:00:00Z', citedInAnswer: true }] };
    const voice = { sessionId: 'call', kind: 'task_result' as const };

    expect(reconcileSavedMessageMetadata({ webSources, voice }, 'saved', {}, 'saved')).toEqual({ webSources, voice });
    expect(reconcileSavedMessageMetadata({ webSources, voice }, 'saved', { webSources: { version: 1, entries: [] } }, 'saved'))
      .toEqual({ webSources: { version: 1, entries: [] }, voice });
    expect(reconcileSavedMessageMetadata({ webSources, voice }, 'previous', { webSources: { version: 1, entries: [] } }, 'next'))
      .toEqual({ webSources: { version: 1, entries: [] }, voice: undefined });
  });

  it('rejects partial metadata when only the canonical result identifies a different message', () => {
    expect(getRecoveredMessageMetadata({
      snapshot: { partialMessage: { messageId: 'previous', contentItems: [],
          webSources: { version: 1, entries: [] }, voice: { sessionId: 'call', kind: 'task_result' } } },
      result: { message: { id: 'next', content: [] } },
    } as any)).toEqual({});
  });

  it.each([null, { message: { id: 'next', content: [] } }])('rejects initial recovery sources and voice bound to a different saved message', result => {
    expect(getRecoveredMessageMetadata({
      snapshot: { resultMessageId: 'next', partialMessage: { messageId: 'previous', contentItems: [],
          webSources: { version: 1, entries: [] }, voice: { sessionId: 'call', kind: 'task_result' } } },
      result,
    } as any)).toEqual({});
  });

  it('retains saved recovery sources alongside voice metadata, preferring the canonical result', () => {
    const webSources = { version: 1 as const, entries: [] };
    const voice = { sessionId: 'call', kind: 'task_result' as const };
    const recovery = { snapshot: { partialMessage: { contentItems: [], webSources, voice } }, result: null };

    expect(getRecoveredMessageMetadata(recovery as any)).toEqual({ webSources, voice });

    const canonicalSources = { version: 1 as const, entries: [{ sourceRef: 'saved', toolInvocationId: 'open', url: 'https://example.com',
        observedKind: 'extracted_page' as const, observedAt: '2026-10-20T12:00:00Z', citedInAnswer: true }] };

    expect(getRecoveredMessageMetadata({ ...recovery, result: { message: { webSources: canonicalSources } } } as any))
      .toEqual({ webSources: canonicalSources, voice });
  });

  it.each([undefined, false, true])('retains explicit task updates in place while diagnostic intermediates honor preference %s', showIntermediateMessages => {
    const content = [
      { type: 'intermediate_text', contentItemId: 'subagent_update_first', text: 'Checking the worker result.' },
      { type: 'intermediate_text', contentItemId: 'diagnostic', text: 'Ordinary diagnostic output.' },
      { type: 'tool_invocation', toolInvocationId: 'verify', functionName: 'verify', status: 'completed' },
      { type: 'intermediate_text', contentItemId: 'subagent_update_second', text: 'Verification finished.' },
      { type: 'text', text: 'Final result.' },
    ];
    expect(content.filter(item => retainIntermediateContent(item, showIntermediateMessages)))
      .toEqual(showIntermediateMessages ? content : [content[0], content[2], content[3], content[4]]);
  });

  it.each(['failed', 'cancelled'])('prefers durable images over a sparse %s recovery snapshot', finalStatus => {
    const content = [{ type: 'tool_invocation', toolInvocationId: 'tool-image', functionName: 'edit_image',
      status: 'completed', displayResult: { value: { images: [{ type: 'image', mediaId: 'saved-image' }] } } }];
    expect(buildRecoveredRunMessageContent({
      run: { id: 'run-1', status: finalStatus, resultMessageId: 'saved-message' },
      snapshot: { partialMessage: null }, result: { message: { id: 'saved-message', content } }, finalStatus,
    } as any)).toEqual(content);
  });

  it('returns partial cancelled output without extra stopped labels', () => {
    expect(formatStoppedOutput('  Hello there  ')).toBe('Hello there');
  });

  it('keeps a simple stopped message when no partial output exists', () => {
    expect(formatStoppedOutput('')).toBe('Generation stopped.');
    expect(formatStoppedOutput(undefined)).toBe('Generation stopped.');
  });

  it('renders cancelled recovery output as plain partial text when available', () => {
    expect(buildRecoveredRunMessageContent({
      run: {
        id: 'run-1',
        conversationId: 'conversation-1',
        status: 'cancelled',
        resultMessageId: 'message-1',
        errorMessage: null,
      },
      snapshot: {
        runId: 'run-1',
        conversationId: 'conversation-1',
        status: 'cancelled',
        latestSequence: 3,
        partialMessage: {
          messageId: 'message-1',
          contentItems: [
            { type: 'text', contentItemId: 'gaia_text_1', text: 'On the night the ocean forgot how to be' },
          ],
        },
        resultMessageId: 'message-1',
        errorMessage: null,
      },
      result: null,
      finalStatus: 'cancelled',
    } as any)).toEqual([
      { type: 'text', contentItemId: 'gaia_text_1', text: 'On the night the ocean forgot how to be' },
    ]);
  });

  it('preserves structured cancelled recovery output before final text', () => {
    expect(buildRecoveredRunMessageContent({
      run: {
        id: 'run-1',
        conversationId: 'conversation-1',
        status: 'cancelled',
        resultMessageId: null,
        errorMessage: null,
      },
      snapshot: {
        runId: 'run-1',
        conversationId: 'conversation-1',
        status: 'cancelled',
        latestSequence: 5,
        partialMessage: {
          messageId: null,
          contentItems: [
            { type: 'reasoning_text', text: 'Need data first.' },
            { type: 'tool_invocation', toolInvocationId: 'tool-1', toolId: 'search', functionName: 'search', status: 'started' },
            { type: 'intermediate_text', contentItemId: 'progress-1', text: 'Checking results.' },
            { type: 'text', contentItemId: 'gaia_text_1', text: 'Partial answer' },
          ],
        },
        resultMessageId: null,
        errorMessage: null,
      },
      result: null,
      finalStatus: 'cancelled',
    } as any)).toEqual([
      { type: 'reasoning_text', text: 'Need data first.' },
      { type: 'tool_invocation', toolInvocationId: 'tool-1', toolId: 'search', functionName: 'search', status: 'started' },
      { type: 'intermediate_text', contentItemId: 'progress-1', text: 'Checking results.' },
      { type: 'text', contentItemId: 'gaia_text_1', text: 'Partial answer' },
    ]);
  });

  it('preserves partial failed recovery output without injecting the failure as Assistant text', () => {
    expect(buildRecoveredRunMessageContent({
      run: {
        id: 'run-1',
        conversationId: 'conversation-1',
        status: 'failed',
        resultMessageId: null,
        errorMessage: 'provider timeout',
      },
      snapshot: {
        runId: 'run-1',
        conversationId: 'conversation-1',
        status: 'failed',
        latestSequence: 5,
        partialMessage: {
          messageId: null,
          contentItems: [
            { type: 'reasoning_text', text: 'Need data first.' },
            { type: 'intermediate_text', contentItemId: 'progress-1', text: 'Checking results.' },
            { type: 'text', contentItemId: 'gaia_text_1', text: 'Partial answer' },
          ],
        },
        resultMessageId: null,
        errorMessage: 'provider timeout',
      },
      result: null,
      finalStatus: 'failed',
    } as any)).toEqual([
      { type: 'reasoning_text', text: 'Need data first.' },
      { type: 'intermediate_text', contentItemId: 'progress-1', text: 'Checking results.' },
      { type: 'text', contentItemId: 'gaia_text_1', text: 'Partial answer' },
    ]);
  });
});
