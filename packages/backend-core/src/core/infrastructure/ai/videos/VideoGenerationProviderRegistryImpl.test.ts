import { rejects } from 'node:assert/strict';
import { expect } from 'chai';
import { OMNI_VIDEO_MODEL, VERTEX_OMNI_VIDEO_MODEL } from '../../../domain/models/videos/VideoGenerationRequest.js';
import sinon from 'sinon';
import { VideoGenerationModelInfo } from '../../../domain/models/videos/VideoGenerationModelInfo.js';
import { VideoGenerationProvider } from '../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import { VideoGenerationProviderRegistryImpl } from './VideoGenerationProviderRegistryImpl.js';
import { AzureVideoGenerationProvider } from './azure/AzureVideoGenerationProvider.js';
import { GoogleVideoGenerationProvider } from './google/GoogleVideoGenerationProvider.js';

describe('VideoGenerationProviderRegistryImpl', () => {
  let providerA: sinon.SinonStubbedInstance<VideoGenerationProvider>;
  let providerB: sinon.SinonStubbedInstance<VideoGenerationProvider>;
  let registry: VideoGenerationProviderRegistryImpl;

  beforeEach(() => {
    providerA = sinon.createStubInstance<VideoGenerationProvider>(AzureVideoGenerationProvider);
    (providerA as any).id = 'azure';
    providerA.getModels.returns([
      {
        id: 'azure/video-model-1',
        providerModel: 'video-model-1',
        displayName: 'Azure Video Model 1',
        provider: 'azure',
        type: 'video',
      } as VideoGenerationModelInfo,
    ]);

    providerB = sinon.createStubInstance<VideoGenerationProvider>(GoogleVideoGenerationProvider);
    (providerB as any).id = 'google';
    providerB.getModels.returns([
      {
        id: OMNI_VIDEO_MODEL,
        providerModel: 'video-model-2',
        displayName: 'Google Video Model 2',
        provider: 'google',
        type: 'video',
      } as VideoGenerationModelInfo,
    ]);

    registry = new VideoGenerationProviderRegistryImpl([providerA, providerB] as any);
  });

  describe('getProvider', () => {
    it('should return the correct provider by identifier', () => {
      const result = registry.getProvider('azure');
      expect(result).to.equal(providerA);

      const resultB = registry.getProvider('google');
      expect(resultB).to.equal(providerB);
    });

    it('should throw if provider not found', () => {
      expect(() => registry.getProvider('unknown')).to.throw(
        'No video provider for identifier: unknown',
      );
    });
  });

  describe('getProviderForModel', () => {
    it('should return provider for model', async () => {
      const result = await registry.getProviderForModel('azure/video-model-1');
      expect(result).to.equal(providerA);

      const resultB = await registry.getProviderForModel(OMNI_VIDEO_MODEL);
      expect(resultB).to.equal(providerB);
    });

    it('should throw if no provider supports the model', async () => {
      await rejects(registry.getProviderForModel('unknown/model'), {
        message: 'The requested video model is not supported.',
      });
    });
  });

  it('rejects retired direct OpenAI models while retaining Azure and Google', async () => {
    for (const model of ['openai/sora-2', 'openai/sora-2-pro']) {
      await rejects(registry.getProviderForModel(model), { message: 'The requested video model is not supported.' });
    }
    expect(() => registry.getProvider('openai')).to.throw('No video provider for identifier: openai');
  });

  describe('getDefaultProvider', () => {
    it('should return the default provider', () => {
      const result = registry.getDefaultProvider();
      expect(result).to.equal(providerB);
    });

    it('uses the configured Vertex default if Google discovery fails without rerouting explicit requests', async () => {
      providerB.getModels.throws(new Error('offline'));
      providerA.id = 'vertex';
      providerA.getModels.returns([{ ...providerA.getModels()[0], id: VERTEX_OMNI_VIDEO_MODEL }]);
      const defaults = new VideoGenerationProviderRegistryImpl([providerB, providerA]);

      expect(defaults.getDefaultProvider()).to.equal(providerA);
      await rejects(defaults.getProviderForModel(OMNI_VIDEO_MODEL), { code: 'video_model_unavailable' });
    });
  });
});
