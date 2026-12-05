import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { Container } from 'inversify';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { registerCore } from './index.js';
import CoreTypes from './types.js';
import type { VideoGenerationProvider } from '../../domain/ports/ai/videos/VideoGenerationProvider.js';
import { VideoGenerationProviderFactoryImpl } from '../../domain/factories/videos/VideoGenerationProviderFactoryImpl.js';
import { VideoGenerationProviderRegistryImpl } from '../ai/videos/VideoGenerationProviderRegistryImpl.js';

describe('Vertex video routing', () => {
  for (const [vertexEnabled, googleEnabled] of [[true, false], [true, true], [false, false]]) {
    it(`selects the REST and tool defaults with Vertex enabled=${vertexEnabled}, Google enabled=${googleEnabled}`, async () => {
      const config = sinon.createStubInstance(ConfigService);
      config.getOptionalBoolean.withArgs('ai.videos.providers.vertex.enabled').returns(vertexEnabled);
      config.getOptionalBoolean.withArgs('ai.videos.providers.google.enabled').returns(googleEnabled);
      config.getString.withArgs('ai.vertex.location').returns('global');
      config.getOptionalString.withArgs('ai.videos.providers.vertex.veoLocation').returns('us-central1');
      config.getString.withArgs('ai.videos.providers.google.apiKey').returns('configured-developer-key');
      config.getOptionalString.withArgs('ai.videos.providers.google.apiKey').returns('configured-developer-key');
      const container = new Container();
      container.bind(CoreTypes.ConfigService).toConstantValue(config);
      registerCore(container);

      await container.unbind(CoreTypes.LoggerService);
      container.bind(CoreTypes.LoggerService).toConstantValue({ info() {} });
      const providers = container.getAll<VideoGenerationProvider>(CoreTypes.VideoGenerationProvider);
      const factory = container.get<VideoGenerationProviderFactoryImpl>(CoreTypes.VideoGenerationProviderFactory);
      const registry = new VideoGenerationProviderRegistryImpl(providers);
      const vertexOnly = vertexEnabled && !googleEnabled;

      assert.equal(factory.getDefaultModel(), vertexOnly ? 'vertex/veo-3.1-generate-001' : 'google/veo-3.0-generate-preview');
      if (vertexOnly) {
        assert.equal(factory.getModels().some(model => model.id.startsWith('google/')), false);
        assert.throws(() => factory.getService('google/veo-3.0-generate-preview'));
      }
      if (vertexEnabled || googleEnabled) assert.equal(registry.getDefaultProvider().id, googleEnabled ? 'google' : 'vertex');
      else assert.throws(() => registry.getDefaultProvider());

      assert.equal(config.getString.calledWith('ai.videos.providers.google.apiKey'), false);
    });
  }
});
