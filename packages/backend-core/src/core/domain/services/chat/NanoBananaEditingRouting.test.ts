import { personalContextScopes } from '../../../application/services/projects/PersonalContextScopes.test.fixture.js';
import { expect } from 'chai';
import sinon from 'sinon';
import { googleModelProfiles } from '../../../infrastructure/ai/llm/providers/google/GoogleConfig.js';
import { LLMExecutionServiceImpl } from './LLMExecutionServiceImpl.js';
import { LLMProviderRegistryImpl } from '../../../infrastructure/ai/llm/LLMProviderRegistryImpl.js';
import { WinstonLoggerService } from '../../../infrastructure/services/logging/WinstonLoggerService.js';
import type { LLMProvider } from '../../ports/ai/llm/LLMProvider.js';
import { MessageContextService } from './MessageContextService.js';
import ModelServiceImpl from '../models/ModelServiceImpl.js';

describe('Protected Nano Banana conversational editing', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());
  for (const profile of googleModelProfiles.filter(model => model.kind === 'image')) {
    it(`${profile.info.id} preserves image context and strips edit_image in the Run boundary`, async () => {
      const getResponse = sandbox.stub().resolves({ role: 'assistant', content: [{ type: 'text', text: 'edited' }] });
      const registry = sandbox.createStubInstance(LLMProviderRegistryImpl);
      registry.getLlmProviderForModel.resolves({ id: 'google', getResponse, getModels: async () => [profile.info], isValidModel: async () => true,
        supportsAssistantMediaContext: () => true, supportsConversationalImageEditing: () => true } satisfies LLMProvider);
      const logger = sandbox.createStubInstance(WinstonLoggerService);
      const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      personalContextScopes);
      const messages = [{ id: 'old-image', conversationId: 'c', role: 'assistant' as const, content: [{ type: 'image' as const, url: 'data:image/png;base64,eA==', mediaId: 'image-1' }] },
        { id: 'edit-request', conversationId: 'c', role: 'user' as const, content: [{ type: 'text' as const, text: 'Make it blue' }] }];
      for await (const event of service.executeEvents({ messages, userId: 'u', conversationId: 'c', model: profile.info.id,
        tools: [{ name: 'imageEditing' }, { name: 'edit_image' }], providerStreamingEnabled: false })) void event;
      sinon.assert.calledOnce(getResponse);
      expect(getResponse.firstCall.args[0].tools).to.deep.equal([]);
      expect(getResponse.firstCall.args[0].messages).to.deep.equal(messages);
      expect(profile.supportsFunctionCalling).to.equal(false);
      expect(profile.info.supportsConversationalImageEditing).to.equal(true);
    });

    it(`${profile.info.id} receives no editing reference instructions during context trimming`, async () => {
      const logger = sandbox.createStubInstance(WinstonLoggerService);
      const modelService = sandbox.createStubInstance(ModelServiceImpl);
      modelService.getModels.resolves([profile.info]);
      modelService.getMaxTokensForModel.resolves(1000);
      const countInputTokens = sandbox.stub().returns(0);
      const context = new MessageContextService(logger, modelService, { countInputTokens });
      const messages = [{ role: 'assistant' as const, content: [{ type: 'image' as const, mediaId: 'original' }] }];
      expect(await context.trimToContextLimit('u', messages, '', profile.info.id, { tools: [{ name: 'imageEditing' }] })).to.deep.equal(messages);
      sinon.assert.calledWithExactly(countInputTokens, []);
    });
  }
});
