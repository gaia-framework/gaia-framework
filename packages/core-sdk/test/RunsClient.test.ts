import assert from "node:assert/strict";
import test from "node:test";
import { ApiClientError } from "../src/clients/AuthClient.js";
import { RunsClient } from "../src/clients/RunsClient.js";
import type { Transport } from "../src/transport/index.js";

test('Run inspection uses the public client and preserves incomplete, estimated usage', async () => {
  const { RunsClient: PublicClient } = await import('../src/index.js');
  const signal = new AbortController().signal;
  const inspection = {
    runId: 'run/1', status: 'completed', createdAt: '2026-11-06T09:00:00.000Z',
    context: {}, gaps: ['snapshot_unavailable'],
    usage: { reservations: 1, unpriced: 0, missingTokenReports: 1, estimatedCostMicroUnits: 7 },
    timeline: [{ kind: 'reservation', at: '2026-11-06T09:00:01.000Z', usage: { estimatedCostMicroUnits: 7 } }],
  };
  const client = new PublicClient({ request: async (path, options, token) => {
    assert.equal(path, '/runs/run%2F1/inspection');
    assert.equal(options?.method, 'GET');
    assert.equal(options?.signal, signal);
    assert.equal(token, 'test-token');
    return Response.json(inspection);
  } });

  assert.deepEqual(await client.getRunInspection('run/1', { signal, token: 'test-token' }), inspection);
  await assert.rejects(createClient(Response.json({ error: 'Run not found' }, { status: 404 })).getRunInspection('absent'), ApiClientError);
});

test('Run observation endpoints propagate cancellation and only send explicit fields', async () => {
  const signal = new AbortController().signal;
  const requests: unknown[] = [];
  const client = new RunsClient({
    request: async (path, init, token) => {
      assert.equal(init?.signal, signal);
      assert.equal(token, 'session');
      requests.push([init?.method, path, init?.body && JSON.parse(String(init.body))]);
      return Response.json({ ok: true });
    },
  });
  const options = { token: 'session', signal };
  const feedback = { rating: 'negative', reason: 'slow' } as const;
  const samples = [{ stage: 'first_text' as const, durationMs: 10 }];
  await client.getRunExperienceConfig(options);
  await client.getConversationInspection('chat/id', { ...options, before: 'id?hidden' });
  const coverage = [{ stage: 'first_text' as const, outcome: 'started' as const, count: 1, rawId: 'private' }];
  await client.recordRunExperience({ platform: 'web', samples: [], coverage }, options);
  const batch = {
    platform: 'web' as const, runId: 'private', samples: [{ ...samples[0], prompt: 'private' }],
  };
  const rating = { ...feedback, freeText: 'private' };
  await client.recordRunExperience(batch, options);
  await client.rateRun('run/1', rating, options);
  await client.getRunEvaluationSample('run/1', options);
  assert.deepEqual(requests, [
    ['GET', '/runs/experience/config', undefined],
    ['GET', '/runs/conversations/chat%2Fid/inspection?before=id%3Fhidden', undefined],
    ['POST', '/runs/experience', { platform: 'web', samples: [],
      coverage: [{ stage: 'first_text', outcome: 'started', count: 1 }] }],
    ['POST', '/runs/experience', { platform: 'web', samples }],
    ['POST', '/runs/run%2F1/feedback', feedback],
    ['GET', '/runs/run%2F1/inspection/sample', undefined],
  ]);
});

const createClient = (response: Response) => new RunsClient({
  request: async () => response,
} satisfies Transport);

test('Run creation sends the painted selection separately and omits it for ordinary chat', async () => {
  const bodies: Record<string, unknown>[] = [];
  const client = new RunsClient({ request: async (_path, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ runId: 'run' });
  } });
  const content = [{ type: 'image' as const, mediaId: 'source' }];
  const imageEditSelection = { model: 'bfl/flux-3.1-image', maskSourceMediaId: 'source', maskMediaId: 'mask' };
  await client.createRun({ conversationId: 'chat', content, imageEditSelection });
  await client.createRun({ conversationId: 'chat', content });
  assert.deepEqual(bodies[0].imageEditSelection, imageEditSelection);
  assert.deepEqual(bodies[0].content, content);
  assert.equal('imageEditSelection' in bodies[1], false);
});

test('Run detail and list retain watcher provenance for SDK and bot consumers', async () => {
  const run = { id: 'r', conversationId: 'chat', status: 'completed', origin: 'watcher', watcherId: 'w', watcherCheckId: 'c' };
  const detail = await createClient(Response.json(run)).getRun('r');
  const [listed] = await createClient(Response.json({ runs: [run] })).listRuns('chat');
  for (const item of [detail, listed]) {
    assert.equal(item.origin, 'watcher');
    assert.equal(item.watcherId, 'w');
    assert.equal(item.watcherCheckId, 'c');
  }
});

test('Run detail retains workflow execution and exact step operation provenance', async () => {
  const run = { id: 'child-run', conversationId: 'chat', status: 'completed', origin: 'workflow',
    workflowRunId: 'execution', workflowStepId: 'summary', workflowOperationId: 'operation' };
  const detail = await createClient(Response.json(run)).getRun(run.id);
  assert.deepEqual([detail.origin, detail.workflowRunId, detail.workflowStepId, detail.workflowOperationId],
    ['workflow', 'execution', 'summary', 'operation']);
});

test('Run listings opt into active filtering without changing default requests', async () => {
  const paths: string[] = [];
  const client = new RunsClient({
    request: async (path) => {
      paths.push(path);
      return new Response('{"runs":[]}');
    },
  } satisfies Transport);

  await client.listRuns('conversation/1', { limit: 10 });
  await client.listRuns('conversation/1', { limit: 10, activeOnly: true });
  await client.listRuns('conversation/1', { activeOnly: false });

  assert.deepEqual(paths, [
    '/runs?conversationId=conversation%2F1&limit=10',
    '/runs?conversationId=conversation%2F1&limit=10&activeOnly=true',
    '/runs?conversationId=conversation%2F1&activeOnly=false',
  ]);
  });

for (const terminalIncludesMessage of [true, false]) {
  test(`createAndStreamResult retains saved metadata through ${terminalIncludesMessage ? 'terminal SSE' : 'legacy result lookup'}`, async () => {
    const message = { id: 'saved', content: [{ type: 'text' as const, text: 'Saved answer' }],
      webSources: { version: 1 as const, entries: [] },
      voice: { sessionId: 'call', kind: 'task_result' as const },
      realtime: { source: { sessionId: 'call', entryId: 'entry' } } };
    const paths: string[] = [];
    const client = new RunsClient({ request: async (path: string) => {
      paths.push(path);

      if (path.endsWith('/events')) {
        const payload = { runId: 'run', resultMessageId: message.id, ...(terminalIncludesMessage ? { message } : {}) };

        return new Response(`id: 1\nevent: run.completed\ndata: ${JSON.stringify(payload)}\n\n`);
      }

      return Response.json(path.endsWith('/result') ? { runId: 'run', status: 'completed', message } : { runId: 'run' });
    } } satisfies Transport);
    const response = await client.createAndStreamResult({ conversationId: 'chat', content: [{ type: 'text', text: 'Question' }] });

    assert.deepEqual(response.result?.message, message);
    assert.equal(paths.filter(path => path.endsWith('/result')).length, terminalIncludesMessage ? 0 : 1);
  });
}

test('adopts the saved message and sources from run.completed after provisional completion', async () => {
  const message = { id: 'saved', content: [{ type: 'text' as const, text: 'Final saved answer' }], webSources: {
    version: 1 as const, entries: [{ sourceRef: 'one', toolInvocationId: 'search', url: 'https://example.com', faviconUrl: 'https://example.com/favicon.ico',
      observedKind: 'search_result' as const, observedAt: '2026-10-20T12:00:00Z', citedInAnswer: true }],
  } };
  const events = [
    { event: 'message.completed', data: { message: { id: 'provisional', content: [{ type: 'text', text: 'Draft' }] } } },
    { event: 'run.completed', data: { runId: 'run', resultMessageId: 'saved', message } },
  ];
  const client = createClient(new Response(events.map(({ event, data }, index) =>
    `id: ${index + 1}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('')));
  const stream = await client.streamRunEvents('run');

  assert.equal(stream.resultMessageId, 'saved');
  assert.equal(stream.assistantText, 'Final saved answer');
  assert.deepEqual(stream.message, message);
});

test('policy and shared budget extensions preserve owner transport, idempotency, revision and explicit null', async () => {
  const calls: Array<{ path: string; init?: RequestInit; token?: string }> = [];
  const client = new RunsClient({
    request: async (path, init, token) => {
      calls.push({ path, init, token });

      return new Response('{"revision":3}', { status: 200 });
    }
  } satisfies Transport);
  const policy = {
    idempotencyKey: 'policy-change',
    expectedRevision: 2,
    limits: { maxToolCallRounds: null, deadlineAt: null }
  };
  const shared = {
    idempotencyKey: 'budget-change',
    expectedRevision: 4,
    limits: { maxRequests: null, maxReservedOutputTokens: 1000 }
  };

  await client.extendExecutionPolicy('run/id', policy, { token: 'fixture-owner' });
  await client.extendSharedBudget('run/id', shared, { token: 'fixture-owner' });

  assert.equal(calls[0].path, '/runs/run%2Fid/execution/extend');
  assert.equal(calls[1].path, '/runs/run%2Fid/budget/extend');
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), policy);
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), shared);
  assert.ok(calls.every(call => call.token === 'fixture-owner' && call.init?.method === 'POST'));
});

test('Run creation preserves optional unlimited policy and workspace attachment without a mode flag', async () => {
  let body: unknown;
  const client = new RunsClient({
    request: async (_path, init) => {
      body = JSON.parse(String(init?.body));

      return new Response('{"runId":"run-1","conversationId":"conversation-1","status":"queued"}', { status: 202 });
    },
  } satisfies Transport);
  const request = {
    conversationId: 'conversation-1',
    content: [{ type: 'text' as const, text: 'Continue working' }],
    execution: { maxToolCallRounds: null, maxDurationMs: null, context: { mode: 'auto' as const } },
    workspaceIds: ['workspace-1'],
    computerId: 'd539ad18-1d13-4efe-b480-abd0a7cd217e',
  };

  await client.createRun(request);

  assert.deepEqual(body, request);
});

test('ordinary Run creation omits execution policy and retains backend defaults', async () => {
  const request = { conversationId: 'conversation-1', content: [{ type: 'text' as const, text: 'Hello' }] };
  const client = new RunsClient({
    request: async (_path, init) => {
      assert.deepEqual(JSON.parse(String(init?.body)), request);

      return new Response('{"runId":"run-1","conversationId":"conversation-1","status":"queued"}', { status: 202 });
    },
  } satisfies Transport);

  await client.createRun(request);
});

test('preserves the explicit policy rejection when an older caller requests legacy execution', async () => {
  const client = createClient(new Response(JSON.stringify({
    error: 'Task Runs require checkpointed execution; execution.durable=false is no longer supported.',
    code: 'run_execution_policy_rejected',
  }), { status: 422 }));

  await assert.rejects(client.createRun({
    conversationId: 'conversation-1',
    content: [{ type: 'text', text: 'Hello' }],
    execution: { durable: false },
  }), (error: unknown) => {
    assert.ok(error instanceof ApiClientError);
    assert.equal(error.code, 'run_execution_policy_rejected');

    return true;
  });
});

test('clarification answers retain their command identity and use the authenticated transport', async () => {
  const requests: unknown[][] = [];
  const client = new RunsClient({
    request: async (...args) => {
      requests.push(args);

      return new Response('{"status":"accepted"}', { status: 202 });
    }
  } satisfies Transport);
  const context = {
    sessionId: 'session/id',
    taskId: 'task/id',
    taskRevision: 3,
    holdId: 'hold',
    question: 'Which city?'
  };

  await client.answerVoiceClarification(context, 'Toledo', 'same-command', { token: 'test-token' });
  await client.answerVoiceClarification(context, 'Toledo', 'same-command', { token: 'test-token' });

  assert.equal(requests[0][0], '/voice/sessions/session%2Fid/tasks/task%2Fid/clarifications');
  assert.deepEqual(requests[0], requests[1]);
  assert.equal((requests[0][1] as RequestInit).method, 'POST');
  assert.deepEqual(JSON.parse(String((requests[0][1] as RequestInit).body)), { holdId: 'hold', text: 'Toledo', commandId: 'same-command' });
  assert.equal(requests[0][2], 'test-token');
});

for (const event of ['run.failed', 'run.cancelled']) {
  test(`${event} retains the durable partial result ID`, async () => {
    const data = { runId: 'run-1', resultMessageId: 'saved-image-message' };
    const client = createClient(new Response(`id: 3\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
    const result = await client.streamRunEvents('run-1', {});

    assert.equal(result.resultMessageId, 'saved-image-message');
    assert.equal(result.terminalEvent, event);
  });
}

for (const event of ['approval.approved', 'approval.rejected']) {
  for (const matching of [true, false]) {
    test(`${event} clears only a matching buffered pending approval (${matching})`, async () => {
      const events = [
        { event: 'approval.required', data: { approvalRequestId: 'approval-next', gatedToolCalls: [] } },
        { event, data: { approvalRequestId: matching ? 'approval-next' : 'approval-old' } },
      ];
      const client = createClient(new Response(events.map((
        { event, data },
        index
      ) =>
        `id: ${index + 1}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('')));
      const decisions: string[] = [];

      const record = (data: { approvalRequestId: string }) => {
        decisions.push(data.approvalRequestId);
      };

      const result = await client.streamRunEvents('run-1', { onApprovalApproved: record, onApprovalRejected: record });

      assert.equal(result.approvalRequired?.approvalRequestId, matching ? undefined : 'approval-next');
      assert.deepEqual(decisions, [matching ? 'approval-next' : 'approval-old']);
    });
  }
}

test('forwards the bounded Run listing limit', async () => {
  let requestedPath = '';
  const client = new RunsClient({
    request: async path => {
      requestedPath = path;

      return new Response(JSON.stringify({ runs: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  } satisfies Transport);

  await client.listRuns('conversation 1', { limit: 75 });

  assert.equal(requestedPath, '/runs?conversationId=conversation+1&limit=75');
});

test('forwards approved and executing canonical tool updates in order with original IDs', async () => {
  const invocations = ['approved', 'executing'].map(status => ({
    type: 'tool_invocation',
    toolInvocationId: 'original-invocation',
    contentItemId: 'original-content',
    toolId: 'email',
    functionName: 'send_email',
    status
  }));
  const events = invocations.map(toolInvocation => ({ event: 'message.tool_invocation.updated', data: { toolInvocation } }));
  const wire = events.map(({ event, data }, index) => `id: ${index + 1}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('')
    + 'id: 3\nevent: run.completed\ndata: {}\n\n';
  const received: unknown[] = [];
  const client = createClient(new Response(wire));

  await client.streamRunEvents('run-1', {
    onToolInvocationUpdated: item => {
      received.push(item);
    }
  });

  assert.deepEqual(received, invocations);
});

test("parses typed Run creation failures", async () => {
  const client = createClient(new Response(JSON.stringify({
    error: "The selected model is not available.",
    code: "run_model_unavailable",
    details: { retryable: false },
  }), {
    status: 422,
    headers: { "Content-Type": "application/json" },
  }));

  await assert.rejects(client.createRun({
    conversationId: "conversation-1",
    content: [{ type: "text", text: "Hello" }],
  }), (error: unknown) => {
    assert.ok(error instanceof ApiClientError);
    assert.equal(error.status, 422);
    assert.equal(error.code, "run_model_unavailable");
    assert.equal(error.retryable, false);

    return true;
  });
});

test("parses typed failures before opening a Run event stream", async () => {
  const client = createClient(new Response(JSON.stringify({
    error: "The model provider did not respond in time.",
    code: "provider_timeout",
    retryable: true,
  }), {
    status: 504,
    headers: { "Content-Type": "application/json" },
  }));

  await assert.rejects(client.streamRunEvents("run-1"), (error: unknown) => {
    assert.ok(error instanceof ApiClientError);
    assert.equal(error.status, 504);
    assert.equal(error.code, "provider_timeout");
    assert.equal(error.retryable, true);

    return true;
  });
});

test("streams ordered Run events and preserves typed terminal failure metadata", async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(`${[
        "id: 1",
        "event: message.delta",
        'data: {"delta":"Partial"}',
        "",
        "id: 2",
        "event: run.failed",
        'data: {"error":"Provider unavailable","code":"provider_unavailable","retryable":true}',
        "",
      ].join("\n")}\n`));
    },
    cancel() {
      cancelled = true;
    },
  });
  const client = createClient(new Response(body, { status: 200 }));
  const observed: string[] = [];

  const result = await client.streamRunEvents("run-1", {
    onEvent: event => observed.push(event),
  });

  assert.deepEqual(observed, ["message.delta", "run.failed"]);
  assert.equal(result.assistantText, "Partial");
  assert.equal(result.lastSequence, 2);
  assert.equal(result.terminalEvent, "run.failed");
  assert.deepEqual(result.terminalPayload, {
    error: "Provider unavailable",
    code: "provider_unavailable",
    retryable: true,
  });
  assert.equal(cancelled, true);
});

test("flushes a final SSE event at normal EOF without cancelling the reader", async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode([
        "id: 1",
        "event: run.completed",
        'data: {"resultMessageId":"message-1"}',
      ].join("\n")));
      controller.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  const client = createClient(new Response(body, { status: 200 }));

  const result = await client.streamRunEvents("run-1");

  assert.equal(result.lastSequence, 1);
  assert.equal(result.terminalEvent, "run.completed");
  assert.equal(result.resultMessageId, "message-1");
  assert.equal(cancelled, false);
});

for (const hasSubagents of [true, false]) {
  test(`forwards the delegation history filter (${hasSubagents})`, async () => {
    let url = '';
    const client = new RunsClient({
      request: async (path) => {
        url = path;
        return new Response('{"runs":[]}');
      },
    } satisfies Transport);

    await client.listRuns('chat', { hasSubagents });

    assert.equal(url, `/runs?conversationId=chat&hasSubagents=${hasSubagents}`);
  });
}

test('worker reports and parent progress preserve distinct authorship through the real SSE client', async () => {
  const report = { id: 'report-1', subagentId: 'worker', childRunId: 'child', parentRunId: 'parent',
    sequence: 1, message: 'Verified the schema', createdAt: '2026-10-21T20:00:00Z' };
  const update = { event: 'message.intermediate.delta', type: 'message.intermediate.delta',
    contentItemId: 'subagent_update_event', text: 'The worker verified the schema; checking compatibility next.',
    delta: 'The worker verified the schema; checking compatibility next.' };
  const events = [
    { event: 'subagent.progress', data: { subagentId: 'worker', report } },
    { event: 'message.intermediate.delta', data: update },
    { event: 'run.completed', data: { runId: 'parent', resultMessageId: 'final-result' } },
  ];
  const client = createClient(new Response(events.map(({ event, data }, index) =>
    `id: ${index + 11}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('')));
  const progress: unknown[] = [];
  const intermediate: unknown[] = [];
  const finalDeltas: string[] = [];
  const result = await client.streamRunEvents('parent', {
    onEvent: (event, data, sequence) => { if (event === 'subagent.progress') progress.push({ data, sequence }); },
    onIntermediateMessageDelta: (delta, data, sequence) => { intermediate.push({ delta, data, sequence }); },
    onMessageDelta: delta => { finalDeltas.push(delta); },
  }, { after: 10 });

  assert.deepEqual(progress, [{ data: { subagentId: 'worker', report }, sequence: 11 }]);
  assert.deepEqual(intermediate, [{ delta: update.delta, data: update, sequence: 12 }]);
  assert.deepEqual(finalDeltas, []);
  assert.equal(result.resultMessageId, 'final-result');
  assert.equal(result.terminalEvent, 'run.completed');
});

test('original tool results use authenticated transport with encoded identifiers', async () => {
  const expected = { providerCallId: 'call/id', executionStatus: 'succeeded', output: { text: 'full output' } };
  const client = new RunsClient({
    request: async (path, init, token) => {
      assert.equal(path, '/runs/run%2Fid/tool-results/checkpoint%2Fid/call%2Fid');
      assert.equal(init?.method, 'GET');
      assert.equal(token, 'token');

      return new Response(JSON.stringify(expected), { status: 200 });
    },
  } satisfies Transport);

  assert.deepEqual(await client.getRunToolResult('run/id', 'checkpoint/id', 'call/id', { token: 'token' }), expected);
});
