import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import type { GoogleWorkspaceGateway } from '../../../../src/modules/integrations/application/ports/providers/GoogleWorkspaceGateway.js';
import type { LLMProviderFactoryRegistration } from '../../../../src/core/domain/ports/ai/llm/LLMProviderFactory.js';
import type { MessageContentInput } from '../../../../src/core/domain/models/messages/Message.js';
import type { RunApprovalJsonValue } from '../../../../src/core/domain/models/runs/RunApproval.js';

interface FixtureOperation {
  functionName: string;
  arguments: RunApprovalJsonValue;
}

export function simulatedGoogleGateway(base: string, callback: string): GoogleWorkspaceGateway {
  async function request(path: string, body?: unknown, token?: string) {
    const response = await fetch(`${base}${path}`, {
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(10_000),
      redirect: 'error',
    });

    assert.equal(response.status, 200, 'Simulated Google HTTP status');

    return await response.json() as Record<string, unknown>;
  }

  return {
    authorizationUrl(state, verifier, scopes) {
      const url = new URL('/authorize', base);
      url.search = new URLSearchParams({
        state,
        redirect_uri: callback,
        scope: scopes.join(' '),
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      }).toString();

      return url.toString();
    },
    exchangeCode: async (code, verifier) => await request('/token', { code, verifier }),
    refresh: async refreshToken => await request('/token', { refreshToken }),
    identity: async token => await request('/identity', undefined, token) as { sub: string; email: string },
    revoke: async token => { await request('/revoke', { token }); },
    json: async (token, service, path, query = {}, body) => {
      const url = new URL(`/${service}${path}`, base);
      url.search = new URLSearchParams(query).toString();

      return request(url.pathname + url.search, body, token);
    },
    bytes: async () => { throw new Error('Recovery fixture does not download files'); },
    calendar: async () => { throw new Error('Gmail recovery fixture does not access calendars'); },
  };
}

/** Exercises the public approval-aware provider extension, without an external model. */
export const googleRecoveryLLM: LLMProviderFactoryRegistration = {
  id: 'google-recovery-fixture',
  toolApprovals: { continuationCodec: { version: 1, encode: () => [null], decode: () => null } },
  create: ({ toolCalls }) => ({
    id: 'google-recovery-fixture',
    getModels: async () => [{
      id: 'google-recovery-fixture/tool',
      providerModel: 'tool',
      displayName: 'Simulated Google recovery fixture',
      provider: 'Fixture',
      type: 'llm',
      supportsTools: true,
      maxContextLength: 32768,
      maxOutputTokens: 2048,
    }],
    isValidModel: async model => model === 'google-recovery-fixture/tool',
    getResponse: async () => { throw new Error('Recovery fixture requires streaming'); },
    async *getResponseStream(options) {
      assert(options.toolExecutionContext && options.runId);
      const context = options.toolExecutionContext;
      const text = options.messages.at(-1)?.content?.find(item => item.type === 'text');
      const operation: FixtureOperation | undefined = options.approvalResumeCheckpoint
        ? undefined
        : JSON.parse(text?.type === 'text' ? text.text : '{}');

      if (operation) assert(['gmail_send', 'gmail_search'].includes(operation.functionName));

      const events = options.approvalResumeCheckpoint
        ? toolCalls.resume({
          checkpoint: options.approvalResumeCheckpoint,
          model: options.model,
          selectedTools: options.tools ?? [],
          context,
          abortSignal: options.abortSignal,
        })
        : toolCalls.execute({
          runId: options.runId,
          userId: options.userId,
          model: options.model,
          baseMessageCount: options.messages.length,
          selectedTools: options.tools ?? [],
          calls: [{ providerCallId: randomUUID(), toolName: operation!.functionName, arguments: operation!.arguments }],
          continuation: null,
          context,
          abortSignal: options.abortSignal,
        });
      const content: MessageContentInput[] = [];

      for await (const event of events) {
        if (event.kind === 'approval_required') {
          yield event.event;

          return;
        }

        if (event.kind === 'tool_invocation') {
          const index = content.findIndex(item => item.type === 'tool_invocation' && item.toolInvocationId === event.toolInvocation.toolInvocationId);

          if (index >= 0) content[index] = event.toolInvocation;
          else content.push(event.toolInvocation);

          yield {
            type: 'message.tool_invocation.updated',
            event: 'message.tool_invocation.updated',
            toolInvocation: event.toolInvocation
          };
        }
      }

      content.push({ type: 'text', text: 'Simulated Google recovery fixture finished.' });
      yield { type: 'message.completed', event: 'message.completed', message: { role: 'assistant', content } };
    },
  }),
};
