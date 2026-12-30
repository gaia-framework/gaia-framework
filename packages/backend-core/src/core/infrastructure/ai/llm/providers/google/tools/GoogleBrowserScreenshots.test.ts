import assert from 'node:assert/strict';
import { GoogleGenAI, type Content, type Part } from '@google/genai';
import { OAuth2Client } from 'google-auth-library';
import sinon from 'sinon';
import type { RunApprovalCheckpoint } from '../../../../../../domain/models/runs/RunApproval.js';
import { GoogleAIService } from '../GoogleAIService.js';
import { GoogleApprovalCoordinator } from './GoogleApprovalCoordinator.js';
import { withBrowserScreenshots } from './GoogleBrowserScreenshots.js';

const jpeg = '/9j/AA==';
const image = { type: 'input_image', detail: 'high', image_url: 'data:image/jpeg;base64,' + jpeg };
const browser = { name: 'code_browser', response: { output: [image] } };
const generation = { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: 'Done' }] } }] };

function createService(provider: 'google' | 'vertex') {
  const fields: Record<string, string> = {
    'ai.llm.providers.google.apiKey': 'fixture',
    'ai.vertex.project': 'fixture',
    'ai.vertex.location': 'global',
  };
  const service = new GoogleAIService(
    { error() {} } as never,
    { getSchemasForTools: () => [] } as never,
    { getOptionalString: (key: string) => fields[key] } as never,
    undefined,
    provider,
  );

  if (provider === 'vertex') {
    // Keep the real SDK serializer while avoiding any credential discovery.
    const authClient = new OAuth2Client();
    authClient.setCredentials({ access_token: 'fixture', expiry_date: Date.now() + 3600_000 });
    Reflect.set(service, 'client', new GoogleGenAI({
      enterprise: true, project: 'fixture', location: 'global', googleAuthOptions: { authClient: authClient as never },
    }));
  }

  return service;
}

function assertImage(part: Part, id?: string) {
  const response = part.functionResponse;
  assert.equal(response?.name, 'code_browser');
  assert.equal(response.id, id);
  const displayName = response.parts?.[0].inlineData?.displayName;
  assert(displayName);
  assert.deepEqual(response.response, { output: { $ref: displayName } });
  assert.deepEqual(response.parts, [{ inlineData: { data: jpeg, mimeType: 'image/jpeg', displayName } }]);
  return displayName;
}

describe('Google Code browser screenshots', () => {
  for (const provider of ['google', 'vertex'] as const) {
    it(`sends the same native JPEG in ${provider} count, buffered and streaming requests after durable approval`, async () => {
      const sandbox = sinon.createSandbox();
      const requests: Content[][] = [];

      try {
        sandbox.stub(globalThis, 'fetch').callsFake(async (input, init) => {
          const payload = JSON.parse(String(init?.body));
          requests.push(payload.generateContentRequest?.contents ?? payload.contents);

          if (String(input).includes(':countTokens')) return Response.json({ totalTokens: 89 });
          if (String(input).includes(':streamGenerateContent')) {
            return new Response(`data: ${JSON.stringify(generation)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
          }

          return Response.json(generation);
        });

        const service = createService(provider);
        const model = provider + '/gemini-3.5-flash';
        const checkpoint = {
          id: 'checkpoint',
          runId: 'run',
          durableExecution: true,
          provider: service.route.checkpoint,
          continuationDelta: [{ kind: 'protected_provider_continuation' }],
          toolCalls: [{
            providerCallId: 'shot',
            toolName: 'code_browser',
            toolArguments: { op: 'screenshot' },
            toolArgumentsHash: 'hash',
            approvalRequired: true,
            approvalStatus: 'approved',
            executionStatus: 'succeeded',
            output: { media: 'stored' },
          }],
        } as unknown as RunApprovalCheckpoint;
        const continuation = {
          role: 'model',
          parts: [{ thoughtSignature: 'signature', functionCall: { name: 'code_browser', id: 'shot', args: { op: 'screenshot' } } }],
        };
        const approvals = {
          hashToolArguments: () => 'hash',
          resolveProviderContinuation: async () => [{ kind: 'google_contents', contents: [continuation] }],
          markCheckpointExecuting: async () => checkpoint,
          getActiveCheckpointForRun: async () => checkpoint,
          markCheckpointConsumed: async () => checkpoint,
          resolveToolResult: sinon.stub().resolves([image]),
        };
        const execute = sinon.stub();
        const coordinator = new GoogleApprovalCoordinator(
          approvals as never, { execute } as never, undefined, undefined, model,
          { protect: sinon.stub(), unprotect: sinon.stub() }, service.route,
        );
        const { contents } = await coordinator.resume(checkpoint, {
          userId: 'owner', runId: 'run', execution: { durable: true, maxToolCallRounds: null },
        });

        sinon.assert.notCalled(execute);
        sinon.assert.calledOnceWithExactly(approvals.resolveToolResult, { media: 'stored' }, 'owner');
        assert.equal(await service.countTokens(contents, model), 89);
        await service.getModelResponse(contents, model, { tools: [] });
        const stream = await service.getModelResponseStream(contents, model, { tools: [] });
        for await (const chunk of stream) assert.equal(chunk.candidates?.[0].content?.parts?.[0].text, 'Done');

        assert.equal(requests.length, 3);
        for (const request of requests) {
          assert.deepEqual(request[0], continuation);
          assertImage(request[1].parts![0], 'shot');
          assert(!JSON.stringify(request).includes('data:image/jpeg'));
        }

        assert.deepEqual(contents[1].parts?.[0].functionResponse?.response, { output: [image] });
        assert.deepEqual(checkpoint.toolCalls[0].output, { media: 'stored' });
      } finally {
        sandbox.restore();
      }
    });
  }

  it('preserves parallel call order, distinct names and absent IDs without mutating replay data', () => {
    const read = { functionResponse: { name: 'code_browser', response: { output: { title: 'Page' } } } };
    const original = [{ role: 'user', parts: [
      { functionResponse: browser }, read, { functionResponse: { ...browser, id: 'second' } },
    ] }];
    const prepared = withBrowserScreenshots(original);
    const [first, middle, last] = prepared[0].parts!;

    assert.equal(middle, read);
    assert.notEqual(assertImage(first), assertImage(last, 'second'));
    assert.equal(withBrowserScreenshots(prepared), prepared);
    assert.deepEqual(withBrowserScreenshots(original), prepared);
    assert.equal(original[0].parts[0].functionResponse, browser);
  });

  it('does not reinterpret assistant tools, failed responses, user text, remote images or invalid screenshots', () => {
    const messages: Content[] = [
      { role: 'model', parts: [{ functionResponse: browser }] },
      { role: 'user', parts: [
        { text: image.image_url },
        { functionResponse: { ...browser, name: 'other_tool' } },
        { functionResponse: { ...browser, response: { error: [image] } } },
        { functionResponse: { ...browser, response: { output: { kind: 'tool_result_omitted' } } } },
        { functionResponse: { ...browser, response: { output: [{ ...image, image_url: 'https://example.invalid/a.jpg' }] } } },
        { functionResponse: { ...browser, response: { output: [{ ...image, image_url: image.image_url + '!!!!' }] } } },
      ] },
    ];
    assert.equal(withBrowserScreenshots(messages), messages);
  });
});
