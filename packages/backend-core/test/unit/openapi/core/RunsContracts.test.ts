import 'reflect-metadata';
import { expect } from 'chai';
import sinon from 'sinon';
import nodeMocksHttp from 'node-mocks-http';
import { ConfigService } from '@gaia-framework/config';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import type { FormatsPlugin } from 'ajv-formats';
import { RunInspectionService } from '../../../../src/core/application/services/runs/RunInspectionService.js';
import { RunsController } from '../../../../src/core/infrastructure/api/v1/controllers/runs/RunsController.js';
import { RunAppServiceImpl } from '../../../../src/core/application/services/runs/RunAppServiceImpl.js';
import type { RunAppService } from '../../../../src/core/application/services/runs/RunAppService.js';
import { InMemoryRunEventBus } from '../../../../src/core/infrastructure/events/run-events/InMemoryRunEventBus.js';
import { InMemoryRunSseConnectionTracker } from '../../../../src/core/infrastructure/services/runs/live-events/InMemoryRunSseConnectionTracker.js';
import { InMemoryRunEventTimingTracker } from '../../../../src/core/infrastructure/services/runs/live-events/InMemoryRunEventTimingTracker.js';
import { WinstonLoggerService } from '../../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import { CreateRunRequestSchema } from '../../../../src/core/infrastructure/api/v1/requests/runs/CreateRunRequestSchema.js';
import { RunRecoverySchema, RunSchema, runsContract } from '../../../../src/core/infrastructure/api/v1/routers/runs/openapi/RunsRouter.openapi.js';
import {
  RunExecutionStatusSchema,
  RunRecoveryRequiredEventSchema,
  RunBudgetRequiredEventSchema,
  RunResumeFailureSchema,
  RunResumeReceiptSchema,
  RunToolResultSchema,
} from '../../../../src/core/infrastructure/api/v1/routers/runs/openapi/DurableRunSchemas.openapi.js';
import {
  durableRunRequestExample,
  runExecutionStatusExample,
  runRecoveryRequiredEventExample,
  runBudgetRequiredEventExample,
  runResumeConflictExamples,
} from '../../../../src/core/infrastructure/api/v1/routers/runs/openapi/DurableRunExamples.openapi.js';
import { composeHttpDocument } from '../../../../src/infrastructure/api/openapi/composeDocument.js';
import { readSecurity, writeSecurity } from '../../../../src/shared/http/openapi/contractHelpers.js';
import { AppError } from '../../../../src/shared/types/errorTypes.js';
import type { AuthenticatedRequest } from '../../../../src/shared/types/authTypes.js';
import type { Run } from '../../../../src/core/domain/models/runs/Run.js';
import type { MessageWebSources } from '../../../../src/core/domain/models/messages/MessageWebSources.js';
import { MessageSchema } from '../../../../src/core/infrastructure/api/v1/openapi/coreSchemas.js';
import { subagentExample, subagentIds } from '../../../../src/core/infrastructure/api/v1/routers/subagents/openapi/SubagentSchemas.openapi.js';

const time = '2026-10-23T12:00:00.000Z';
const baseRun: Run = {
  id: 'run-1', conversationId: 'conversation-1', triggerMessageId: 'message-1', userId: 'user-1',
  status: 'running', engineType: 'native', createdAt: new Date(time), updatedAt: new Date(time),
};

describe('Runs HTTP contracts', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function setup() {
    const service = sandbox.createStubInstance(RunAppServiceImpl);
    const inspection = sandbox.createStubInstance(RunInspectionService);

    service.resolveRunEventForDelivery.callsFake(async event => event);
    const tracker = sandbox.createStubInstance(InMemoryRunSseConnectionTracker);

    tracker.register.returns(() => { });

    return {
      service, inspection,
      controller: new RunsController(
        sandbox.createStubInstance(ConfigService), service,
        sandbox.createStubInstance(InMemoryRunEventBus), sandbox.createStubInstance(WinstonLoggerService),
        tracker, sandbox.createStubInstance(InMemoryRunEventTimingTracker), undefined, inspection,
      ),
    };
  }

  function request(userId: string | undefined = 'user-1') {
    return nodeMocksHttp.createRequest<AuthenticatedRequest>({ userId, params: { runId: 'run-1', checkpointId: 'checkpoint-1', providerCallId: 'call-1' } });
  }

  function validator(pointer: string) {
    const document = composeHttpDocument([{ contract: runsContract, mountPath: '/runs' }], { title: 'Durable Runs', version: 'test' });
    const ajv = new Ajv2020({ strict: false });

    (addFormats as unknown as FormatsPlugin)(ajv);
    ajv.addSchema(JSON.parse(JSON.stringify(document)), 'runs');
    const validate = ajv.getSchema(`runs#${pointer}`);

    if (!validate) throw new Error(`Missing Run contract schema: ${pointer}`);

    return validate;
  }

  it('validates the inspection path, enforces authentication and conceals other owners', async () => {
    const { controller, inspection } = setup();
    const validate = validator('/components/schemas/CoreRunInspection');
    const runId = '6f246d2a-7c17-4e7d-8492-8e9278c61f91';
    const invoke = async (userId?: string, id = runId) => {
      const response = nodeMocksHttp.createResponse();
      const req = nodeMocksHttp.createRequest<AuthenticatedRequest>({ userId, params: { runId: id } });

      await controller.getRunInspection(req, response);

      return response;
    };

    expect((await invoke()).statusCode).to.equal(401);
    expect((await invoke('owner', 'invalid')).statusCode).to.equal(400);
    sinon.assert.notCalled(inspection.inspect);
    inspection.inspect.resolves(null);
    const missing = await invoke('other');
    expect(missing.statusCode).to.equal(404);
    expect(missing._getJSONData()).to.deep.equal({ error: 'Run not found' });
    sinon.assert.calledOnceWithExactly(inspection.inspect, 'other', runId);
    inspection.inspect.resolves({
      runId, status: 'running', createdAt: time, context: {}, gaps: ['snapshot_unavailable'],
      usage: { reservations: 1, unpriced: 1, missingTokenReports: 1 },
      timeline: [{ kind: 'reservation', at: time, usage: {} }, { kind: 'approval', at: time, status: 'pending' }],
    });
    const response = await invoke('owner');
    expect(response.statusCode).to.equal(200);
    expect(response.getHeader('Cache-Control')).to.equal('private, no-store');
    expect(validate(response._getJSONData()), JSON.stringify(validate.errors)).to.equal(true);
    expect(validate({ ...response._getJSONData(), model: null })).to.equal(false);
    expect(runsContract.paths['/{runId}/inspection']?.get?.security).to.deep.equal(readSecurity);
  });

  it('returns a private conversation page only to the authenticated owner with a valid cursor', async () => {
    const { controller, inspection } = setup();
    const validate = validator('/components/schemas/CoreConversationInspection');
    const before = '6f246d2a-7c17-4e7d-8492-8e9278c61f91';
    const invoke = async (userId?: string, query = { before }) => {
      const response = nodeMocksHttp.createResponse();
      const req = nodeMocksHttp.createRequest<AuthenticatedRequest>({ userId, params: { conversationId: 'chat' }, query });
      await controller.inspectConversation(req, response);

      return response;
    };

    sandbox.stub(inspection, 'supportsConversations').get(() => true);
    expect((await invoke()).statusCode).to.equal(401);
    expect((await invoke('owner', { before: 'invalid' })).statusCode).to.equal(400);
    sinon.assert.notCalled(inspection.inspectConversation);

    inspection.inspectConversation.resolves(null);
    expect((await invoke('other')).statusCode).to.equal(404);
    sinon.assert.calledOnceWithExactly(inspection.inspectConversation, 'other', 'chat', before);

    const empty = { reservations: 0, missingTokenReports: 0, unpriced: 0 };
    inspection.inspectConversation.resolves({
      conversationId: 'chat', turns: [], models: [], usage: empty, childUsage: empty,
      toolCalls: 0, childRuns: 0, modelSwitches: 0, partial: false,
    });
    const response = await invoke('owner');
    expect(response.statusCode).to.equal(200);
    expect(response.getHeader('Cache-Control')).to.equal('private, no-store');
    expect(validate(response._getJSONData()), JSON.stringify(validate.errors)).to.equal(true);
    expect(runsContract.paths['/conversations/{conversationId}/inspection']?.get?.security).to.deep.equal(readSecurity);
  });

  it('documents and validates explicit active filtering while preserving the serialized listing envelope', async () => {
    const { service, controller } = setup();
    service.listRuns.resolves([baseRun]);
    const validateQuery = validator('/paths/~1runs/get/parameters/2/schema');
    const validateResponse = validator('/paths/~1runs/get/responses/200/content/application~1json/schema');
    for (const activeOnly of ['true', 'false', 'yes', '1', '', ['true', 'false'], { value: 'true' }]) {
      const response = nodeMocksHttp.createResponse();
      await controller.listRuns(nodeMocksHttp.createRequest({
        userId: 'user-1', query: { conversationId: 'conversation-1', limit: '10', activeOnly },
      }) as never, response);
      const accepted = activeOnly === 'true' || activeOnly === 'false';
      expect(validateQuery(activeOnly), JSON.stringify(activeOnly)).to.equal(accepted);
      expect(response.statusCode).to.equal(accepted ? 200 : 400);
      if (accepted) expect(validateResponse(response._getJSONData()), JSON.stringify(validateResponse.errors)).to.equal(true);
    }
    const response = nodeMocksHttp.createResponse();
    await controller.listRuns(nodeMocksHttp.createRequest({
      userId: 'user-1', query: { conversationId: 'conversation-1' },
    }) as never, response);
    expect(response.statusCode).to.equal(200);
    expect(service.listRuns.firstCall.args).to.deep.equal(['conversation-1', 'user-1', 10, undefined, true]);
    expect(service.listRuns.lastCall.args).to.deep.equal(['conversation-1', 'user-1', 50, undefined, false]);
  });

  it('validates both filters together and passes their distinct values to the listing service', async () => {
    const { service, controller } = setup();
    service.listRuns.resolves([]);
    const validateSubagents = validator('/paths/~1runs/get/parameters/3/schema');

    for (const hasSubagents of ['true', 'false', 'yes', ['true'], { value: 'false' }]) {
      const response = nodeMocksHttp.createResponse();
      await controller.listRuns(nodeMocksHttp.createRequest({
        userId: 'user-1', query: { conversationId: 'conversation-1', activeOnly: 'true', hasSubagents },
      }) as never, response);
      const accepted = hasSubagents === 'true' || hasSubagents === 'false';

      expect(validateSubagents(hasSubagents)).to.equal(accepted);
      expect(response.statusCode).to.equal(accepted ? 200 : 400);
      if (accepted) expect(service.listRuns.lastCall.args)
        .to.deep.equal(['conversation-1', 'user-1', 50, hasSubagents === 'true', true]);
    }

    expect(service.listRuns.callCount).to.equal(2);
  });

  const webSources: MessageWebSources = {
    version: 1,
    entries: [{
      sourceRef: 'capture-1', toolInvocationId: 'invocation-1',
      url: 'https://example.org/documentation', title: 'Documentation',
      faviconUrl: 'https://example.org/favicon.ico',
      observedKind: 'extracted_page', observedAt: time, citedInAnswer: true,
    }],
  };

  it('preserves saved web sources in serialized result and recovery contracts', async () => {
    const { service, controller } = setup();
    const message = {
      id: 'message-2', role: 'assistant' as const,
      content: [{ type: 'text' as const, text: '[Documentation](https://example.org/documentation)' }],
      webSources,
    };

    service.getRunResult.resolves({
      runId: 'run-1', status: 'completed', message,
      errorMessage: undefined, errorCode: undefined, errorRetryable: undefined,
    });

    const result = nodeMocksHttp.createResponse();

    await controller.getRunResult(request() as never, result);

    const saved = result._getJSONData();

    expect(MessageSchema.parse(saved.message)).to.deep.equal(message);

    const validateResult = validator('/paths/~1runs~1{runId}~1result/get/responses/200/content/application~1json/schema');

    expect(validateResult(saved), JSON.stringify(validateResult.errors)).to.equal(true);

    const recovery = {
      runId: 'run-1', conversationId: 'conversation-1', status: 'completed' as const, latestSequence: 1,
      partialMessage: { messageId: message.id, contentItems: message.content, webSources },
    };

    service.getRunRecovery.resolves(recovery);

    const recovered = nodeMocksHttp.createResponse();

    await controller.getRunRecovery(request() as never, recovered);

    expect(RunRecoverySchema.parse(recovered._getJSONData())).to.deep.equal(recovery);

    const validateRecovery = validator('/components/schemas/CoreRunRecovery');

    expect(validateRecovery(recovered._getJSONData()), JSON.stringify(validateRecovery.errors)).to.equal(true);
  });

  it('describes both evidence kinds without accepting malformed saved provenance', () => {
    const validate = validator('/components/schemas/CoreMessageWebSources');

    for (const observedKind of ['search_result', 'extracted_page']) {
      const { title: _title, ...entry } = webSources.entries[0];

      expect(validate({ version: 1, entries: [{ ...entry, observedKind }] })).to.equal(true);
    }

    const { faviconUrl: _faviconUrl, ...legacyEntry } = webSources.entries[0];

    expect(validate({ version: 1, entries: [legacyEntry] })).to.equal(true);

    for (const invalid of [
      { ...webSources, version: 2 },
      { ...webSources, entries: [{ ...webSources.entries[0], observedKind: 'model_claim' }] },
      { ...webSources, entries: [{ ...webSources.entries[0], observedAt: 'yesterday' }] },
      { ...webSources, entries: [{ ...webSources.entries[0], citedInAnswer: 'true' }] },
      { ...webSources, entries: [{ ...webSources.entries[0], faviconUrl: 'http://example.org/favicon.ico' }] },
      { ...webSources, entries: [{ ...webSources.entries[0], faviconUrl: 'javascript:alert(1)' }] },
    ]) expect(validate(invalid)).to.equal(false);

    expect(MessageSchema.parse({ role: 'assistant', content: [] })).not.to.have.property('webSources');
  });

  it('delivers the optional saved canonical message in terminal SSE data', async () => {
    const { service, controller } = setup();
    const message = { id: 'message-2', role: 'assistant', content: [], webSources };
    const payload = { runId: 'run-1', resultMessageId: message.id, message };

    service.getRun.resolves({ ...baseRun, status: 'completed' });
    service.getRunEvents.resolves([{
      id: 'event-1', runId: 'run-1', sequence: 1, type: 'run.completed', payload, createdAt: new Date(time),
    }]);

    const response = nodeMocksHttp.createResponse();

    await controller.getRunEvents(request() as never, response);

    expect(response._getData()).to.equal(
      `retry: 3000\n\nid: 1\nevent: run.completed\ndata: ${JSON.stringify(payload)}\n\n`,
    );
    expect(response._isEndCalled()).to.equal(true);

    const document = composeHttpDocument([{ contract: runsContract, mountPath: '/runs' }], { title: 'Runs', version: 'test' });
    const media = document.paths?.['/runs/{runId}/events']?.get?.responses?.['200'];

    expect(media).to.have.nested.property('content.text/event-stream.x-sse-event-schemas.run\\.completed.$ref',
      '#/components/schemas/CoreRunCompletedEvent');

    const validate = validator('/components/schemas/CoreRunCompletedEvent');
    const data = response._getData().split('\n').find((line: string) => line.startsWith('data: '));

    expect(validate(JSON.parse(data.slice(6))), JSON.stringify(validate.errors)).to.equal(true);
    expect(validate({ runId: 'run-1', resultMessageId: 'message-2' })).to.equal(true);
    expect(validate({ ...payload, message: { ...message, webSources: null } })).to.equal(false);
    expect(validate({ ...payload, message: { ...message, webSources: { version: 2, entries: [] } } })).to.equal(false);
  });

  it('keeps the optional subagent list filter optional in the generated contract', () => {
    const document = composeHttpDocument([{ contract: runsContract, mountPath: '/runs' }], { title: 'Runs', version: 'test' });
    const operation = document.paths?.['/runs']?.get;
    const parameters = operation?.parameters as Array<{ name: string; required?: boolean }>;

    expect(parameters.find(parameter => parameter.name === 'hasSubagents')?.required).to.equal(false);
  });

  it('reuses intake validation and emits workspace uniqueness and nullable execution limits', async () => {
    const validate = validator('/paths/~1runs/post/requestBody/content/application~1json/schema');
    const variants = [
      durableRunRequestExample,
      { ...durableRunRequestExample, execution: { durable: true } },
      { ...durableRunRequestExample, execution: { durable: true, maxDurationMs: null } },
      {
        ...durableRunRequestExample,
        execution: { durable: true, maxToolCallRounds: 1, maxDurationMs: 10 }
      },
      { ...durableRunRequestExample, execution: { maxToolCallRounds: 0 } },
      { ...durableRunRequestExample, execution: { maxDurationMs: 0.5 } },
      { ...durableRunRequestExample, execution: { maxDurationMs: Number.MAX_SAFE_INTEGER + 1 } },
      { ...durableRunRequestExample, execution: { deadlineAt: time } },
      { ...durableRunRequestExample, execution: { context: { mode: 'auto', triggerRatio: 1 } } },
      { ...durableRunRequestExample, execution: { context: { mode: 'auto', unsupportedContent: 'pause' } } },
      { ...durableRunRequestExample, execution: { context: { mode: 'auto', unsupportedContent: 'guess' } } },
      { ...durableRunRequestExample, execution: { context: { mode: 'auto', extra: true } } },
      { ...durableRunRequestExample, workspaceIds: ['workspace-1', 'workspace-1'] },
      { ...durableRunRequestExample, workspaceIds: [''] },
      { ...durableRunRequestExample, workspaceIds: ['x'.repeat(201)] },
      {
        ...durableRunRequestExample,
        workspaceIds: Array.from({ length: 21 }, (_, index) => `workspace-${index}`)
      },
    ];
    const { service, controller } = setup();

    service.createRun.resolves({
      runId: 'run-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'message-1',
      status: 'queued'
    });

    for (const body of variants) {
      const accepted = CreateRunRequestSchema.safeParse(body).success;

      expect(validate(body), JSON.stringify(body)).to.equal(accepted);
      const response = nodeMocksHttp.createResponse();

      await controller.createRun(nodeMocksHttp.createRequest({ userId: 'user-1', body }) as never, response);

      expect(response.statusCode, JSON.stringify(body)).to.equal(accepted ? 202 : 400);
    }

    expect(service.createRun.firstCall.args[0]).to.include({ userId: 'user-1' });
    expect(service.createRun.firstCall.args[0].execution).to.deep.equal(durableRunRequestExample.execution);
    expect(service.createRun.firstCall.args[0].workspaceIds).to.deep.equal(['workspace-1']);
  });

  for (const detail of ['waiting_for_recovery', 'waiting_for_workspace', 'waiting_for_budget', 'waiting_for_subagents', 'queued_subagent'] as const) {
    it(`serializes ${detail} in Run and recovery responses`, async () => {
      const { service, controller } = setup();

      service.getRun.resolves({ ...baseRun, statusDetail: detail });
      const response = nodeMocksHttp.createResponse();

      await controller.getRun(request() as never, response);

      expect(RunSchema.parse(response._getJSONData()).statusDetail).to.equal(detail);
      const recovery = {
        runId: baseRun.id,
        conversationId: baseRun.conversationId,
        status: baseRun.status,
        statusDetail: detail,
        latestSequence: 13,
        partialMessage: null
      };

      service.getRunRecovery.resolves(recovery);
      const recovered = nodeMocksHttp.createResponse();

      await controller.getRunRecovery(request() as never, recovered);

      expect(RunRecoverySchema.parse(recovered._getJSONData())).to.deep.equal(recovery);
    });
  }

  it('serializes resolved execution settings, null limits, counters and absent legacy settings', async () => {
    const { service, controller } = setup();
    const validate = validator('/components/schemas/CoreRunExecutionStatus');

    for (const status of [runExecutionStatusExample, {
      runId: 'run-1',
      consumedToolRounds: 0,
      compactions: 0,
      contextCountingSkips: 0,
      recoveryRequired: false,
      budgetRequired: false,
      policyRevision: 0,
      uncertainToolCallIds: []
    }]) {
      service.getRunExecutionStatus.resolves(status);
      const response = nodeMocksHttp.createResponse();

      await controller.getRunExecutionStatus(request() as never, response);
      const serialized = response._getJSONData();

      expect(RunExecutionStatusSchema.parse(serialized)).to.deep.equal(status);
      expect(validate(serialized), JSON.stringify(validate.errors)).to.equal(true);
    }

    expect(validate({ ...runExecutionStatusExample, settings: null })).to.equal(false);
    sinon.assert.alwaysCalledWithExactly(service.getRunExecutionStatus, 'run-1', 'user-1');
  });

  for (const scope of ['execution', 'shared'] as const) {
    it(`matches ${scope} policy extension validation and actual serialized receipts`, async () => {
      const { service, controller } = setup();
      const suffix = scope === 'execution' ? 'execution' : 'budget';
      const base = `/paths/~1runs~1{runId}~1${suffix}~1extend/post`;
      const validateRequest = validator(`${base}/requestBody/content/application~1json/schema`);
      const validateReceipt = validator(`${base}/responses/200/content/application~1json/schema`);
      const limits = scope === 'execution' ? { maxToolCallRounds: 200 } : { maxRequests: 200 };
      const valid = { idempotencyKey: 'increase-1', expectedRevision: 0, limits };
      const receipt = scope === 'execution'
        ? {
          revision: 1,
          settings: { version: 1 as const, durable: true, maxToolCallRounds: 200, budget: { deadlineAt: null } }
        }
        : {
          rootRunId: 'run-1',
          revision: 1,
          legacyUsagePolicyUnknown: false,
          limits: { maxRequests: 200, deadlineAt: null },
          modelRequestCount: 2,
          admissionCount: 0,
          reservedInputTokens: 100,
          reservedOutputTokens: 20,
          reservedCostMicroUnits: 0,
          unknownInputRequests: 0,
          unknownCostRequests: 0,
          unresolvedCostRequests: 0,
          estimatedCostMicroUnits: 0,
          estimatedCostRequests: 0
        };

      if (scope === 'execution') service.extendExecutionPolicy.resolves(receipt as never);
      else service.extendSharedBudget.resolves(receipt as never);

      for (const [body, accepted] of [
        [valid, true], [{ ...valid, limits: {} }, false],
        [{ ...valid, idempotencyKey: '   ' }, false],
        [{ ...valid, idempotencyKey: `  ${'x'.repeat(255)}  ` }, true],
        [{ ...valid, limits: { ...limits, owner: 'another-user' } }, false],
        [{ ...valid, expectedRevision: -1 }, false],
        [{ ...valid, limits: scope === 'execution' ? { maxToolCallRounds: 0 } : { maxRequests: -1 } }, false],
        [{ ...valid, limits: { deadlineAt: scope === 'execution' ? time : 1792756800000 } }, true],
        [{ ...valid, limits: { deadlineAt: null } }, true],
      ] as const) {
        expect(validateRequest(body), JSON.stringify(validateRequest.errors)).to.equal(accepted);
        const response = nodeMocksHttp.createResponse();
        const req = request();

        req.body = body;
        await controller.extendBudget(req, response, scope);

        expect(response.statusCode).to.equal(accepted ? 200 : 400);

        if (accepted) {
          expect(validateReceipt(response._getJSONData()), JSON.stringify(validateReceipt.errors)).to.equal(true);
          expect(response._getJSONData()).to.deep.equal(receipt);
        }
      }

      const unauthorized = nodeMocksHttp.createResponse();
      const req = request();

      delete req.userId;
      req.body = valid;
      await controller.extendBudget(req, unauthorized, scope);

      expect(unauthorized.statusCode).to.equal(401);
      const method = scope === 'execution' ? service.extendExecutionPolicy : service.extendSharedBudget;

      method.rejects(new AppError(409, 'Revision conflict.', { code: 'revision_conflict' }));
      const conflict = nodeMocksHttp.createResponse();
      const retry = request();

      retry.body = valid;
      await controller.extendBudget(retry, conflict, scope);
      const validateError = validator(`${base}/responses/409/content/application~1json/schema`);

      expect(conflict.statusCode).to.equal(409);
      expect(validateError(conflict._getJSONData()), JSON.stringify(validateError.errors)).to.equal(true);
    });
  }

  it('preserves original tool-result JSON values, null and omission through the real handler', async () => {
    const { service, controller } = setup();
    const validate = validator('/components/schemas/CoreRunToolResult');
    const results = [
      {
        providerCallId: 'call-1',
        executionStatus: 'succeeded' as const,
        output: { nested: [1, true, null, { text: 'output' }] }
      },
      { providerCallId: 'call-1', executionStatus: 'succeeded' as const, output: 'x'.repeat(40000) },
      {
        providerCallId: 'call-1',
        executionStatus: 'failed' as const,
        output: null,
        error: { code: 'tool_error' }
      },
      { providerCallId: 'call-1', executionStatus: 'skipped' as const, error: null },
      { providerCallId: 'call-1', executionStatus: 'skipped' as const },
    ];

    for (const result of results) {
      service.getRunToolResult.resolves(result);
      const response = nodeMocksHttp.createResponse();

      await controller.getRunToolResult(request() as never, response);

      expect(RunToolResultSchema.parse(response._getJSONData())).to.deep.equal(result);
      expect(validate(response._getJSONData()), JSON.stringify(validate.errors)).to.equal(true);
    }

    expect(validate({ providerCallId: 'call-1', executionStatus: 'executing' })).to.equal(false);
    sinon.assert.alwaysCalledWithExactly(service.getRunToolResult, 'run-1', 'user-1', 'checkpoint-1', 'call-1');
  });

  it('authenticates all new operations and uses the published read/write security', async () => {
    const { service, controller } = setup();

    for (const method of ['getRunToolResult', 'getRunExecutionStatus', 'resumeInterruptedRun'] as const) {
      const response = nodeMocksHttp.createResponse();
      const unauthenticated = request();

      delete unauthenticated.userId;
      await controller[method](unauthenticated as never, response);

      expect(response.statusCode).to.equal(401);
      expect(response._getJSONData()).to.deep.equal({ error: 'Unauthorized' });
    }

    sinon.assert.notCalled(service.getRunToolResult);
    sinon.assert.notCalled(service.getRunExecutionStatus);
    sinon.assert.notCalled(service.resumeInterruptedRun);
    expect(runsContract.paths['/{runId}/execution']?.get?.security).to.deep.equal(readSecurity);
    expect(runsContract.paths['/{runId}/tool-results/{checkpointId}/{providerCallId}']?.get?.security).to.deep.equal(readSecurity);
    expect(runsContract.paths['/{runId}/resume']?.post?.security).to.deep.equal(writeSecurity);
    expect(runsContract.paths['/{runId}/execution/extend']?.post?.security).to.deep.equal(writeSecurity);
    expect(runsContract.paths['/{runId}/budget/extend']?.post?.security).to.deep.equal(writeSecurity);
  });

  it('keeps missing and inaccessible read results indistinguishable', async () => {
    const { service, controller } = setup();

    service.getRunToolResult.resolves(null);
    service.getRunExecutionStatus.resolves(null);

    for (const [method, error] of [['getRunToolResult', 'Tool result not found'], ['getRunExecutionStatus', 'Run not found']] as const) {
      const response = nodeMocksHttp.createResponse();

      await controller[method](request() as never, response);

      expect(response.statusCode).to.equal(404);
      expect(response._getJSONData()).to.deep.equal({ error });
    }
  });

  it('documents service capability failures as 501 errors', async () => {
    const { service, controller } = setup();
    const optionalService: RunAppService = service;

    optionalService.getRunToolResult = undefined;
    optionalService.getRunExecutionStatus = undefined;
    optionalService.resumeInterruptedRun = undefined;

    for (const [method, path, verb, error] of [
      ['getRunToolResult', '/{runId}/tool-results/{checkpointId}/{providerCallId}', 'get', 'Tool result retrieval is unavailable'],
      ['getRunExecutionStatus', '/{runId}/execution', 'get', 'Execution status is unavailable'],
      ['resumeInterruptedRun', '/{runId}/resume', 'post', 'Run recovery is unavailable'],
    ] as const) {
      const response = nodeMocksHttp.createResponse();

      await controller[method](request() as never, response);

      expect(response.statusCode).to.equal(501);
      expect(response._getJSONData()).to.deep.equal({ error });
      expect(runsContract.paths[path]?.[verb]?.responses).to.have.property('501');
    }
  });

  it('queues resume without forwarding body overrides or replacing consumed budgets', async () => {
    const { service, controller } = setup();

    service.resumeInterruptedRun.resolves();
    const req = request();

    req.body = { execution: { maxToolCallRounds: null, maxDurationMs: null }, workspaceIds: ['replacement'] };
    const response = nodeMocksHttp.createResponse();

    await controller.resumeInterruptedRun(req as never, response);

    expect(response.statusCode).to.equal(202);
    expect(RunResumeReceiptSchema.parse(response._getJSONData())).to.deep.equal({ runId: 'run-1', status: 'queued' });
    sinon.assert.calledOnceWithExactly(service.resumeInterruptedRun, 'run-1', 'user-1');
    expect(runsContract.paths['/{runId}/resume']?.post).not.to.have.property('requestBody');
  });

  it('preserves typed recovery conflicts and missing-Run errors without adding retryable', async () => {
    const { service, controller } = setup();
    const validate = validator('/components/schemas/CoreRunResumeFailure');
    const failures = [
      { status: 404, value: { code: 'run_not_found', message: 'Run not found.' } },
      ...Object.values(runResumeConflictExamples).map(example => ({ status: 409, value: example.value })),
    ];

    for (const { status, value } of failures) {
      service.resumeInterruptedRun.rejects(new AppError(status, value.message, { code: value.code }));
      const response = nodeMocksHttp.createResponse();

      await controller.resumeInterruptedRun(request() as never, response);

      expect(response.statusCode).to.equal(status);
      expect(RunResumeFailureSchema.parse(response._getJSONData())).to.deep.equal(value);
      expect(validate(response._getJSONData()), JSON.stringify(validate.errors)).to.equal(true);
    }

    service.resumeInterruptedRun.rejects(new AppError(409, 'private diagnostic', { expose: false }));
    const response = nodeMocksHttp.createResponse();

    await controller.resumeInterruptedRun(request() as never, response);

    expect(response._getJSONData()).to.deep.equal({ message: 'Run recovery failed.' });
  });

  for (const [type, detail, payload, schema] of [
    ['run.recovery_required', 'waiting_for_recovery', runRecoveryRequiredEventExample, RunRecoveryRequiredEventSchema],
    ['run.waiting_for_budget', 'waiting_for_budget', runBudgetRequiredEventExample, RunBudgetRequiredEventSchema],
  ] as const)
    it(`sends payload-only ${type} SSE frames and keeps the nonterminal connection open`, async () => {
      const { service, controller } = setup();

      service.getRun.resolves({ ...baseRun, statusDetail: detail });
      service.getRunEvents.resolves([{
        id: 'event-13',
        runId: 'run-1',
        sequence: 13,
        type,
        payload,
        createdAt: new Date(time),
      }]);
      const req = request();

      req.query.after = '12';
      const response = nodeMocksHttp.createResponse();

      try {
        await controller.getRunEvents(req as never, response);

        expect(response._getData()).to.equal(
          `retry: 3000\n\nid: 13\nevent: ${type}\ndata: ${JSON.stringify(payload)}\n\n`,
        );
        expect(schema.parse(payload)).to.deep.equal(payload);
        expect(response._isEndCalled()).to.equal(false);
      } finally {
        req.emit('close');
      }
    });

  it('serializes delegation lifecycle and report payloads as documented nonterminal SSE events', async () => {
    const { service, controller } = setup();

    service.getRun.resolves(baseRun);
    const worker = {
      ...subagentExample,
      createdAt: new Date(time),
      updatedAt: new Date(time),
      lastActivityAt: new Date(time)
    };
    const report = {
      id: 'report-1',
      subagentId: subagentIds.worker,
      childRunId: subagentIds.child,
      parentRunId: subagentIds.parent,
      sequence: 1,
      message: 'The review is complete.',
      createdAt: new Date(time)
    };
    const events = [
      { type: 'subagent.created', payload: { subagent: worker }, schema: 'CoreSubagentStateEvent' },
      { type: 'subagent.updated', payload: { subagent: worker }, schema: 'CoreSubagentStateEvent' },
      {
        type: 'subagent.progress',
        payload: { subagentId: subagentIds.worker, report },
        schema: 'CoreSubagentProgressEvent'
      },
    ];

    service.getRunEvents.resolves(events.map((event, index) => ({
      id: `event-${index}`,
      runId: baseRun.id,
      sequence: index + 1,
      type: event.type,
      payload: event.payload,
      createdAt: new Date(time)
    })));
    const req = request();



    const response = nodeMocksHttp.createResponse();

    try {
      await controller.getRunEvents(req, response);
      const frames = String(response._getData()).split('\n\n').filter(frame => frame.includes('data: '));

      expect(frames).to.have.length(3);

      for (const [index, frame] of frames.entries()) {
        const event = events[index];

        expect(frame).to.include(`id: ${index + 1}\nevent: ${event.type}\ndata: `);
        const payload = JSON.parse(frame.split('\ndata: ')[1]);

        expect(payload).to.deep.equal(JSON.parse(JSON.stringify(event.payload)));
        const validate = validator(`/components/schemas/${event.schema}`);

        expect(validate(payload), JSON.stringify(validate.errors)).to.equal(true);
      }

      expect(response._isEndCalled()).to.equal(false);
    } finally {
      req.emit('close');
    }
  });
});
