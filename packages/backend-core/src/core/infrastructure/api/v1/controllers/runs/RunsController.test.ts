import { expect } from 'chai';
import sinon from 'sinon';
import nodeMocksHttp, { MockRequest, MockResponse } from 'node-mocks-http';
import { RunsController } from './RunsController.js';
import { RunAppService } from '../../../../../application/services/runs/RunAppService.js';
import { RunEventBus } from '../../../../../domain/services/runs/RunEventBus.js';
import { LoggerService } from '../../../../../domain/ports/services/LoggerService.js';
import { RunSseConnectionTracker } from '../../../../../domain/services/runs/RunSseConnectionTracker.js';
import { RunEventTimingTracker } from '../../../../../domain/services/runs/RunEventTimingTracker.js';
import { WinstonLoggerService } from '../../../../services/logging/WinstonLoggerService.js';
import { AuthenticatedRequest } from '../../../../../../shared/types/authTypes.js';
import { ConfigService } from '@gaia-framework/config';
import { LLMContextWindowExceededError } from '../../../../../domain/errors/LLMContextWindowExceededError.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';

describe('RunsController', () => {
  let sandbox: sinon.SinonSandbox;
  let runAppService: sinon.SinonStubbedInstance<RunAppService>;
  let runEventBus: sinon.SinonStubbedInstance<RunEventBus>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let runSseConnectionTracker: sinon.SinonStubbedInstance<RunSseConnectionTracker>;
  let runEventTimingTracker: sinon.SinonStubbedInstance<RunEventTimingTracker>;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let controller: RunsController;
  let req: MockRequest<any> & Partial<AuthenticatedRequest>;
  let res: MockResponse<any>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    runAppService = {
      createRun: sandbox.stub(),
      getRun: sandbox.stub(),
      getRunExecutionStatus: sandbox.stub(),
      getRunToolResult: sandbox.stub(),
      resumeInterruptedRun: sandbox.stub(),
      extendExecutionPolicy: sandbox.stub(),
      extendSharedBudget: sandbox.stub(),
      listRuns: sandbox.stub(),
      getRunRecovery: sandbox.stub(),
      getRunEvents: sandbox.stub(),
      resolveRunEventForDelivery: sandbox.stub().callsFake(async event => event),
      getRunResult: sandbox.stub(),
      cancelRun: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<RunAppService>;
    runEventBus = {
      publish: sandbox.stub(),
      subscribe: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<RunEventBus>;
    loggerService = sandbox.createStubInstance(WinstonLoggerService) as unknown as sinon.SinonStubbedInstance<LoggerService>;
    runSseConnectionTracker = {
      register: sandbox.stub().returns(() => { }),
    } as unknown as sinon.SinonStubbedInstance<RunSseConnectionTracker>;
    runEventTimingTracker = {
      recordAppendCompleted: sandbox.stub(),
      getAppendCompletedAt: sandbox.stub().returns(undefined),
    } as unknown as sinon.SinonStubbedInstance<RunEventTimingTracker>;
    configService = sandbox.createStubInstance(ConfigService);
    configService.getBoolean.returns(false);

    controller = new RunsController(
      configService,
      runAppService,
      runEventBus,
      loggerService,
      runSseConnectionTracker,
      runEventTimingTracker,
    );

    req = nodeMocksHttp.createRequest() as MockRequest<any> & Partial<AuthenticatedRequest>;
    res = nodeMocksHttp.createResponse() as MockResponse<any>;

    sinon.stub(res, 'status').callsFake(function(code) {
      res.statusCode = code;

      return res;
    });
    sinon.stub(res, 'json').callsFake(function(payload) {
      (res as any)._json = payload;

      return res;
    });
  });

  it('requires authentication before extending any budget', async () => {
    req.params = { runId: 'run' };
    req.body = { idempotencyKey: 'change', expectedRevision: 0, limits: { maxRequests: null } };
    await controller.extendBudget(req as AuthenticatedRequest, res, 'shared');

    expect(res.statusCode).to.equal(401);
    sinon.assert.notCalled(runAppService.extendSharedBudget!);
  });

  it('forwards the authenticated owner and exact explicit policy, not a body owner', async () => {
    req.userId = 'owner';
    req.params = { runId: 'run' };
    req.body = { idempotencyKey: 'change', expectedRevision: 2, limits: { maxToolCallRounds: null } };
    const settings = { durable: true, maxToolCallRounds: null, defaultContextBudget: true as const };
    runAppService.extendExecutionPolicy!.resolves({ revision: 3, settings });
    await controller.extendBudget(req as AuthenticatedRequest, res, 'execution');

    sinon.assert.calledOnceWithExactly(runAppService.extendExecutionPolicy!, 'run', 'owner', req.body);
    expect(res.statusCode).to.equal(200);
    expect(JSON.parse(JSON.stringify((res as any)._json))).to.deep.equal({
      revision: 3, settings: { durable: true, maxToolCallRounds: null },
    });
    expect(settings.defaultContextBudget).to.equal(true);
  });

  it('reports the effective context and skip count without the internal admission guard', async () => {
    req.userId = 'owner';
    req.params = { runId: 'run' };
    const settings = { durable: true, maxToolCallRounds: null, context: { mode: 'auto' as const } };
    runAppService.getRunExecutionStatus!.resolves({
      runId: 'run', settings: { ...settings, defaultContextBudget: true },
      consumedToolRounds: 0, compactions: 0, contextCountingSkips: 1, recoveryRequired: false,
      budgetRequired: false, policyRevision: 0, uncertainToolCallIds: [],
    });

    await controller.getRunExecutionStatus(req as AuthenticatedRequest, res);
    const response = JSON.parse(JSON.stringify((res as any)._json));
    expect(response.settings).to.deep.equal(settings);
    expect(response.contextCountingSkips).to.equal(1);
  });

  for (const body of [
    { idempotencyKey: 'change', expectedRevision: 0, limits: {} },
    { idempotencyKey: 'change', expectedRevision: 0, limits: { maxRequests: -1 } },
    { idempotencyKey: 'change', expectedRevision: 0, limits: { maxRequests: null }, userId: 'victim' },
    { idempotencyKey: 'change', expectedRevision: 0, limits: { maxRequests: Infinity } },
  ])
    it('rejects malformed or owner-injecting shared budget requests', async () => {
      req.userId = 'owner';
      req.params = { runId: 'run' };
      req.body = body;
      await controller.extendBudget(req as AuthenticatedRequest, res, 'shared');

      expect(res.statusCode).to.equal(400);
      sinon.assert.notCalled(runAppService.extendSharedBudget!);
    });

  afterEach(() => {
    sandbox.restore();
  });

  it('authenticates original result retrieval and hides missing or unowned records', async () => {
    req.params = { runId: 'run', checkpointId: 'checkpoint', providerCallId: 'call' };
    delete req.userId;
    await controller.getRunToolResult(req as AuthenticatedRequest, res);

    expect(res.statusCode).to.equal(401);
    sinon.assert.notCalled(runAppService.getRunToolResult!);
    req.userId = 'owner';
    runAppService.getRunToolResult!.resolves(null);
    await controller.getRunToolResult(req as AuthenticatedRequest, res);

    expect(res.statusCode).to.equal(404);
    sinon.assert.calledOnceWithExactly(runAppService.getRunToolResult!, 'run', 'owner', 'checkpoint', 'call');
  });

  it('rejects unauthenticated execution status and resume requests', async () => {
    req.params = { runId: 'run-1' };
    await controller.getRunExecutionStatus(req as AuthenticatedRequest, res);

    expect(res.statusCode).to.equal(401);
    await controller.resumeInterruptedRun(req as AuthenticatedRequest, res);

    expect(res.statusCode).to.equal(401);
    sinon.assert.notCalled(runAppService.getRunExecutionStatus!);
    sinon.assert.notCalled(runAppService.resumeInterruptedRun!);
  });

  it('preserves explicit null execution limits on admission', async () => {
    req.userId = 'user-1';
    req.body = {
      conversationId: 'conversation-1',
      content: [{ type: 'text', text: 'Work' }],
      execution: { maxToolCallRounds: null, context: { mode: 'auto' } },
      workspaceIds: ['workspace-1'],
      computerId: 'd539ad18-1d13-4efe-b480-abd0a7cd217e',
    };
    runAppService.createRun.resolves({
      runId: 'run-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'message-1',
      status: 'queued'
    });

    await controller.createRun(req as AuthenticatedRequest, res);

    expect(res.statusCode).to.equal(202);
    expect(runAppService.createRun.firstCall.args[0].execution?.maxToolCallRounds).to.be.null;
    expect(runAppService.createRun.firstCall.args[0].workspaceIds).to.deep.equal(['workspace-1']);
    expect(runAppService.createRun.firstCall.args[0].computerId).to.equal('d539ad18-1d13-4efe-b480-abd0a7cd217e');
  });

  it('forwards a complete painted selection and rejects partial or extra fields', async () => {
    req.userId = 'owner';
    const source = '1dba9446-42bb-41d4-be88-bb4df9d0a51a';
    const selection = { maskMediaId: '2f9fd7c9-dc47-459c-8105-9dac720fd207', maskSourceMediaId: source, model: 'bfl/flux-3.1-image' };
    const body = { conversationId: 'chat', content: [{ type: 'image', mediaId: source }] };
    runAppService.createRun.resolves({ runId: 'run', conversationId: 'chat', triggerMessageId: 'trigger', status: 'queued' });
    req.body = { ...body, imageEditSelection: selection };
    await controller.createRun(req as AuthenticatedRequest, res);
    expect(res.statusCode).to.equal(202);
    sinon.assert.calledOnceWithExactly(runAppService.createRun, { ...req.body, userId: 'owner' });
    for (const invalid of [{ ...selection, model: '' }, { ...selection, maskMediaId: undefined }, { ...selection, userId: 'other' }]) {
      req.body = { ...body, imageEditSelection: invalid };
      await controller.createRun(req as AuthenticatedRequest, res);
      expect(res.statusCode).to.equal(400);
    }
    sinon.assert.calledOnce(runAppService.createRun);
  });

  it('returns the safe recovery conflict without accepting budget overrides', async () => {
    req.userId = 'user-1';
    req.params = { runId: 'run-1' };
    runAppService.resumeInterruptedRun!.rejects(new AppError(409, 'Resolve uncertain actions first.', { code: 'run_recovery_unresolved' }));

    await controller.resumeInterruptedRun(req as AuthenticatedRequest, res);

    expect(res.statusCode).to.equal(409);
    sinon.assert.calledOnceWithExactly(runAppService.resumeInterruptedRun!, 'run-1', 'user-1');
  });

  it('bounds Run listings and forwards the requested limit', async () => {
    req.userId = 'user-1';
    req.query = { conversationId: 'conversation-1', limit: '75' };
    runAppService.listRuns.resolves([]);

    await controller.listRuns(req as AuthenticatedRequest, res as any);

    sinon.assert.calledOnceWithExactly(runAppService.listRuns, 'conversation-1', 'user-1', 75, undefined, false);
    expect((res as any)._json).to.deep.equal({ runs: [] });
  });

  it('filters delegation history and rejects malformed filter values', async () => {
    req.userId = 'user-1';
    req.query = { conversationId: 'conversation-1', hasSubagents: 'true' };
    runAppService.listRuns.resolves([]);

    await controller.listRuns(req as AuthenticatedRequest, res as any);
    sinon.assert.calledOnceWithExactly(runAppService.listRuns, 'conversation-1', 'user-1', 50, true, false);

    runAppService.listRuns.resetHistory();
    req.query.hasSubagents = 'yes';
    await controller.listRuns(req as AuthenticatedRequest, res as any);

    expect(res.statusCode).to.equal(400);
    sinon.assert.notCalled(runAppService.listRuns);
  });

  it('rejects an invalid Run listing limit', async () => {
    req.userId = 'user-1';
    req.query = { conversationId: 'conversation-1', limit: '201' };

    await controller.listRuns(req as AuthenticatedRequest, res as any);

    expect(res.statusCode).to.equal(400);
    expect((res as any)._json).to.deep.equal({
      error: 'limit must be an integer between 1 and 200',
      code: 'invalid_request',
    });
    sinon.assert.notCalled(runAppService.listRuns);
  });

  for (const activeOnly of ['true', 'false']) {
    it(`forwards the explicit active-only listing choice ${activeOnly}`, async () => {
      req.userId = 'user-1';
      req.query = { conversationId: 'conversation-1', limit: '10', activeOnly };
      runAppService.listRuns.resolves([]);

      await controller.listRuns(req as AuthenticatedRequest, res);

      sinon.assert.calledOnceWithExactly(
        runAppService.listRuns, 'conversation-1', 'user-1', 10, undefined, activeOnly === 'true',
      );
    });
  }

  for (const activeOnly of ['yes', '1', '', ['true', 'false'], { value: 'true' }]) {
    it(`rejects malformed active-only query ${JSON.stringify(activeOnly)}`, async () => {
      req.userId = 'user-1';
      req.query = { conversationId: 'conversation-1', activeOnly };

      await controller.listRuns(req as AuthenticatedRequest, res);

      expect(res.statusCode).to.equal(400);
      expect((res as any)._json).to.deep.equal({ error: 'activeOnly must be true or false', code: 'invalid_request' });
      sinon.assert.notCalled(runAppService.listRuns);
    });
  }

  it('returns 401 from getRunRecovery when the request is unauthenticated', async () => {
    req.params = { runId: 'run-1' };

    await controller.getRunRecovery(req as AuthenticatedRequest, res as any);

    expect(res.statusCode).to.equal(401);
    expect((res as any)._json).to.deep.equal({ error: 'Unauthorized' });
  });

  it('returns 404 from getRunRecovery when the run is not accessible', async () => {
    req.userId = 'user-1';
    req.params = { runId: 'run-1' };
    runAppService.getRunRecovery.resolves(null);

    await controller.getRunRecovery(req as AuthenticatedRequest, res as any);

    expect(res.statusCode).to.equal(404);
    expect((res as any)._json).to.deep.equal({ error: 'Run not found' });
  });

  it('returns the recovery snapshot from getRunRecovery when authorized', async () => {
    req.userId = 'user-1';
    req.params = { runId: 'run-1' };
    const snapshot = {
      runId: 'run-1',
      conversationId: 'conversation-1',
      status: 'running',
      latestSequence: 4,
      partialMessage: {
        messageId: null,
        text: 'Hello there',
        contentItems: [],
      },
      resultMessageId: null,
      errorMessage: null,
    };

    runAppService.getRunRecovery.resolves(snapshot as any);

    await controller.getRunRecovery(req as AuthenticatedRequest, res as any);

    expect(res.statusCode).to.equal(200);
    expect((res as any)._json).to.deep.equal(snapshot);
    sinon.assert.calledOnceWithExactly(runAppService.getRunRecovery, 'run-1', 'user-1');
  });

  it('returns cancelling state from cancelRun for active runs', async () => {
    req.userId = 'user-1';
    req.params = { runId: 'run-1' };
    runAppService.cancelRun.resolves({ runId: 'run-1', status: 'cancelling' });

    await controller.cancelRun(req as AuthenticatedRequest, res as any);

    expect(res.statusCode).to.equal(200);
    expect((res as any)._json).to.deep.equal({ runId: 'run-1', status: 'cancelling' });
    sinon.assert.calledOnceWithExactly(runAppService.cancelRun, 'run-1', 'user-1');
  });

  it('returns a typed failure when Run preparation exceeds the model context', async () => {
    req.userId = 'user-1';
    req.body = {
      conversationId: 'conversation-1',
      content: [{ type: 'text', text: 'Hello' }],
    };
    runAppService.createRun.rejects(new LLMContextWindowExceededError());

    await controller.createRun(req as AuthenticatedRequest, res as any);

    expect(res.statusCode).to.equal(422);
    expect((res as any)._json).to.deep.equal({
      code: 'llm_context_window_exceeded',
      message: 'The selected model does not have enough context for this request. Reduce the conversation or enabled tools, or choose a larger-context model.',
      retryable: false,
    });
    sinon.assert.calledOnce(loggerService.warn);
  });

  it('preserves application authorization failures during Run creation', async () => {
    req.userId = 'user-1';
    req.body = {
      conversationId: 'conversation-1',
      content: [{ type: 'text', text: 'Hello' }],
    };
    runAppService.createRun.rejects(new AppError(403, 'Assistant access denied.', {
      code: 'run_assistant_forbidden',
    }));

    await controller.createRun(req as AuthenticatedRequest, res as any);

    expect(res.statusCode).to.equal(403);
    expect((res as any)._json).to.deep.equal({
      code: 'run_assistant_forbidden',
      message: 'Assistant access denied.',
      retryable: false,
    });
  });

  it('accepts media IDs but rejects Run authority fields at the HTTP boundary', async () => {
    req.userId = 'user-1';
    req.body = {
      conversationId: 'conversation-1',
      content: [{ type: 'image', mediaId: '11111111-1111-4111-8111-111111111111' }],
      origin: 'device_rule',
    };

    await controller.createRun(req as AuthenticatedRequest, res as any);

    expect(res.statusCode).to.equal(400);
    expect((res as any)._json).to.deep.equal({
      code: 'invalid_run_request',
      message: 'The Run request is invalid.',
      retryable: false,
    });
    sinon.assert.notCalled(runAppService.createRun);
  });

  it('keeps buffered live events ordered while replay media is resolved asynchronously', async () => {
    req.userId = 'user-1';
    req.params = { runId: 'run-1' };
    req.query = {};
    runAppService.getRun.resolves({ id: 'run-1' } as any);
    const replayEvent = {
      id: 'event-1',
      runId: 'run-1',
      sequence: 1,
      type: 'message.delta',
      payload: { delta: 'first' },
      createdAt: new Date(),
    };
    const liveEvent = {
      ...replayEvent,
      id: 'event-2',
      sequence: 2,
      type: 'run.completed',
      payload: { delta: 'second' },
    };

    runAppService.getRunEvents.resolves([replayEvent]);

    let releaseReplay!: () => void;
    const replayGate = new Promise<void>(resolve => {
      releaseReplay = resolve;
    });
    let signalReplayStarted!: () => void;
    const replayStarted = new Promise<void>(resolve => {
      signalReplayStarted = resolve;
    });

    runAppService.resolveRunEventForDelivery.callsFake(async event => {
      if (event.sequence === 1) {
        signalReplayStarted();
        await replayGate;
      }

      return event;
    });

    let deliverLive!: (event: typeof liveEvent) => void;

    runEventBus.subscribe.callsFake(async (_runId, handler) => {
      deliverLive = handler as typeof deliverLive;

      return () => { };
    });

    const responseWrites: string[] = [];

    sandbox.stub(res, 'write').callsFake((value: unknown) => {
      responseWrites.push(String(value));

      return true;
    });

    const request = controller.getRunEvents(req as AuthenticatedRequest, res as any);

    await replayStarted;
    deliverLive(liveEvent);
    releaseReplay();
    await request;

    const eventWrites = responseWrites.filter(value => value.startsWith('id:'));

    expect(eventWrites).to.have.length(2);
    expect(eventWrites[0]).to.include('id: 1');
    expect(eventWrites[1]).to.include('id: 2');
  });

  for (const cursorSource of ['query', 'header'] as const) {
    for (const [cursor, normalized] of [['1.75', 1], ['-1', 0], ['-0.5', 0]] as const) {
      it(`replays from the integer event boundary for ${cursorSource} cursor ${cursor}`, async () => {
        req.userId = 'user-1';
        req.params = { runId: 'run-1' };

        if (cursorSource === 'query') {
          req.query = { after: cursor };
          req.headers['last-event-id'] = '20';
        } else {
          req.headers['last-event-id'] = cursor;
        }

        runAppService.getRun.resolves({ id: 'run-1' } as any);
        runAppService.getRunEvents.resolves([{
          id: 'event-next', runId: 'run-1', sequence: normalized + 1,
          type: 'run.completed', payload: { runId: 'run-1' }, createdAt: new Date(),
        }]);

        const unsubscribe = sandbox.stub();

        runEventBus.subscribe.resolves(unsubscribe);

        try {
          await controller.getRunEvents(req as AuthenticatedRequest, res);

          sinon.assert.calledOnceWithExactly(runAppService.getRunEvents, 'run-1', 'user-1', normalized);
          expect(res._getData()).to.include(`id: ${normalized + 1}\nevent: run.completed\n`);
          expect(res._isEndCalled()).to.equal(true);
          sinon.assert.calledOnce(unsubscribe);
        } finally {
          req.emit('close');
        }
      });
    }
  }

  for (const phase of ['replay', 'buffered', 'live'] as const) {
    for (const cursor of [0, 1]) {
      it(`closes ${phase} delivery before advancing past a missing sequence after ${cursor}`, async () => {
        req.userId = 'user-1';
        req.params = { runId: 'run-1' };
        req.query = { after: String(cursor) };
        runAppService.getRun.resolves({ id: 'run-1' } as any);

        const higher = { id: 'event-higher', runId: 'run-1', sequence: cursor + 2,
          type: 'message.delta', payload: { delta: 'second' }, createdAt: new Date() };
        let deliverLive!: (event: typeof higher) => void;
        const unsubscribe = sandbox.stub();

        runEventBus.subscribe.callsFake(async (_runId, handler) => {
          deliverLive = handler as typeof deliverLive;

          return unsubscribe;
        });
        runAppService.getRunEvents.callsFake(async () => {
          if (phase === 'buffered') deliverLive(higher);

          return phase === 'replay' ? [higher] : [];
        });

        const writes: string[] = [];

        sandbox.stub(res, 'write').callsFake((value: unknown) => {
          writes.push(String(value));

          return true;
        });

        try {
          await controller.getRunEvents(req as AuthenticatedRequest, res as any);

          if (phase === 'live') {
            deliverLive(higher);
            await new Promise(resolve => setImmediate(resolve));
            deliverLive({ ...higher, id: 'event-lower', sequence: cursor + 1, payload: { delta: 'first' } });
            await new Promise(resolve => setImmediate(resolve));
          }

          expect(writes.filter(value => value.startsWith('id:'))).to.deep.equal([]);
          expect(res._isEndCalled()).to.equal(true);
          sinon.assert.calledOnce(unsubscribe);
        } finally {
          req.emit('close');
        }
      });
    }
  }
});
