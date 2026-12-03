import 'reflect-metadata';
import assert from 'node:assert/strict';
import OpenAI from 'openai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { OpenAIResponsesApiService } from '../../../src/core/infrastructure/ai/llm/providers/openai/responses/OpenAIResponsesApiService.js';
import { ResponsesApiStreamService } from '../../../src/core/infrastructure/services/chat/ResponsesApiStreamService.js';
import { OpenAIResponsesContextAdapter } from '../../../src/core/infrastructure/ai/llm/context/OpenAIResponsesContextAdapter.js';
import { DefaultRunApprovalService } from '../../../src/core/infrastructure/services/runs/approval/DefaultRunApprovalService.js';
import { DefaultToolExecutor } from '../../../src/core/infrastructure/ai/tools/executors/DefaultToolExecutor.js';
import { ToolProcessor } from '../../../src/core/infrastructure/ai/tools/processing/ToolProcessor.js';
import { WinstonLoggerService } from '../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import { ToolRoundBudget } from '../../../src/core/domain/services/runs/ToolRoundBudget.js';
import { RunRecoveryRequiredError } from '../../../src/core/domain/errors/RunRecoveryRequiredError.js';
import type { RunExecutionSession } from '../../../src/core/domain/services/runs/RunExecutionSession.js';
import type { RunApprovalCheckpoint } from '../../../src/core/domain/models/runs/RunApproval.js';
import type { ToolInvocationService } from '../../../src/core/domain/services/tools/ToolInvocationService.js';

describe('Responses approval transport binding', () => {
  for (const streaming of [false, true]) {
    it(`checks durable identity before checkpoint decryption, claims or provider I/O (streaming=${streaming})`, async () => {
      const sandbox = sinon.createSandbox();
      try {
        const logger = sandbox.createStubInstance(WinstonLoggerService);
        const approvals = sandbox.createStubInstance(DefaultRunApprovalService);
        const executor = sandbox.createStubInstance(DefaultToolExecutor);
        const processor = sandbox.createStubInstance(ToolProcessor);
        processor.toTools.returns([]);
        const config = sandbox.createStubInstance(ConfigService);
        const request = sandbox.stub().rejects(new Error('Unexpected provider request'));
        const client = new OpenAI({ apiKey: 'unit-test-only', baseURL: 'https://example.services.ai.azure.com/openai/v1/', fetch: request });
        const assertBinding = sandbox.stub().rejects(new RunRecoveryRequiredError());
        const prepareRequest = sandbox.stub();
        const session: RunExecutionSession = {
          authority: { runId: 'run-1', ownerId: 'worker-1' }, toolRoundBudget: new ToolRoundBudget(10),
          prepareExternalTurn: async <T>(_binding: unknown, messages: T[]) => messages,
          getPreparedInput: () => [], assertBinding, prepareRequest,
        };
        const checkpoint: RunApprovalCheckpoint = {
          id: 'checkpoint-1', runId: 'run-1', approvalRequestId: 'approval-1', provider: 'openai_responses',
          status: 'approved', durableExecution: true, baseSnapshotRunId: 'run-1', baseMessageCount: 0,
          continuationDelta: [{ kind: 'protected_provider_continuation' }], toolCalls: [], createdAt: new Date(), updatedAt: new Date(),
        };
        const params = { messages: [], model: 'azure/team-sol', userId: 'owner', runId: 'run-1', approvalResumeCheckpoint: checkpoint,
          toolExecutionContext: { userId: 'owner', executionSession: session } };
        if (streaming) {
          const stream = new ResponsesApiStreamService(config, logger, executor, approvals, {} as ToolInvocationService);
          await assert.rejects(async () => {
            for await (const _ of stream.getResponseStream(request, params, {
              contextAdapter: new OpenAIResponsesContextAdapter(client, 'production-sol', 64000, 4096),
            })) { /* consume */ }
          }, RunRecoveryRequiredError);
        } else {
          const service = new OpenAIResponsesApiService(logger, client, executor, processor, config, {
            defaultSystemMessage: 'Task', memoryMessagePrefix: 'Memory', conversationRecapInstructions: 'Recap',
          }, approvals);
          await assert.rejects(service.getResponse(params, undefined, [{
            id: 'azure/team-sol', providerModel: 'production-sol', displayName: 'Team Sol', provider: 'Azure', type: 'llm', maxContextLength: 64000,
          }]), RunRecoveryRequiredError);
        }
        sinon.assert.calledOnce(assertBinding);
        assert.equal(assertBinding.firstCall.args[0].codecVersion, 2);
        assert.match(assertBinding.firstCall.args[0].transportIdentity, /^[a-f0-9]{64}$/);
        sinon.assert.notCalled(prepareRequest);
        sinon.assert.notCalled(approvals.resolveProviderContinuation);
        sinon.assert.notCalled(approvals.markCheckpointExecuting);
        sinon.assert.notCalled(executor.execute);
        sinon.assert.notCalled(request);
      } finally {
        sandbox.restore();
      }
    });
  }
});
