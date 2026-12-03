import { expect } from 'chai';
import sinon from 'sinon';
import OpenAI from 'openai';
import type { ResponseInput, ResponseInputItem } from 'openai/resources/responses/responses.js';
import type { RunApprovalCheckpoint } from '../../../../../../../domain/models/runs/RunApproval.js';
import { ConfigService } from '@gaia-framework/config';
import { WinstonLoggerService } from '../../../../../../services/logging/WinstonLoggerService.js';
import { DefaultRunApprovalService } from '../../../../../../services/runs/approval/DefaultRunApprovalService.js';
import { DefaultToolInvocationService } from '../../../../../../services/tools/DefaultToolInvocationService.js';
import { DefaultToolExecutor } from '../../../../../tools/executors/DefaultToolExecutor.js';
import { ToolProcessor } from '../../../../../tools/processing/ToolProcessor.js';
import { OpenAIResponsesApiService } from '../OpenAIResponsesApiService.js';
import { ResponsesApiStreamService } from '../../../../../../services/chat/ResponsesApiStreamService.js';
import { flushLatencyDiagnostics } from '../../../../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { buildOpenAIApprovalContinuationContext } from '../approval/OpenAIApprovalContinuationContext.js';

const templates = {
  defaultSystemMessage: 'system',
  memoryMessagePrefix: 'memory',
  conversationRecapInstructions: 'recap',
};

type Decision = 'approved' | 'rejected';

type Scenario = 'missing' | 'changed' | 'disabled' | 'logger-throw';

function makeCheckpoint(decisions: readonly Decision[]): RunApprovalCheckpoint {
  return {
    id: 'cp',
    runId: 'run',
    approvalRequestId: 'approval',
    status: 'consumed',
    provider: 'openai_responses',
    baseSnapshotRunId: 'run',
    baseMessageCount: 1,
    continuationDelta: [],
    toolCalls: decisions.map((decision, index) => ({
      providerCallId: `call-${index}`,
      toolName: 'action',
      toolArguments: { private: 'args' },
      toolArgumentsHash: 'hash',
      approvalRequired: true,
      approvalStatus: decision,
      executionStatus: decision === 'approved' ? 'succeeded' : 'skipped',
      output: { private: 'result' },
    })),
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}

async function* emptyProviderStream(): AsyncGenerator<OpenAI.Responses.ResponseStreamEvent> {
  // No network or provider events are needed to inspect the actual SDK request boundary.
}

function makeFixture(checkpoint?: RunApprovalCheckpoint) {
  const logger = sinon.createStubInstance(WinstonLoggerService);
  const config = sinon.createStubInstance(ConfigService);

  config.getNumber.returns(3);

  const approval = sinon.createStubInstance(DefaultRunApprovalService);

  approval.hashToolArguments.returns('hash');

  if (checkpoint) {
    approval.markCheckpointExecuting.resolves(checkpoint);
    approval.markCheckpointConsumed.resolves(checkpoint);
  }

  const executor = sinon.createStubInstance(DefaultToolExecutor);
  const processor = sinon.createStubInstance(ToolProcessor);

  processor.toTools.returns([]);

  const invocations = sinon.createStubInstance(DefaultToolInvocationService);

  invocations.updateProviderToolInvocation.resolves({
    type: 'tool_invocation',
    toolInvocationId: 'invocation',
    toolId: 'action',
    functionName: 'action',
    status: 'completed',
  });

  const client = new OpenAI({ apiKey: 'test', baseURL: 'https://example.invalid' });
  const sdkResult = emptyProviderStream();
  const create = sinon.stub(client.responses, 'create').resolves(sdkResult as never);
  const api = new OpenAIResponsesApiService(logger, client, executor, processor, config, templates, approval);
  const stream = new ResponsesApiStreamService(config, logger, executor, approval, invocations);

  return {
    logger,
    create,
    api,
    stream,
    sdkResult
  };
}

async function consumeCheckpoint(fixture: ReturnType<typeof makeFixture>, checkpoint: RunApprovalCheckpoint): Promise<void> {
  for await (const _event of fixture.stream.getResponseStream(
    (params, options, diagnostics) => fixture.api.getResponseStream(params, options, undefined, diagnostics),
    {
      messages: [{ role: 'user', content: 'continue' }],
      model: 'openai/gpt-6-astra',
      userId: 'user',
      runId: 'run',
      approvalResumeCheckpoint: checkpoint,
    },
  )) { /* consume */ }

  flushLatencyDiagnostics();
}

function assertCheckpointRequest(fixture: ReturnType<typeof makeFixture>, checkpoint: RunApprovalCheckpoint): void {
  const request = fixture.create.firstCall.args[0];
  const input = request.input as ResponseInput;

  expect(request.stream).to.equal(true);
  expect(input[0]).to.deep.equal({ role: 'user', content: 'continue' });
  expect(input.at(-1)).to.deep.equal(buildOpenAIApprovalContinuationContext(checkpoint)[0]);
  expect(Object.keys(request)).not.to.include('diagnosticContext');

  const observed = fixture.logger.info.getCalls().find(call => call.args[1]?.stage === 'model.approval_context');

  expect(observed?.args[1]).to.include({ approvalContextExpectedCount: 1, approvalContextMatches: true });
  expect(JSON.stringify(observed?.args[1])).not.to.include('private');
}

function policyInput(scenario: Scenario, note: ResponseInputItem): ResponseInput {
  if (scenario === 'missing')
    return [];
  if (scenario === 'changed')
    return [{ role: 'developer', content: 'changed' }];
  return [note];
}

describe('streaming SDK approval-context boundary', () => {
  let previous: string | undefined;

  beforeEach(() => {
    previous = process.env.GAIA_LATENCY_DIAGNOSTICS;
    process.env.GAIA_LATENCY_DIAGNOSTICS = 'true';
  });
  afterEach(() => {
    flushLatencyDiagnostics();

    if (previous === undefined)
      delete process.env.GAIA_LATENCY_DIAGNOSTICS;
    else process.env.GAIA_LATENCY_DIAGNOSTICS = previous;
  });

  for (const decisions of [['approved'], ['rejected'], ['approved', 'rejected']] as const) {
    it(`observes actual streaming create input for ${decisions.join('/')} without changing it`, async () => {
      const checkpoint = makeCheckpoint(decisions);
      const fixture = makeFixture(checkpoint);

      await consumeCheckpoint(fixture, checkpoint);
      assertCheckpointRequest(fixture, checkpoint);
    });
  }

  for (const scenario of ['missing', 'changed', 'disabled', 'logger-throw'] as const) {
    it(`checks final request policy output and preserves SDK params for ${scenario}`, async () => {
      const note: ResponseInputItem = { role: 'developer', content: 'private expected note' };
      const fixture = makeFixture();

      if (scenario === 'logger-throw')
        fixture.logger.info.throws(new Error('diagnostic failure'));
      if (scenario === 'disabled')
        process.env.GAIA_LATENCY_DIAGNOSTICS = 'false';

      const input = policyInput(scenario, note);
      const result = await fixture.api.getResponseStream(
        { messages: [note], model: 'openai/gpt-6-astra' },
        {
          requestPolicy: request => ({
            ...request,
            input
          })
        }, undefined,
        { expected: [note], context: { continuationIndex: 0 } },
      );

      flushLatencyDiagnostics();

      expect(result).to.equal(fixture.sdkResult);
      expect(fixture.create.firstCall.args[0].input).to.equal(input);
      expect(fixture.create.firstCall.args[0]).not.to.have.property('expected');

      if (scenario === 'disabled')
        sinon.assert.notCalled(fixture.logger.info);
      if (scenario === 'missing' || scenario === 'changed') {
        const observed = fixture.logger.info.getCalls()
          .find(call => call.args[1]?.stage === 'model.approval_context');

        expect(observed?.args[1]).to.include({ approvalContextMatches: false, approvalContextPresent: false });
      }
    });
  }
});
