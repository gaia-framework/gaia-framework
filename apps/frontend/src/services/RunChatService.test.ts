import { describe, expect, it, vi } from 'vitest';
import { RunChatService } from './RunChatService';
import { RunsClient } from '../../../../packages/core-sdk/src/clients/RunsClient';

describe('RunChatService', () => {
  it('only admits listeners present at submission and admission and never sends companion settings in createRun', async () => {
    const admission = Promise.withResolvers<{ runId: string }>();
    const createRun = vi.fn(() => admission.promise);
    const streamRunEvents = vi.fn().mockResolvedValue({ terminalEvent: 'run.cancelled' });
    const service = new RunChatService({ runs: { createRun, streamRunEvents } } as any);
    const stable = vi.fn(), old = vi.fn(), late = vi.fn();
    service.observeProgress(stable);
    const off = service.observeProgress(old);
    const companion = { owner: 'one', personalize: true };
    const sending = service.sendMessageWithRunStream('private', 'chat', { companion });
    off();
    service.observeProgress(late);
    admission.resolve({ runId: 'r' });
    await sending;
    expect(createRun).toHaveBeenCalledWith({ conversationId: 'chat', content: [{ type: 'text', text: 'private' }] });
    expect(stable).toHaveBeenCalledWith({ state: 'started', runId: 'r', conversationId: 'chat', hasText: true, companion });
    expect(old).not.toHaveBeenCalled();
    expect(late.mock.calls.flat()).toEqual([{ state: 'cancelled', runId: 'r' }]);
  });

  it.each([
    ['run.waiting_for_budget', 'waiting_for_budget'],
    ['run.recovery_required', 'waiting_for_recovery'],
  ] as const)('tracks %s through open streams, manual resumption and reconnection', async (event, detail) => {
    const createRun = vi.fn().mockResolvedValue({ runId: 'run' });
    const streamRunEvents = vi.fn(async (_id: string, handlers: import('./RunChatService').RunChatStreamHandlers) => {
      await handlers.onEvent?.(event, { runId: 'run' }, 1);
      await handlers.onEvent?.('message.delta', { delta: 'next' }, 2);
      await handlers.onMessageDelta?.('next', {}, 2);
      return { terminalEvent: 'run.cancelled' };
    });
    const service = new RunChatService({ runs: { createRun, streamRunEvents } } as any);
    const progress = vi.fn();
    service.observeProgress(progress);
    await service.sendMessageWithRunStream('do work', 'chat', { computerId: 'computer' });
    expect(progress.mock.calls.map(([item]) => item.state)).toEqual(['started', detail, 'working', 'responding', 'cancelled']);
    progress.mockClear();
    const paused = vi.fn();
    streamRunEvents.mockImplementationOnce(async () => {
      paused(service.pausedStatus('run'));
      return { terminalEvent: 'run.cancelled' };
    });
    await service.continueRunFromRecovery({ runId: 'run', status: 'running', statusDetail: detail, latestSequence: 1 } as any);
    expect(paused).toHaveBeenCalledWith(detail);
    expect(progress.mock.calls.map(([item]) => item.state)).toEqual([detail, 'cancelled']);
    expect(service.pausedStatus('run')).toBeUndefined();
  });

  it('reports only changes of state without message text, arguments or results and isolates observer failures', async () => {
    const createRun = vi.fn().mockResolvedValue({ runId: 'run', conversationId: 'chat', status: 'queued' });
    const streamRunEvents = vi.fn(async (_id: string, handlers: import('./RunChatService').RunChatStreamHandlers) => {
      const tool = { type: 'tool_invocation' as const, toolInvocationId: 'call', toolId: 'test',
        functionName: 'web_search', displayArguments: { private: true }, displayResult: 'not public' };
      await handlers.onToolInvocationUpdated?.({ ...tool, status: 'started' }, {});
      await handlers.onToolInvocationUpdated?.({ ...tool, status: 'executing' }, {});
      await handlers.onToolInvocationUpdated?.({ ...tool, status: 'completed' }, {});
      await handlers.onMessageDelta?.('secret', {});
      await handlers.onMessageDelta?.('text', {});
      return { terminalEvent: 'run.cancelled' };
    });
    const client = { runs: { createRun, streamRunEvents } } as unknown as ConstructorParameters<typeof RunChatService>[0];
    const service = new RunChatService(client);
    service.observeProgress(() => { throw new Error('optional panel'); });
    const progress = vi.fn();
    const detach = service.observeProgress(progress);
    const response = await service.sendMessageWithRunStream('private', 'chat');
    expect(response.finalStatus).toBe('cancelled');
    expect(streamRunEvents).toHaveBeenCalledTimes(1);
    expect(progress.mock.calls.flat()).toStrictEqual([
      { runId: 'run', conversationId: 'chat', state: 'started', hasText: true },
      ...['researching', 'working', 'responding', 'cancelled'].map(state => ({ state, runId: 'run' })),
    ]);
    detach();
    await service.sendMessageWithRunStream('another', 'chat');
    expect(progress).toHaveBeenCalledTimes(5);
  });

  it.each([undefined, 'selected-computer'])('requests durable execution only for an explicitly selected Computer (%s)', async computerId => {
    const createRun = vi.fn().mockResolvedValue({ runId: 'run', conversationId: 'chat', status: 'queued' });
    const streamRunEvents = vi.fn().mockResolvedValue({ terminalEvent: 'run.cancelled', lastSequence: 1 });
    const service = new RunChatService({ runs: { createRun, streamRunEvents } } as any);

    await service.sendMessageWithRunStream('Create a file', 'chat', { computerId, workspaceId: 'retained' });

    expect(createRun).toHaveBeenCalledWith({
      conversationId: 'chat',
      content: [{ type: 'text', text: 'Create a file' }],
      ...(computerId ? { computerId, workspaceIds: ['retained'], execution: { durable: true } } : {}),
    });
    expect(createRun).toHaveBeenCalledTimes(1);
  });

  it('keeps newer snapshot metadata when replayed completion events precede a pending approval', async () => {
    const webSources = { version: 1, entries: [] };
    const message = { id: 'newer', content: [{ type: 'text', contentItemId: 'answer', text: 'Latest answer' }], webSources };
    let streamCalls = 0;
    const request = vi.fn(async (path: string) => {
      if (path.includes('/events')) {
        streamCalls += 1;

        if (streamCalls === 1) return new Response('retry: 3000\n\n');

        const events = [
          { id: 3, event: 'message.completed', data: { message: { id: 'older', content: [{ type: 'text', contentItemId: 'answer', text: 'Old answer' }] } } },
          { id: 6, event: 'approval.required', data: { approvalRequestId: 'approval', checkpointId: 'checkpoint' } },
        ];

        return new Response(events.map(({ id, event, data }) => `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''));
      }

      if (path.endsWith('/recovery')) return Response.json({ runId: 'run', status: 'running', latestSequence: 5,
        partialMessage: { messageId: message.id, contentItems: message.content, webSources } });

      return Response.json({ id: 'run', status: 'running' });
    });
    const service = new RunChatService({ runs: new RunsClient({ request }) } as any);

    vi.spyOn(service as any, 'delay').mockResolvedValue(undefined);

    const response = await service.continueRunFromRecovery({ runId: 'run', conversationId: 'chat', latestSequence: 1,
      partialMessage: { contentItems: [] } } as any);

    expect(response.finalStatus).toBe('waiting_for_approval');
    expect(response.resultMessageId).toBe('newer');
    expect(response.webSources).toEqual(webSources);
    expect(response.text).toBe('Latest answer');
  });

  it('backs off after gap-closed SDK streams, then polls until canonical saved output is available', async () => {
    vi.useFakeTimers();

    try {
      let streamCalls = 0;
      let recoveryCalls = 0;
      const message = { id: 'saved', content: [{ type: 'text' as const, text: 'Complete saved answer' }] };
      const request = vi.fn(async (path: string) => {
        if (path.includes('/events')) {
          streamCalls += 1;

          return new Response('retry: 3000\n\n');
        }

        if (path.endsWith('/recovery')) {
          recoveryCalls += 1;

          return Response.json(recoveryCalls < 5
            ? { runId: 'run', status: 'running', latestSequence: 1,
              partialMessage: { contentItems: [{ type: 'text', text: 'First' }] } }
            : { runId: 'run', status: 'completed', latestSequence: 4, resultMessageId: 'saved',
              partialMessage: { messageId: 'saved', contentItems: message.content } });
        }

        if (path.endsWith('/result')) return Response.json({ runId: 'run', status: 'completed', message });

        return Response.json({ id: 'run', status: 'running' });
      });
      const service = new RunChatService({ runs: new RunsClient({ request }) } as any);
      const pending = service.continueRunFromRecovery({ runId: 'run', latestSequence: 1,
        partialMessage: { contentItems: [{ type: 'text', text: 'First' }] } } as any);

      await vi.advanceTimersByTimeAsync(749);

      expect(streamCalls).toBe(1);
      await vi.advanceTimersByTimeAsync(1);

      expect(streamCalls).toBe(2);
      await vi.advanceTimersByTimeAsync(1499);

      expect(streamCalls).toBe(2);
      await vi.advanceTimersByTimeAsync(1);

      expect(streamCalls).toBe(3);
      expect(recoveryCalls).toBe(4);
      await vi.advanceTimersByTimeAsync(1999);

      expect(recoveryCalls).toBe(4);
      await vi.advanceTimersByTimeAsync(1);

      const result = await pending;

      expect(result.finalStatus).toBe('completed');
      expect(result.content).toEqual(message.content);
      expect(result.resultMessageId).toBe('saved');
      expect(streamCalls).toBe(3);
      expect(recoveryCalls).toBe(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['clean close', 'polling', 'hydration', 'clean approval', 'polling approval'])('preserves newer message identity and metadata across stale %s recovery', async path => {
    const metadata = { webSources: { version: 1, entries: [] }, voice: { sessionId: 'call', kind: 'task_result' } };
    const message = { id: 'newer', content: [{ type: 'text', contentItemId: 'answer', text: 'Newer answer' }], ...metadata };
    const streamRunEvents = vi.fn().mockImplementation(async (_id, handlers) => {
      await handlers.onMessageCompleted({ message }, 10);

      if (path.startsWith('polling')) throw new Error('disconnected');

      return { lastSequence: 10, ...(path === 'hydration' ? { terminalEvent: 'run.cancelled' } : {}),
        ...(path === 'clean approval' ? { resultMessageId: 'older' } : {}) };
    });
    const getRunRecovery = vi.fn().mockResolvedValue({ runId: 'run', status: 'cancelled', latestSequence: 5,
      ...(path.includes('approval') ? { status: 'running', pendingApproval: { approvalRequestId: 'approval' } } : {}),
      resultMessageId: 'older', partialMessage: { messageId: 'older',
        contentItems: [{ type: 'text', contentItemId: 'answer', text: 'Older answer' }],
        webSources: { version: 1, entries: [] }, voice: { sessionId: 'old-call', kind: 'task_result' } } });
    const service = new RunChatService({ runs: { streamRunEvents, getRunRecovery,
        getRun: vi.fn().mockResolvedValue({ status: 'running' }), getRunResult: vi.fn().mockResolvedValue(null) } } as any);

    vi.spyOn(service as any, 'delay').mockResolvedValue(undefined);

    const response = await service.continueRunFromRecovery({
      runId: 'run', conversationId: 'chat', latestSequence: 1, partialMessage: null,
    } as any);

    expect(response.resultMessageId).toBe('newer');
    expect(response.webSources).toEqual(metadata.webSources);
    expect(response.voice).toEqual(metadata.voice);
    expect(response.content).toEqual(path.includes('approval') ? [] : message.content);
    expect(response.text).toBe('Newer answer');
  });

  it('prefers the canonical terminal message ID over a conflicting legacy stream summary ID', async () => {
    const metadata = { webSources: { version: 1, entries: [] }, voice: { sessionId: 'call', kind: 'task_result' } };
    const message = { id: 'canonical', content: [{ type: 'text', text: 'Final answer' }] };
    const terminalPayload = { resultMessageId: 'legacy', message };
    const streamRunEvents = vi.fn().mockImplementation(async (_id, handlers) => {
      await handlers.onMessageCompleted({ message: { ...message, ...metadata } }, 10);
      await handlers.onRunCompleted(terminalPayload, 11);

      return { terminalEvent: 'run.completed', terminalPayload, resultMessageId: 'legacy' };
    });
    const service = new RunChatService({ runs: { streamRunEvents } } as any);
    const response = await service.continueRunFromRecovery({
      runId: 'run', conversationId: 'chat', latestSequence: 1, partialMessage: null,
    } as any);

    expect(response.resultMessageId).toBe('canonical');
    expect(response.webSources).toEqual(metadata.webSources);
    expect(response.voice).toEqual(metadata.voice);
  });

  it('discards earlier metadata at a streamed identity transition even when the final ID returns to the earlier message', async () => {
    const message = { id: 'previous', content: [{ type: 'text', text: 'Final answer' }] };
    const streamRunEvents = vi.fn().mockImplementation(async (_id, handlers) => {
      await handlers.onMessageCompleted({ message: { id: 'next', content: [] } }, 2);
      await handlers.onRunCompleted({ message }, 3);

      return { terminalEvent: 'run.completed', terminalPayload: { message }, resultMessageId: 'previous' };
    });
    const service = new RunChatService({ runs: { streamRunEvents } } as any);
    const response = await service.continueRunFromRecovery({
      runId: 'run', conversationId: 'chat', latestSequence: 1, resultMessageId: 'previous',
      partialMessage: { messageId: 'previous', contentItems: [], webSources: { version: 1, entries: [] },
        voice: { sessionId: 'call', kind: 'task_result' } },
    } as any);

    expect(response.resultMessageId).toBe('previous');
    expect(response.webSources).toBeUndefined();
    expect(response.voice).toBeUndefined();
  });

  it('retains new message-completion sources and voice through a sparse same-ID terminal result', async () => {
    const metadata = { webSources: { version: 1, entries: [] }, voice: { sessionId: 'call', kind: 'task_result' } };
    const message = { id: 'next', content: [{ type: 'text', text: 'New answer' }] };
    const streamRunEvents = vi.fn().mockImplementation(async (_id, handlers) => {
      await handlers.onMessageCompleted({ message: { ...message, ...metadata } }, 2);
      await handlers.onRunCompleted({ message }, 3);

      return { terminalEvent: 'run.completed', terminalPayload: { message }, resultMessageId: 'next' };
    });
    const service = new RunChatService({ runs: { streamRunEvents } } as any);
    const response = await service.continueRunFromRecovery({
      runId: 'run', conversationId: 'chat', latestSequence: 1, resultMessageId: 'previous',
      partialMessage: { messageId: 'previous', contentItems: [] },
    } as any);

    expect(response.resultMessageId).toBe('next');
    expect(response.webSources).toEqual(metadata.webSources);
    expect(response.voice).toEqual(metadata.voice);
  });

  it.each(['initial', 'message', 'terminal', 'result'])('does not carry earlier message metadata across a %s identity change', async change => {
    const metadata = { webSources: { version: 1, entries: [] }, voice: { sessionId: 'call', kind: 'task_result' } };
    const message = { id: 'next', content: [{ type: 'text', text: 'New answer' }] };
    const terminalPayload = change === 'result' ? undefined : { resultMessageId: 'next', message };
    const streamRunEvents = vi.fn().mockImplementation(async (_id, handlers) => {
      if (change === 'message') await handlers.onMessageCompleted({ message }, 2);

      if (change !== 'result') await handlers.onRunCompleted(terminalPayload, 3);

      return { terminalEvent: 'run.completed', terminalPayload,
        resultMessageId: change === 'result' ? 'previous' : 'next' };
    });
    const service = new RunChatService({ runs: { streamRunEvents, getRunResult: vi.fn().mockResolvedValue({ message }) } } as any);
    const response = await service.continueRunFromRecovery({ runId: 'run', conversationId: 'chat', latestSequence: 1,
      resultMessageId: change === 'initial' ? 'next' : 'previous',
      partialMessage: { messageId: 'previous', contentItems: [{ type: 'text', text: 'Earlier answer' }], ...metadata },
    } as any);

    expect(response.resultMessageId).toBe('next');
    expect(response.webSources).toBeUndefined();
    expect(response.voice).toBeUndefined();
  });

  it('retains canonical snapshot sources when a sparse cancelled recovery replaces stream content', async () => {
    const webSources = { version: 1, entries: [{ sourceRef: 'saved', toolInvocationId: 'lookup', url: 'https://example.com',
        observedKind: 'search_result', observedAt: '2026-10-20T12:00:00Z', citedInAnswer: false }] };
    const streamRunEvents = vi.fn().mockResolvedValue({ terminalEvent: 'run.cancelled' });
    const getRunRecovery = vi.fn().mockResolvedValue({ status: 'cancelled', latestSequence: 3,
      partialMessage: { contentItems: [{ type: 'text', text: 'Saved partial' }], webSources } });
    const service = new RunChatService({ runs: { streamRunEvents, getRunRecovery } } as any);
    const response = await service.continueRunFromRecovery({ runId: 'run', conversationId: 'chat', latestSequence: 1,
      partialMessage: { contentItems: [{ type: 'text', text: 'Draft' }] } } as any);

    expect(response.webSources).toEqual(webSources);
    expect(response.content).toEqual([{ type: 'text', text: 'Saved partial' }]);
  });

  it.each(['send', 'continue'])('uses authoritative completion sources for %s without requiring another result request', async mode => {
    const message = { id: 'saved', content: [{ type: 'text', text: 'Final answer' }], webSources: {
        version: 1, entries: [{ sourceRef: 'source', toolInvocationId: 'search', url: 'https://example.com',
          observedKind: 'search_result', observedAt: '2026-10-20T12:00:00Z', citedInAnswer: true }],
      } };
    const terminalPayload = { runId: 'run', resultMessageId: 'saved', message };
    const getRunResult = vi.fn();
    const streamRunEvents = vi.fn().mockImplementation(async (_id, handlers) => {
      await handlers.onMessageCompleted({ message: { id: 'saved', content: [{ type: 'text', text: 'Draft' }] } }, 1);
      await handlers.onRunCompleted(terminalPayload, 2);

      return { terminalEvent: 'run.completed', terminalPayload, resultMessageId: 'saved' };
    });
    const service = new RunChatService({ runs: {
        createRun: vi.fn().mockResolvedValue({ runId: 'run' }), streamRunEvents, getRunResult,
      } } as any);
    const response = mode === 'send'
      ? await service.sendMessageWithRunStream('Question', 'chat')
      : await service.continueRunFromRecovery({ runId: 'run', conversationId: 'chat', latestSequence: 0, partialMessage: null } as any);

    expect(response.content).toEqual(message.content);
    expect(response.result?.message?.webSources).toEqual(message.webSources);
    expect(getRunResult).not.toHaveBeenCalled();
  });

  it('refreshes a single Run through the existing SDK get endpoint without reloading conversation history', async () => {
    const run = { id: 'run', conversationId: 'chat', status: 'completed', createdAt: '2026-10-20T12:00:00Z', completedAt: '2026-10-20T12:00:30Z' };
    const getRun = vi.fn().mockResolvedValue(run);
    const listRuns = vi.fn();
    const service = new RunChatService({ runs: { getRun, listRuns } } as any);
    const signal = new AbortController().signal;

    expect(await service.getConversationRun('run', signal)).toBe(run);
    expect(getRun).toHaveBeenCalledWith('run', { signal });
    expect(listRuns).not.toHaveBeenCalled();
  });

  it('loads the persisted Run timestamps through the existing SDK list endpoint with cancellation', async () => {
    const runs = [{ id: 'run', conversationId: 'chat', status: 'completed', createdAt: '2026-10-20T12:00:00Z', completedAt: '2026-10-20T12:00:30Z' }];
    const listRuns = vi.fn().mockResolvedValue(runs);
    const service = new RunChatService({ runs: { listRuns } } as any);
    const signal = new AbortController().signal;

    expect(await service.listConversationRuns('chat', signal)).toBe(runs);
    expect(listRuns).toHaveBeenCalledWith('chat', { limit: 200, signal });
  });

  it.each(['completed', 'failed', 'cancelled'])('retries a null %s result until the saved message becomes visible', async status => {
    const content = [{ type: 'image', mediaId: 'saved' }];
    const getRunResult = vi.fn().mockResolvedValueOnce(null).mockResolvedValue({ message: { id: 'message', content } });
    const getRun = vi.fn().mockResolvedValue({ status, resultMessageId: 'message' });
    const getRunRecovery = vi.fn().mockResolvedValue({ runId: 'run', status, resultMessageId: 'message' });
    const service = new RunChatService({ runs: { getRunResult, getRun, getRunRecovery } } as any);
    const delay = vi.spyOn(service as any, 'delay').mockResolvedValue(undefined);

    expect((await service.recoverRun('run')).result?.message?.content).toEqual(content);
    expect(getRunResult).toHaveBeenCalledTimes(2);
    expect(delay).toHaveBeenCalledTimes(1);
  });

  it('bounds null result recovery and honours cancellation during its wait', async () => {
    const getRunResult = vi.fn().mockResolvedValue(null);
    const getRun = vi.fn().mockResolvedValue({ status: 'completed', resultMessageId: 'message' });
    const service = new RunChatService({ runs: { getRunResult, getRun } } as any);
    const delay = vi.spyOn(service as any, 'delay').mockResolvedValue(undefined);

    expect(await (service as any).getRunResultWithRetry('run')).toBeNull();
    expect(getRunResult).toHaveBeenCalledTimes(6);
    const controller = new AbortController();

    delay.mockImplementation(async () => { controller.abort(); });

    await expect((service as any).getRunResultWithRetry('run', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(getRunResult).toHaveBeenCalledTimes(7);
  });

  it.each(['run.failed', 'run.cancelled', 'error'])('retains keyed continuation text and images after %s', async terminalEvent => {
    const image = { type: 'image', contentItemId: 'image', mediaId: 'saved' };
    const seed = [{ type: 'text', contentItemId: 'first', text: 'Before' }, image,
      { type: 'text', contentItemId: 'second', text: 'Editing' }];
    const streamRunEvents = vi.fn().mockImplementation(async (_id, handlers) => {
      await handlers.onMessageDelta(' finished.', { contentItemId: 'second' }, 5);
      await handlers.onMessageDelta('After', { contentItemId: 'third' }, 6);

      return { terminalEvent, lastSequence: 7, assistantText: ' finished.After' };
    });
    const getRunRecovery = vi.fn().mockRejectedValue(new Error('offline'));
    const service = new RunChatService({ runs: { streamRunEvents, getRunRecovery } } as any);
    const response = await service.continueRunFromRecovery({ runId: 'run', conversationId: 'chat', latestSequence: 4,
      partialMessage: { contentItems: seed } } as any);

    expect(response.content).toEqual([seed[0], image, { ...seed[2], text: 'Editing finished.' },
      { type: 'text', contentItemId: 'third', text: 'After' }]);
    expect(response.text).toBe('Before\nEditing finished.\nAfter');
    expect(response.finalStatus).toBe(terminalEvent.replace('run.', ''));
    expect(getRunRecovery).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])('loads error-terminal canonical images when available=%s', async available => {
    const image = { type: 'image', mediaId: 'saved' };
    const createRun = vi.fn().mockResolvedValue({ runId: 'run' });
    const streamRunEvents = vi.fn().mockImplementation(async (_id, handlers) => {
      await handlers.onMessageCompleted({ message: { id: 'message', content: [image] } }, 1);
      return { terminalEvent: 'error', resultMessageId: 'message' };
    });
    const getRunResult = vi.fn().mockResolvedValue(available ? { message: { id: 'message', content: [image] } } : null);
    const getRunRecovery = vi.fn().mockRejectedValue(new Error('offline'));
    const service = new RunChatService({ runs: { createRun, streamRunEvents, getRunResult, getRunRecovery } } as any);

    vi.spyOn(service as any, 'delay').mockResolvedValue(undefined);

    expect((await service.sendMessageWithRunStream('Edit', 'chat')).content).toEqual([image]);
    expect(getRunResult).toHaveBeenCalledTimes(available ? 1 : 6);
    expect(createRun).toHaveBeenCalledTimes(1);
  });

  it.each(['failed', 'cancelled'])('hydrates %s images missed by the stream without creating another Run', async status => {
    const image = { type: 'image', mediaId: 'saved' };
    const createRun = vi.fn().mockResolvedValue({ runId: 'run' });
    const streamRunEvents = vi.fn().mockRejectedValue(new Error('disconnected before output'));
    const getRun = vi.fn().mockResolvedValue({ status });
    const getRunRecovery = vi.fn().mockResolvedValue({ status, latestSequence: 10, partialMessage: { contentItems: [image] } });
    const service = new RunChatService({ runs: { createRun, streamRunEvents, getRun, getRunRecovery } } as any);
    const response = await service.sendMessageWithRunStream('Edit', 'chat');

    expect(response.content).toEqual([image]);
    expect(response.finalStatus).toBe(status);
    expect(createRun).toHaveBeenCalledTimes(1);
    expect(streamRunEvents).toHaveBeenCalledTimes(1);
    expect(getRunRecovery).toHaveBeenCalledTimes(1);
  });

  it.each([3, 8])('merges clean-close recovery text at sequence %s without regressing newer deltas', async latestSequence => {
    const streamRunEvents = vi.fn().mockImplementation(async (_id, handlers) => {
      await handlers.onMessageDelta(' streamed', { contentItemId: 'text' }, 5);
      return { lastSequence: 5 };
    });
    const getRunRecovery = vi.fn().mockResolvedValue({ status: 'failed', latestSequence,
      partialMessage: { contentItems: [{ type: 'text', contentItemId: 'text', text: 'Final snapshot' }] } });
    const service = new RunChatService({ runs: { streamRunEvents, getRunRecovery } } as any);
    const response = await service.continueRunFromRecovery({ runId: 'run', latestSequence: 2,
      partialMessage: { contentItems: [{ type: 'text', contentItemId: 'text', text: 'Seed' }] } } as any);

    expect(response.text).toBe(latestSequence === 3 ? 'Seed streamed' : 'Final snapshot');
    expect(response.content).toHaveLength(1);
  });

  it('preserves ordered legacy text blocks without content IDs', async () => {
    const streamRunEvents = vi.fn().mockImplementation(async (_id, handlers) => {
      await handlers.onMessageDelta(' done', {}, 2);
      return { terminalEvent: 'run.cancelled' };
    });
    const service = new RunChatService({ runs: { streamRunEvents } } as any);
    const response = await service.continueRunFromRecovery({ runId: 'run', latestSequence: 1,
      partialMessage: { contentItems: [{ type: 'text', text: 'First' }, { type: 'text', text: 'Second' }] } } as any);

    expect(response.content).toEqual([{ type: 'text', text: 'First' }, { type: 'text', text: 'Second done' }]);
  });

  it.each([false, true])('bounds recovery hydration and respects external cancellation=%s', async external => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const image = { type: 'image', mediaId: 'saved' };
      const streamRunEvents = vi.fn().mockResolvedValue({ terminalEvent: 'run.failed' });
      const getRunRecovery = vi.fn().mockImplementation((_id, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      }));
      const service = new RunChatService({ runs: { streamRunEvents, getRunRecovery } } as any);
      const promise = service.continueRunFromRecovery({ runId: 'run', partialMessage: { contentItems: [image] } } as any,
        {}, { signal: controller.signal });
      const assertion = external ? expect(promise).rejects.toMatchObject({ name: 'AbortError' })
        : expect(promise).resolves.toMatchObject({ content: [image] });

      await vi.advanceTimersByTimeAsync(0);

      if (external) controller.abort();
      else await vi.advanceTimersByTimeAsync(10000);

      await assertion;

      expect(getRunRecovery).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it.each(['failed', 'cancelled'] as const)('retains live images through unavailable %s result and status reads', async status => {
    const image = { type: 'tool_invocation', toolInvocationId: 'call', functionName: 'edit_image', status: 'completed',
      displayResult: { images: [{ mediaId: 'image' }] } };
    const createRun = vi.fn().mockResolvedValue({ runId: 'run', conversationId: 'chat' });
    const getRunResult = vi.fn().mockRejectedValue(new Error('temporarily unavailable'));
    const getRun = vi.fn().mockRejectedValue(new Error('status temporarily unavailable'));
    const streamRunEvents = vi.fn().mockImplementation(async (_id, handlers) => {
      await handlers.onToolInvocationUpdated(image, {}, 1);
      await handlers.onToolInvocationUpdated({ type: 'tool_invocation', toolInvocationId: 'call', status: 'completed' }, {}, 2);

      return { terminalEvent: `run.${status}`, resultMessageId: 'saved' };
    });
    const service = new RunChatService({ runs: { createRun, getRunResult, getRun, streamRunEvents } } as any);

    vi.spyOn(service as any, 'delay').mockResolvedValue(undefined);
    const response = await service.sendMessageWithRunStream('Edit this', 'chat');

    expect(response.content).toEqual([image]);
    expect(response.finalStatus).toBe(status);
    expect(getRunResult).toHaveBeenCalledTimes(6);
    expect(createRun).toHaveBeenCalledTimes(1);
  });

  it.each(['failed', 'cancelled'] as const)('cold %s recovery retries transient result reads without resubmission', async status => {
    const image = { type: 'image', mediaId: 'image' };
    const snapshot = { runId: 'run', conversationId: 'chat', status, resultMessageId: 'saved', partialMessage: { contentItems: [image] } };
    const getRunRecovery = vi.fn().mockResolvedValue(snapshot);
    const getRun = vi.fn().mockRejectedValue(new Error('status unavailable'));
    const getRunResult = vi.fn().mockRejectedValueOnce(new Error('not visible')).mockResolvedValue({ message: { id: 'saved', content: [image] } });
    const service = new RunChatService({ runs: { getRunRecovery, getRunResult, getRun } } as any);

    vi.spyOn(service as any, 'delay').mockResolvedValue(undefined);
    const recovered = await service.recoverRun('run');

    expect(recovered.result?.message?.content).toEqual([image]);
    expect(recovered.snapshot).toBe(snapshot);
    expect(getRunResult).toHaveBeenCalledTimes(2);
  });

  it.each(['failed', 'cancelled'] as const)('retries canonical %s results and retains the snapshot if lookup stays unavailable', async status => {
    const content = [{ type: 'tool_invocation', toolInvocationId: 'image-tool', functionName: 'edit_image',
      status: 'completed', displayResult: { images: [{ mediaId: 'saved-image' }] } }];
    const getRunResult = vi.fn().mockRejectedValueOnce(new Error('Not yet visible'))
      .mockResolvedValue({ message: { id: 'saved-message', content } });
    const getRun = vi.fn().mockResolvedValue({ status, resultMessageId: 'saved-message' });
    const streamRunEvents = vi.fn().mockResolvedValue({ terminalEvent: `run.${status}`, resultMessageId: 'saved-message' });
    const service = new RunChatService({ runs: { streamRunEvents, getRunResult, getRun } } as any);
    const delay = vi.spyOn(service as any, 'delay').mockResolvedValue(undefined);
    const snapshot = { runId: 'run-1', conversationId: 'conversation-1', resultMessageId: 'saved-message',
      partialMessage: { contentItems: content } } as any;
    const response = await service.continueRunFromRecovery(snapshot);

    expect(response.finalStatus).toBe(status);
    expect(response.content).toEqual(content);
    expect(response.result?.message?.id).toBe('saved-message');
    expect(getRunResult).toHaveBeenCalledTimes(2);
    expect(delay).toHaveBeenCalledTimes(1);
    getRunResult.mockReset().mockRejectedValue(new Error('Still unavailable'));
    const fallback = await service.continueRunFromRecovery(snapshot);

    expect(fallback.finalStatus).toBe(status);
    expect(fallback.content).toEqual(content);
    expect(fallback.result).toBeNull();
    expect(getRunResult.mock.calls.length).toBeGreaterThan(1);
    expect(getRunResult).toHaveBeenCalledTimes(6);
  });

  it.each(['run.failed', 'run.cancelled'] as const)('loads saved image results from %s without repeating a Run', async terminalEvent => {
    const content = [{ type: 'tool_invocation', toolInvocationId: 'image-tool', functionName: 'edit_image',
      status: 'completed', displayResult: { value: { images: [{ type: 'image', mediaId: 'saved-image' }] } } }];
    const getRunResult = vi.fn().mockResolvedValue({ message: { id: 'saved-message', content } });
    const createRun = vi.fn().mockResolvedValue({ runId: 'run-1', conversationId: 'conversation-1' });
    const streamRunEvents = vi.fn().mockImplementation(async (_id, handlers) => {
      const data = { runId: 'run-1', resultMessageId: 'saved-message' };

      if (terminalEvent === 'run.failed') await handlers.onError(data, 3);
      else await handlers.onRunCancelled(data, 3);

      return { terminalEvent, terminalPayload: data, lastSequence: 3 };
    });
    const service = new RunChatService({ runs: { createRun, streamRunEvents, getRunResult } } as any);
    const response = await service.sendMessageWithRunStream('Make it blue', 'conversation-1');

    expect(response.finalStatus).toBe(terminalEvent === 'run.failed' ? 'failed' : 'cancelled');
    expect(response.resultMessageId).toBe('saved-message');
    expect(response.content).toEqual(content);
    expect(createRun).toHaveBeenCalledTimes(1);
    expect(getRunResult).toHaveBeenCalledTimes(1);
    const recovered = await service.continueRunFromRecovery({ runId: 'run-1', conversationId: 'conversation-1' } as any);

    expect(recovered.content).toEqual(content);
    expect(createRun).toHaveBeenCalledTimes(1);
  });

  for (const model of [
    'google/gemini-3.1-flash-lite-image',
    'google/gemini-3.1-flash-image',
    'google/gemini-nano-banana-2.1',
    'google/gemini-3-pro-image',
    'meta/muse-spark-1.3',
  ]) {
    it(`attaches Use for edit media to a normal Run without changing ${model}`, async () => {
      const createRun = vi.fn().mockResolvedValue({ runId: 'r', conversationId: 'c', status: 'queued' });
      const streamRunEvents = vi.fn().mockResolvedValue({ lastSequence: 1, terminalEvent: 'run.cancelled', assistantText: '', reasoningText: '' });
      const service = new RunChatService({ runs: { createRun, streamRunEvents } } as any);

      await service.sendMessageWithRunStream('Make it blue', 'c', { model, imageMediaIds: ['source-b', 'source-a', 'source-b'] });

      expect(createRun).toHaveBeenCalledWith(expect.objectContaining({ model, conversationId: 'c', content: [
        { type: 'text', text: 'Make it blue' }, { type: 'image', mediaId: 'source-b' }, { type: 'image', mediaId: 'source-a' },
      ] }));
    });
  }

  it('preserves mixed media types and order on a standard Run', async () => {
    const createRun = vi.fn().mockResolvedValue({ runId: 'r', conversationId: 'c' });
    const streamRunEvents = vi.fn().mockResolvedValue({ terminalEvent: 'run.cancelled' });
    const service = new RunChatService({ runs: { createRun, streamRunEvents } } as unknown as ConstructorParameters<typeof RunChatService>[0]);
    const images = ['video/mp4', 'audio/mp4', 'image/jpeg'].map(type => ({ type, data: `data:${type};base64,dGVzdA==` }));

    await service.sendMessageWithRunStream('Compare these', 'c', { images });

    expect(createRun).toHaveBeenCalledWith({ conversationId: 'c', content: [
      { type: 'text', text: 'Compare these' },
      { type: 'video', url: images[0].data },
      { type: 'audio', url: images[1].data },
      { type: 'image', url: images[2].data },
    ] });
  });

  it('binds the mask to the first saved source and keeps its bytes out of ordinary Run content', async () => {
    const createRun = vi.fn().mockResolvedValue({ runId: 'r', conversationId: 'c' });
    const streamRunEvents = vi.fn().mockResolvedValue({ terminalEvent: 'run.cancelled' });
    const service = new RunChatService({ runs: { createRun, streamRunEvents } } as any);
    const imageEditSelection = { model: 'bfl/editor', maskMediaId: 'mask', maskSourceMediaId: 'source' };
    await service.sendMessageWithRunStream('Change the sky', 'c', { imageEditSelection,
      images: [{ type: 'base64', data: 'data:image/png;base64,reference' }], imageMediaIds: ['source', 'extra'] });
    expect(createRun).toHaveBeenCalledWith({ conversationId: 'c', imageEditSelection, content: [
      { type: 'text', text: 'Change the sky' }, { type: 'image', mediaId: 'source' }, { type: 'image', mediaId: 'extra' },
      { type: 'image', url: 'data:image/png;base64,reference' },
    ] });
  });

  const pendingApproval = {
    approvalRequestId: 'approval-1',
    checkpointId: 'checkpoint-1',
    summary: 'Approve tool action',
    status: 'pending',
    createdAt: '2026-04-28T00:00:00.000Z',
    gatedToolCalls: [
      {
        providerCallId: 'call-gated',
        toolName: 'write_ticket',
        toolArgumentsHash: 'hash-gated',
        summary: 'Create ticket',
        approvalCategory: 'external_write',
      },
    ],
    completedToolCalls: [
      {
        providerCallId: 'call-safe',
        toolName: 'lookup_ticket',
        executionStatus: 'succeeded',
        outputPreview: { found: true },
      },
    ],
  };

  it('finds the newest active Run for a conversation', async () => {
    const listRuns = vi.fn().mockResolvedValue([
      { id: 'run-completed', status: 'completed' },
      { id: 'run-running', status: 'running' },
      { id: 'run-queued', status: 'queued' },
    ]);
    const service = new RunChatService({ runs: { listRuns } } as any);

    await expect(service.findLatestActiveRun('conversation-1')).resolves.toEqual({
      id: 'run-running',
      status: 'running',
    });
    expect(listRuns).toHaveBeenCalledWith('conversation-1', { limit: 10 });
  });

  it.each(['onApprovalApproved', 'onApprovalRejected'] as const)('clears only the matching approval accumulator in %s', async handlerName => {
    const onDecision = vi.fn();
    const streamRunEvents = vi.fn().mockImplementation(async (_runId, handlers) => {
      await handlers.onApprovalRequired(pendingApproval, pendingApproval, 1);
      await handlers[handlerName]({ approvalRequestId: pendingApproval.approvalRequestId }, 2);
      const nextApproval = { ...pendingApproval, approvalRequestId: 'approval-2' };

      await handlers.onApprovalRequired(nextApproval, nextApproval, 3);
      await handlers[handlerName]({ approvalRequestId: pendingApproval.approvalRequestId }, 4);

      return { lastSequence: 4 };
    });
    const nextApproval = { ...pendingApproval, approvalRequestId: 'approval-2' };
    const getRunRecovery = vi.fn().mockResolvedValue({ pendingApproval: nextApproval, latestSequence: 4 });
    const service = new RunChatService({ runs: { streamRunEvents, getRunRecovery } } as any);
    const result = await service.continueRunFromRecovery({ runId: 'run-1', pendingApproval } as any, { [handlerName]: onDecision });

    expect(result.pendingApproval).toEqual(nextApproval);
    expect(result.finalStatus).toBe('waiting_for_approval');
    expect(onDecision).toHaveBeenCalledTimes(2);
  });

  it.each(['run.cancelled', 'run.failed'])('does not resurrect the snapshot approval after %s', async terminalEvent => {
    const streamRunEvents = vi.fn().mockImplementation(async (_runId, handlers) => {
      await handlers.onApprovalApproved({ approvalRequestId: pendingApproval.approvalRequestId }, 2);
      return { terminalEvent, lastSequence: 3 };
    });
    const service = new RunChatService({ runs: { streamRunEvents } } as any);
    const result = await service.continueRunFromRecovery({ runId: 'run-1', pendingApproval } as any);

    expect(result.pendingApproval).toBeUndefined();
    expect(result.finalStatus).toBe(terminalEvent === 'run.failed' ? 'failed' : 'cancelled');
  });

  it('returns no active Run when conversation history is terminal', async () => {
    const listRuns = vi.fn().mockResolvedValue([
      { id: 'run-completed', status: 'completed' },
      { id: 'run-failed', status: 'failed' },
    ]);
    const service = new RunChatService({ runs: { listRuns } } as any);

    await expect(service.findLatestActiveRun('conversation-1')).resolves.toBeNull();
  });

  it('reconnects after a clean nonterminal SSE close using the last observed sequence', async () => {
    const streamRunEvents = vi.fn()
      .mockResolvedValueOnce({ lastSequence: 7 })
      .mockResolvedValueOnce({ lastSequence: 10, terminalEvent: 'run.completed' });
    const getRunRecovery = vi.fn().mockResolvedValue({ status: 'running', latestSequence: 9 });
    const getRun = vi.fn().mockResolvedValue({ status: 'running' });
    const getRunResult = vi.fn().mockResolvedValue({
      status: 'completed', message: { id: 'message-1', content: [{ type: 'text', text: 'Done' }] },
    });
    const approveRun = vi.fn();
    const service = new RunChatService({ runs: { streamRunEvents, getRunRecovery, getRun, getRunResult, approveRun } } as any);

    vi.spyOn(service as any, 'delayBeforeNextSseAttempt').mockResolvedValue(undefined);

    const result = await service.continueRunFromRecovery({ runId: 'run-1', latestSequence: 4 } as any);

    expect(result.finalStatus).toBe('completed');
    expect(streamRunEvents).toHaveBeenCalledTimes(2);
    expect(streamRunEvents).toHaveBeenNthCalledWith(2, 'run-1', expect.any(Object), { after: 7 });
    expect(approveRun).not.toHaveBeenCalled();
  });

  it('replays snapshot-covered events to the UI without duplicating fallback text', async () => {
    const onMessageDelta = vi.fn();
    const streamRunEvents = vi.fn().mockResolvedValueOnce({ lastSequence: 7 })
      .mockImplementationOnce(async (_id, handlers) => {
        await handlers.onMessageDelta(' B', { contentItemId: 'text' }, 8);
        await handlers.onMessageDelta(' C', { contentItemId: 'text' }, 9);
        await handlers.onMessageDelta(' D', { contentItemId: 'text' }, 10);

        return { lastSequence: 11, terminalEvent: 'run.failed' };
      });
    const getRunRecovery = vi.fn().mockResolvedValue({ status: 'running', latestSequence: 9,
      partialMessage: { contentItems: [{ type: 'text', contentItemId: 'text', text: 'A B C' }] } });
    const getRun = vi.fn().mockResolvedValue({ status: 'running' });
    const service = new RunChatService({ runs: { streamRunEvents, getRunRecovery, getRun } } as any);

    vi.spyOn(service as any, 'delayBeforeNextSseAttempt').mockResolvedValue(undefined);
    const response = await service.continueRunFromRecovery({ runId: 'run', latestSequence: 4,
      partialMessage: { contentItems: [{ type: 'text', contentItemId: 'text', text: 'A' }] } } as any, { onMessageDelta });

    expect(response.text).toBe('A B C D');
    expect(onMessageDelta).toHaveBeenCalledTimes(3);
    expect(streamRunEvents).toHaveBeenNthCalledWith(2, 'run', expect.any(Object), { after: 7 });
  });

  it.each(['completed', 'cancelled', 'failed'] as const)('recovers %s after a clean SSE close without resubmission', async status => {
    const streamRunEvents = vi.fn().mockResolvedValue({ lastSequence: 7 });
    const getRunRecovery = vi.fn().mockResolvedValue({ status, latestSequence: 10 });
    const getRunResult = vi.fn().mockResolvedValue({ status, message: null });
    const service = new RunChatService({ runs: { streamRunEvents, getRunRecovery, getRunResult } } as any);

    const result = await service.continueRunFromRecovery({ runId: 'run-1', latestSequence: 4 } as any);

    expect(result.finalStatus).toBe(status);
    expect(streamRunEvents).toHaveBeenCalledTimes(1);
    expect(result.pendingApproval).toBeUndefined();
  });

  it('does not reconnect a cleanly closed stream after navigation cancels its recovery', async () => {
    const controller = new AbortController();
    const streamRunEvents = vi.fn().mockResolvedValue({ lastSequence: 7 });
    const getRunRecovery = vi.fn().mockImplementation(async () => {
      controller.abort();
      return { status: 'running', latestSequence: 7 };
    });
    const getRun = vi.fn();
    const service = new RunChatService({ runs: { streamRunEvents, getRunRecovery, getRun } } as any);

    await expect(service.continueRunFromRecovery({ runId: 'run-1' } as any, {}, {
      signal: controller.signal,
    })).rejects.toThrow();
    expect(streamRunEvents).toHaveBeenCalledTimes(1);
    expect(getRun).not.toHaveBeenCalled();
  });

  it('observes a later approval and tool progress while polling after SSE exhaustion', async () => {
    vi.useFakeTimers();
    try {
      const toolInvocation = { type: 'tool_invocation', toolInvocationId: 'tool-1', status: 'executing' };
      const getRunRecovery = vi.fn()
        .mockResolvedValueOnce({ status: 'running', latestSequence: 7, partialMessage: { contentItems: [toolInvocation] } })
        .mockResolvedValueOnce({ status: 'running', latestSequence: 10, pendingApproval });
      const onToolInvocationUpdated = vi.fn();
      const pollRunUntilTerminal = vi.fn();
      const service = new RunChatService({ runs: { getRunRecovery, pollRunUntilTerminal } } as any);
      const resultPromise = (service as any).pollRunAfterSseFailure('run-1', {
        assistantText: '', reasoningText: '', retainedContent: [],
      }, undefined, undefined, { onToolInvocationUpdated });

      await vi.advanceTimersByTimeAsync(2000);

      expect((await resultPromise).pendingApproval).toEqual(pendingApproval);
      expect(onToolInvocationUpdated).toHaveBeenCalledWith(toolInvocation, { toolInvocation }, 7);
      expect(getRunRecovery).toHaveBeenCalledTimes(2);
      expect(pollRunUntilTerminal).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('delegates cancelRun to the runs client', async () => {
    const cancelRun = vi.fn().mockResolvedValue({ runId: 'run-1', status: 'cancelling' });

    const service = new RunChatService({
      runs: {
        cancelRun,
      },
    } as any);

    await expect(service.cancelRun('run-1')).resolves.toEqual({ runId: 'run-1', status: 'cancelling' });
    expect(cancelRun).toHaveBeenCalledWith('run-1', {});
  });

  it('measures each approval once when recovery confirms progress before the stream reconnects', async () => {
    vi.useFakeTimers();
    const pending = (approvalRequestId: string) => ({
      runId: 'run', status: 'running', statusDetail: 'waiting_for_approval', pendingApproval: { approvalRequestId },
    });
    const recordRunExperience = vi.fn().mockResolvedValue(undefined);
    const getRunRecovery = vi.fn()
      .mockResolvedValueOnce(pending('first'))
      .mockResolvedValueOnce({ runId: 'run', status: 'running', statusDetail: 'waiting_for_approval' })
      .mockResolvedValueOnce({ runId: 'run', status: 'running', statusDetail: 'waiting_for_budget' })
      .mockResolvedValueOnce({ runId: 'run', status: 'running', statusDetail: 'waiting_for_recovery' })
      .mockResolvedValueOnce({ runId: 'run', status: 'running', statusDetail: 'cancelling' })
      .mockResolvedValueOnce(pending('second'))
      .mockResolvedValueOnce({ runId: 'run', status: 'running' })
      .mockResolvedValueOnce({ runId: 'run', status: 'completed', resultMessageId: 'result' });
    const service = new RunChatService({ runs: {
      getRunRecovery, recordRunExperience,
      getRunExperienceConfig: async () => ({ sampleRate: 1, inspectionEnabled: true }),
      getRunResult: async () => ({ message: { id: 'result', content: [] } }),
      approveRunApproval: vi.fn(), rejectRunApproval: vi.fn(),
    } } as any);
    const disconnect = service.experience.connect();

    try {
      await Promise.resolve();
      service.experience.start('run', ['final_render']);
      await service.approveRunApproval('run', 'first');
      for (let i = 0; i < 5; i++) {
        vi.advanceTimersByTime(2);
        await service.recoverRun('run');
      }
      vi.advanceTimersByTime(32);
      await service.recoverRun('run');

      await vi.advanceTimersByTimeAsync(5000);
      await service.rejectRunApproval('run', 'second');
      vi.advanceTimersByTime(75);
      await service.recoverRun('run');
      await service.approveRunApproval('run', 'third');
      vi.advanceTimersByTime(15);
      await service.recoverRun('run');

      expect(service.experience.isResult('run', 'result')).toBe(true);
      expect(service.experience.isResult('run', 'earlier')).toBe(false);
      await vi.advanceTimersByTimeAsync(1600);
      expect(recordRunExperience.mock.calls.flatMap(([batch]) => batch.samples)).toEqual([
        { stage: 'approval_resume', durationMs: 42 },
        { stage: 'approval_resume', durationMs: 75 },
        { stage: 'approval_resume', durationMs: 15 },
      ]);
    } finally {
      disconnect();
      vi.useRealTimers();
    }
  });

  it('returns a non-terminal recovery state without requesting a result', async () => {
    const getRunRecovery = vi.fn().mockResolvedValue({
      runId: 'run-1',
      conversationId: 'conversation-1',
      status: 'running',
      latestSequence: 4,
      partialMessage: {
        messageId: null,
        contentItems: [
          { type: 'reasoning_text', text: 'Thinking' },
          { type: 'text', contentItemId: 'gaia_text_1', text: 'Hello' },
        ],
      },
      resultMessageId: null,
      errorMessage: null,
    });
    const getRunResult = vi.fn();

    const service = new RunChatService({
      runs: {
        getRunRecovery,
        getRunResult,
      },
    } as any);

    await expect(service.recoverRun('run-1')).resolves.toEqual({
      run: {
        id: 'run-1',
        conversationId: 'conversation-1',
        status: 'running',
        statusDetail: null,
        resultMessageId: null,
        errorMessage: null,
        errorCode: null,
        errorRetryable: null,
      },
      snapshot: {
        runId: 'run-1',
        conversationId: 'conversation-1',
        status: 'running',
        latestSequence: 4,
        partialMessage: {
          messageId: null,
          contentItems: [
            { type: 'reasoning_text', text: 'Thinking' },
            { type: 'text', contentItemId: 'gaia_text_1', text: 'Hello' },
          ],
        },
        resultMessageId: null,
        errorMessage: null,
      },
      result: null,
      finalStatus: 'running',
    });
    expect(getRunResult).not.toHaveBeenCalled();
  });

  it('returns terminal failure details when result lookup is unavailable', async () => {
    const getRunRecovery = vi.fn().mockResolvedValue({
      runId: 'run-2',
      conversationId: 'conversation-2',
      status: 'failed',
      latestSequence: 8,
      partialMessage: {
        messageId: null,
        contentItems: [{ type: 'text', contentItemId: 'gaia_text_1', text: 'Partial answer' }],
      },
      resultMessageId: null,
      errorMessage: 'provider timeout',
      errorCode: 'provider_timeout',
      errorRetryable: true,
    });
    const getRunResult = vi.fn().mockRejectedValue(new Error('404'));

    const service = new RunChatService({
      runs: {
        getRunRecovery,
        getRunResult,
      },
    } as any);

    await expect(service.recoverRun('run-2')).resolves.toEqual({
      run: {
        id: 'run-2',
        conversationId: 'conversation-2',
        status: 'failed',
        statusDetail: null,
        resultMessageId: null,
        errorMessage: 'provider timeout',
        errorCode: 'provider_timeout',
        errorRetryable: true,
      },
      snapshot: {
        runId: 'run-2',
        conversationId: 'conversation-2',
        status: 'failed',
        latestSequence: 8,
        partialMessage: {
          messageId: null,
          contentItems: [{ type: 'text', contentItemId: 'gaia_text_1', text: 'Partial answer' }],
        },
        resultMessageId: null,
        errorMessage: 'provider timeout',
        errorCode: 'provider_timeout',
        errorRetryable: true,
      },
      result: {
        runId: 'run-2',
        status: 'failed',
        message: null,
        errorMessage: 'provider timeout',
        errorCode: 'provider_timeout',
        errorRetryable: true,
      },
      finalStatus: 'failed',
    });
  });

  it('continues a recovered run from the latest sequence and returns the final result', async () => {
    const streamRunEvents = vi.fn().mockResolvedValue({
      lastSequence: 7,
      terminalEvent: 'run.completed',
      resultMessageId: 'message-2',
      assistantText: 'Hello again',
      reasoningText: 'Continuing',
      terminalPayload: { resultMessageId: 'message-2' },
    });
    const getRunResult = vi.fn().mockResolvedValue({
      runId: 'run-3',
      status: 'completed',
      message: {
        id: 'message-2',
        content: [{ type: 'text', text: 'Hello again' }],
      },
    });

    const service = new RunChatService({
      runs: {
        streamRunEvents,
        getRunResult,
      },
    } as any);

    await expect(service.continueRunFromRecovery({
      runId: 'run-3',
      conversationId: 'conversation-3',
      status: 'running',
      latestSequence: 4,
      partialMessage: {
        messageId: null,
        contentItems: [{ type: 'text', contentItemId: 'gaia_text_1', text: 'Hello' }],
      },
      resultMessageId: null,
      errorMessage: null,
    })).resolves.toEqual({
      runId: 'run-3',
      conversationId: 'conversation-3',
      resultMessageId: 'message-2',
      content: [{ type: 'text', text: 'Hello again' }],
      text: 'Hello again',
      reasoningText: 'Continuing',
      finalStatus: 'completed',
      result: {
        runId: 'run-3',
        status: 'completed',
        message: {
          id: 'message-2',
          content: [{ type: 'text', text: 'Hello again' }],
        },
      },
      terminalPayload: { resultMessageId: 'message-2' },
    });

    expect(streamRunEvents).toHaveBeenCalledWith('run-3', expect.any(Object), { after: 4 });
    expect(getRunResult).toHaveBeenCalledWith('run-3', { signal: undefined });
  });

  it('does not seed continuation reasoning from aggregate text when ordered reasoning exists', async () => {
    const streamRunEvents = vi.fn().mockImplementation(async (_runId, handlers) => {
      await handlers.onReasoningDelta('New reasoning', { delta: 'New reasoning' }, 5);
      return {
        lastSequence: 5,
        terminalEvent: undefined,
        assistantText: '',
        reasoningText: 'New reasoning',
      };
    });
    const getRunRecovery = vi.fn().mockResolvedValue({
      runId: 'run-ordered-reasoning',
      conversationId: 'conversation-ordered-reasoning',
      status: 'cancelled',
      latestSequence: 5,
      partialMessage: null,
      resultMessageId: null,
      errorMessage: null,
    });
    const onReasoningDelta = vi.fn();

    const service = new RunChatService({
      runs: {
        streamRunEvents,
        getRunRecovery,
      },
    } as any);

    const result = await service.continueRunFromRecovery({
      runId: 'run-ordered-reasoning',
      conversationId: 'conversation-ordered-reasoning',
      status: 'running',
      latestSequence: 4,
      partialMessage: {
        messageId: null,
        contentItems: [
          { type: 'reasoning_text', text: 'Previous one' },
          { type: 'reasoning_text', text: 'Previous two' },
        ],
      },
      resultMessageId: null,
      errorMessage: null,
    }, { onReasoningDelta });

    expect(result.reasoningText).toBe('New reasoning');
    expect(onReasoningDelta).toHaveBeenCalledWith('New reasoning', { delta: 'New reasoning' }, 5);
  });

  it('does not double-forward typed events that RunsClient already dispatches', async () => {
    const toolInvocation = {
      type: 'tool_invocation',
      toolInvocationId: 'tool-1',
      contentItemId: 'content-tool-1',
      toolId: 'localAgent',
      functionName: 'local_agent_get_display_info',
      status: 'completed',
    };
    const streamRunEvents = vi.fn().mockImplementation(async (_runId, handlers) => {
      await handlers.onEvent('message.intermediate.delta', { delta: 'Checking' }, 5);
      await handlers.onIntermediateMessageDelta('Checking', { delta: 'Checking' }, 5);
      await handlers.onEvent('message.tool_invocation.updated', { toolInvocation }, 6);
      await handlers.onToolInvocationUpdated(toolInvocation, { toolInvocation }, 6);

      return {
        lastSequence: 6,
        terminalEvent: undefined,
        assistantText: '',
        reasoningText: '',
      };
    });
    const getRunRecovery = vi.fn().mockResolvedValue({
      runId: 'run-intermediate',
      conversationId: 'conversation-intermediate',
      status: 'cancelled',
      latestSequence: 5,
      partialMessage: null,
      resultMessageId: null,
      errorMessage: null,
    });
    const onIntermediateMessageDelta = vi.fn();
    const onToolInvocationUpdated = vi.fn();
    const onEvent = vi.fn();

    const service = new RunChatService({
      runs: {
        streamRunEvents,
        getRunRecovery,
      },
    } as any);

    await service.continueRunFromRecovery({
      runId: 'run-intermediate',
      conversationId: 'conversation-intermediate',
      status: 'running',
      latestSequence: 4,
      partialMessage: null,
      resultMessageId: null,
      errorMessage: null,
    }, { onEvent, onIntermediateMessageDelta, onToolInvocationUpdated });

    expect(onEvent).toHaveBeenCalledTimes(2);
    expect(onEvent).toHaveBeenNthCalledWith(1, 'message.intermediate.delta', { delta: 'Checking' }, 5);
    expect(onEvent).toHaveBeenNthCalledWith(2, 'message.tool_invocation.updated', { toolInvocation }, 6);
    expect(onIntermediateMessageDelta).toHaveBeenCalledTimes(1);
    expect(onIntermediateMessageDelta).toHaveBeenCalledWith('Checking', { delta: 'Checking' }, 5);
    expect(onToolInvocationUpdated).toHaveBeenCalledTimes(1);
    expect(onToolInvocationUpdated).toHaveBeenCalledWith(toolInvocation, { toolInvocation }, 6);
  });

  it('preserves a recovered pending approval and completed context when continuation has no new events', async () => {
    const streamRunEvents = vi.fn().mockResolvedValue({
      lastSequence: 9,
      terminalEvent: undefined,
      approvalRequired: undefined,
    });
    const getRunRecovery = vi.fn().mockResolvedValue({
      runId: 'run-4',
      conversationId: 'conversation-4',
      status: 'running',
      latestSequence: 9,
      partialMessage: {
        messageId: null,
        contentItems: [{ type: 'text', contentItemId: 'gaia_text_1', text: 'Working on it' }],
      },
      resultMessageId: null,
      errorMessage: null,
      pendingApproval,
    });
    const onApprovalRequired = vi.fn();

    const service = new RunChatService({
      runs: {
        streamRunEvents,
        getRunRecovery,
      },
    } as any);

    const result = await service.continueRunFromRecovery({
      runId: 'run-4',
      conversationId: 'conversation-4',
      status: 'running',
      latestSequence: 8,
      partialMessage: {
        messageId: null,
        contentItems: [{ type: 'text', contentItemId: 'gaia_text_1', text: 'Working' }],
      },
      resultMessageId: null,
      errorMessage: null,
    }, { onApprovalRequired });

    expect(result.finalStatus).toBe('waiting_for_approval');
    expect(result.pendingApproval).toEqual(pendingApproval);
    expect(result.pendingApproval?.completedToolCalls).toEqual(pendingApproval.completedToolCalls);
    expect(onApprovalRequired).toHaveBeenCalledWith(pendingApproval, pendingApproval, 9);
  });

  it('returns pending approval from recovery before polling terminal after SSE fallback fails', async () => {
    const getRunRecovery = vi.fn().mockResolvedValue({
      runId: 'run-5',
      conversationId: 'conversation-5',
      status: 'running',
      latestSequence: 12,
      partialMessage: {
        messageId: null,
        contentItems: [
          { type: 'reasoning_text', text: 'Checking policy' },
          { type: 'text', contentItemId: 'gaia_text_1', text: 'Need approval' },
        ],
      },
      resultMessageId: null,
      errorMessage: null,
      pendingApproval,
    });
    const pollRunUntilTerminal = vi.fn();

    const service = new RunChatService({
      runs: {
        getRunRecovery,
        pollRunUntilTerminal,
      },
    } as any);

    const result = await (service as any).pollRunAfterSseFailure('run-5', {
      lastSequence: 10,
      resultMessageId: null,
      assistantText: 'Need',
      reasoningText: '',
      retainedContent: [],
    }, new Error('SSE disconnected'));

    expect(result).toMatchObject({
      lastSequence: 12,
      assistantText: 'Need approval',
      reasoningText: '',
      pendingApproval,
    });
    expect(pollRunUntilTerminal).not.toHaveBeenCalled();
  });

  it('returns empty text for streamed errors with no partial assistant output', async () => {
    const createRun = vi.fn().mockResolvedValue({
      runId: 'run-error',
      conversationId: 'conversation-error',
      status: 'queued',
    });
    const streamRunEvents = vi.fn().mockResolvedValue({
      lastSequence: 0,
      terminalEvent: 'error',
      terminalPayload: { error: 'provider rejected the request' },
      assistantText: '',
      reasoningText: '',
    });

    const service = new RunChatService({
      runs: {
        createRun,
        streamRunEvents,
      },
    } as any);

    const result = await service.sendMessageWithRunStream('hello', 'conversation-error');

    expect(result.finalStatus).toBe('error');
    expect(result.text).toBe('');
    expect(result.terminalPayload).toEqual({ error: 'provider rejected the request' });
  });

  it('forwards the persisted trigger message identity when a Run is created', async () => {
    const createRun = vi.fn().mockResolvedValue({
      runId: 'run-identity',
      conversationId: 'conversation-identity',
      triggerMessageId: 'user-message-identity',
      status: 'queued',
    });
    const streamRunEvents = vi.fn().mockResolvedValue({
      lastSequence: 1,
      terminalEvent: 'run.cancelled',
      assistantText: '',
      reasoningText: '',
    });
    const onRunCreated = vi.fn();
    const service = new RunChatService({
      runs: { createRun, streamRunEvents },
    } as any);

    await service.sendMessageWithRunStream(
      'hello',
      'conversation-identity',
      { model: 'openai/gpt-6-astra', settings: { reasoningEffort: 'max' } },
      { onRunCreated },
    );

    expect(createRun).toHaveBeenCalledWith(expect.objectContaining({
      model: 'openai/gpt-6-astra',
      settings: { reasoningEffort: 'max' },
    }));
    expect(onRunCreated).toHaveBeenCalledWith(
      'run-identity',
      'conversation-identity',
      'user-message-identity',
    );
  });
});
