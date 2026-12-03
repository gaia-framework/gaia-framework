import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import nodeMocksHttp from 'node-mocks-http';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import type { oas32 } from 'zod-openapi';
import { composeHttpDocument } from '../../../../src/infrastructure/api/openapi/composeDocument.js';
import { assistantsContract } from '../../../../src/core/infrastructure/api/v1/routers/assistants/AssistantsRouter.openapi.js';
import { conversationsContract } from '../../../../src/core/infrastructure/api/v1/routers/conversations/openapi/ConversationsRouter.openapi.js';
import { AssistantsController } from '../../../../src/core/infrastructure/api/v1/controllers/assistants/AssistantsController.js';
import { ConversationController } from '../../../../src/core/infrastructure/api/v1/controllers/conversations/ConversationController.js';
import { AssistantAppServiceImpl } from '../../../../src/core/application/services/assistants/AssistantAppServiceImpl.js';
import { ConversationAppServiceImpl } from '../../../../src/core/application/services/conversations/ConversationAppServiceImpl.js';
import { WinstonLoggerService } from '../../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import { AppError } from '../../../../src/shared/types/errorTypes.js';
import { CreateAssistantRequestSchema } from '../../../../src/core/infrastructure/api/v1/requests/assistants/CreateAssistantRequestSchema.js';
import { UpdateAssistantRequestSchema } from '../../../../src/core/infrastructure/api/v1/requests/assistants/UpdateAssistantRequestSchema.js';
import { CreateConversationRequestSchema } from '../../../../src/core/infrastructure/api/v1/requests/conversations/CreateConversationRequestSchema.js';
import { UpdateConversationRequestSchema } from '../../../../src/core/infrastructure/api/v1/requests/conversations/UpdateConversationRequestSchema.js';

const assistant = {
  id: '44444444-4444-4444-8444-444444444444', name: 'Research', description: 'Research helper',
  model: 'configured-model', instructions: 'Cite primary sources.',
  createdAt: '2026-10-23T12:00:00.000Z', createdBy: 'user-1',
};
const conversation = { id: 'conversation-1', title: 'Research', model: 'configured-model', userId: 'user-1' };

function unused<T>(): T {
  return new Proxy({}, { get: (_target, name) => { throw new Error(`Unexpected port access: ${String(name)}`); } }) as T;
}

describe('Assistant and Conversation delegation HTTP contracts', () => {
  const sandbox = sinon.createSandbox();
  const document = composeHttpDocument([
    { contract: assistantsContract, mountPath: '/assistants' },
    { contract: conversationsContract, mountPath: '/conversations' },
  ], { title: 'Delegation preferences', version: 'test' });
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  (addFormats as unknown as FormatsPlugin)(ajv);
  ajv.addSchema(JSON.parse(JSON.stringify(document)), 'delegation');
  afterEach(() => sandbox.restore());

  function validate(path: string, suffix: string, body: unknown) {
    const pointer = path.replaceAll('~', '~0').replaceAll('/', '~1');
    const schema = ajv.getSchema(`delegation#/paths/${pointer}/${suffix}/content/application~1json/schema`);
    assert(schema, `${path}/${suffix} must have a schema`);
    return schema(body);
  }

  for (const action of ['create', 'update'] as const) {
    it(`preserves omitted/false/true Assistant delegation through ${action} and rejects null or malformed preferences`, async () => {
      const service = sandbox.createStubInstance(AssistantAppServiceImpl);
      const controller = new AssistantsController(service, sandbox.createStubInstance(WinstonLoggerService));
      const path = action === 'create' ? '/assistants' : '/assistants/{assistantId}';
      const method = action === 'create' ? 'post' : 'patch';
      for (const delegation of [undefined, { enabled: false }, { enabled: true }, null, {}, { enabled: 'true' }, { enabled: true, owner: 'other' }]) {
        service.createAssistant.resetHistory();
        service.updateAssistant.resetHistory();
        const body = { ...(action === 'create' ? {
          name: assistant.name, description: assistant.description, model: assistant.model, instructions: assistant.instructions,
        } : { name: 'Updated Research' }), ...(delegation === undefined ? {} : { delegation }) };
        const accepted = delegation === undefined || (delegation !== null && Object.keys(delegation).length === 1 && typeof delegation.enabled === 'boolean');
        assert.equal(validate(path, `${method}/requestBody`, body), accepted, JSON.stringify(body));
        const saved = { ...assistant, ...(delegation === undefined ? {} : { delegation }) };
        service.createAssistant.resolves(saved as never);
        service.updateAssistant.resolves(saved as never);
        const request = nodeMocksHttp.createRequest({ userId: 'user-1', params: { assistantId: assistant.id }, body });
        const response = nodeMocksHttp.createResponse();
        const next = sandbox.spy();
        await controller[action === 'create' ? 'createAssistant' : 'updateAssistant'](request as never, response, next);
        if (!accepted) {
          assert(next.calledOnce);
          const error = next.firstCall.args[0];
          assert(error instanceof AppError);
          assert.equal(error.statusCode, 400);
          assert.equal(validate(path, `${method}/responses/400`, error.toJSON()), true);
          sinon.assert.notCalled(service.createAssistant);
          sinon.assert.notCalled(service.updateAssistant);
          continue;
        }
        sinon.assert.notCalled(next);
        if (action === 'create') {
          assert.equal(service.createAssistant.lastCall.args[4], 'user-1');
          assert.deepEqual(service.createAssistant.lastCall.args[6], delegation);
        } else {
          assert.equal(service.updateAssistant.lastCall.args[1], 'user-1');
          assert.deepEqual(service.updateAssistant.lastCall.args[2].delegation, delegation);
        }
        assert.equal(validate(path, `${method}/responses/200`, response._getJSONData()), true);
        assert.deepEqual(response._getJSONData().delegation, delegation);
        assert.equal(Object.hasOwn(response._getJSONData(), 'delegation'), delegation !== undefined);
      }
    });
  }

  for (const action of ['create', 'update'] as const) {
    it(`preserves Conversation delegation ${action === 'create' ? 'preferences' : 'clearing versus omission'} at the HTTP boundary`, async () => {
      const service = sandbox.createStubInstance(ConversationAppServiceImpl);
      service.createConversation.callsFake(async dto => ({ ...conversation, delegation: dto.delegation }));
      const controller = new ConversationController(service, unused(), unused(), sandbox.createStubInstance(WinstonLoggerService), unused());
      const path = action === 'create' ? '/conversations' : '/conversations/{conversationId}';
      const method = action === 'create' ? 'post' : 'put';
      for (const delegation of [undefined, { enabled: false }, { enabled: true }, null, {}, { enabled: 'true' }, { enabled: true, owner: 'other' }]) {
        service.createConversation.resetHistory();
        service.updateConversation.resetHistory();
        const body = { ...(action === 'create' ? { title: conversation.title, model: conversation.model } : {}),
          ...(delegation === undefined ? {} : { delegation }) };
        const accepted = delegation === undefined || (action === 'update' && delegation === null)
          || (delegation !== null && Object.keys(delegation).length === 1 && typeof delegation.enabled === 'boolean');
        assert.equal(validate(path, `${method}/requestBody`, body), accepted, JSON.stringify(body));
        const request = nodeMocksHttp.createRequest({ userId: 'user-1', params: { conversationId: conversation.id }, body });
        const response = nodeMocksHttp.createResponse();
        const next = sandbox.spy();
        await controller[action === 'create' ? 'createConversation' : 'updateConversation'](request as never, response, next);
        sinon.assert.notCalled(next);
        assert.equal(response.statusCode, accepted ? 200 : 400);
        assert.equal(validate(path, `${method}/responses/${response.statusCode}`, response._getJSONData()), true);
        if (accepted) {
          if (action === 'create') {
            assert.deepEqual(service.createConversation.lastCall.args[0].delegation, delegation);
            assert.equal(service.createConversation.lastCall.args[0].userId, 'user-1');
            assert.deepEqual(response._getJSONData().delegation, delegation);
            assert.equal(Object.hasOwn(response._getJSONData(), 'delegation'), delegation !== undefined);
          } else {
            assert.deepEqual(service.updateConversation.lastCall.args[5], delegation);
            assert.equal(service.updateConversation.lastCall.args[4], 'user-1');
          }
        } else {
          sinon.assert.notCalled(service.createConversation);
          sinon.assert.notCalled(service.updateConversation);
        }
      }
    });
  }

  it('publishes omission, explicit disable and Conversation-only null-reset examples accepted by the runtime', () => {
    for (const [path, method, runtime, names] of [
      ['/assistants', 'post', CreateAssistantRequestSchema, ['withoutDelegation', 'enableDelegation']],
      ['/assistants/{assistantId}', 'patch', UpdateAssistantRequestSchema, ['updateName', 'disableDelegation']],
      ['/conversations', 'post', CreateConversationRequestSchema.omit({ userId: true }), ['assistantDefault', 'disableDelegation']],
      ['/conversations/{conversationId}', 'put', UpdateConversationRequestSchema, ['updateTitle', 'disableDelegation', 'inheritAssistant']],
    ] as const) {
      const operation = document.paths?.[path]?.[method];
      const request = operation?.requestBody;
      assert(request && !('$ref' in request));
      const media = request.content['application/json'];
      assert(media && !('$ref' in media));
      const examples = media.examples;
      assert(examples, `${method} ${path} must explain delegation alternatives`);
      for (const name of names) {
        const example: oas32.ExampleObject | oas32.ReferenceObject | undefined = examples[name];
        assert(example && !('$ref' in example));
        assert.equal(validate(path, `${method}/requestBody`, example.value), true, `${path} example ${name}`);
        assert.equal(runtime.safeParse(example.value).success, true, `${path} runtime example ${name}`);
      }
    }
  });
});
