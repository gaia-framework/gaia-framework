import { expect } from 'chai';
import sinon from 'sinon';
import { VideoGenerationProviderFactoryImpl } from './VideoGenerationProviderFactoryImpl.js';
import { VideoGenerationProvider } from '../../ports/ai/videos/VideoGenerationProvider.js';
import { LoggerService } from '../../ports/services/LoggerService.js';
import { VideoGenerationModelInfo } from '../../models/videos/VideoGenerationModelInfo.js';
import { GoogleVideoGenerationProvider } from '../../../infrastructure/ai/videos/google/GoogleVideoGenerationProvider.js';
import { AzureVideoGenerationProvider } from '../../../infrastructure/ai/videos/azure/AzureVideoGenerationProvider.js';
import { WinstonLoggerService } from '../../../infrastructure/services/logging/WinstonLoggerService.js';

describe('VideoGenerationProviderFactoryImpl', () => {
  let providerMock1: sinon.SinonStubbedInstance<VideoGenerationProvider>;
  let providerMock2: sinon.SinonStubbedInstance<VideoGenerationProvider>;
  let loggerMock: sinon.SinonStubbedInstance<LoggerService>;
  let factory: VideoGenerationProviderFactoryImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    providerMock1 = sandbox.createStubInstance<VideoGenerationProvider>(
      GoogleVideoGenerationProvider,
    );
    providerMock2 = sandbox.createStubInstance<VideoGenerationProvider>(
      AzureVideoGenerationProvider,
    );
    loggerMock = sandbox.createStubInstance(WinstonLoggerService);

    factory = new VideoGenerationProviderFactoryImpl([providerMock1, providerMock2], loggerMock);
  });

  afterEach(() => {
    sandbox.restore();
  });

  it('should return the correct provider for a known model id', () => {
    const model1: VideoGenerationModelInfo = {
      id: 'vid1',
      providerModel: 'veo-3.0-generate-preview',
      displayName: 'Veo',
      provider: 'google',
      type: 'video',
    };
    providerMock1.getModels.returns([model1]);
    providerMock2.getModels.returns([]);

    const result = factory.getService('vid1');
    expect(result).to.equal(providerMock1);
  });

  it('should return the correct provider for another known model id', () => {
    const model2: VideoGenerationModelInfo = {
      id: 'vid2',
      providerModel: 'other',
      displayName: 'Other',
      provider: 'other',
      type: 'video',
    };
    providerMock1.getModels.returns([]);
    providerMock2.getModels.returns([model2]);

    const result = factory.getService('vid2');
    expect(result).to.equal(providerMock2);
  });

  it('should throw and log for unknown model id', () => {
    providerMock1.getModels.returns([]);
    providerMock2.getModels.returns([]);

    expect(() => factory.getService('unknown')).to.throw(
      'The requested video model is not supported.',
    );
    sinon.assert.calledOnce(loggerMock.info);
    sinon.assert.calledWith(loggerMock.info, sinon.match.string);
  });

  it('should return all models from all providers', () => {
    const model1: VideoGenerationModelInfo = {
      id: 'vid1',
      providerModel: 'veo-3.0-generate-preview',
      displayName: 'Veo',
      provider: 'google',
      type: 'video',
    };
    const model2: VideoGenerationModelInfo = {
      id: 'vid2',
      providerModel: 'other',
      displayName: 'Other',
      provider: 'other',
      type: 'video',
    };
    providerMock1.getModels.returns([model1]);
    providerMock2.getModels.returns([model2]);

    const result = factory.getModels();
    expect(result).to.deep.equal([model1, model2]);
    providerMock1.getModels.throws(new Error('offline'));
    expect(factory.getModels()).to.deep.equal([model2]);
    expect(factory.getService(model2.id)).to.equal(providerMock2);
    expect(() => factory.getService(model1.id)).to.throw('The requested video model is not supported.');
  });

  it('should return the default model id', () => {
    const model1: VideoGenerationModelInfo = {
      id: 'vid1',
      providerModel: 'veo-3.0-generate-preview',
      displayName: 'Veo',
      provider: 'google',
      type: 'video',
    };
    providerMock1.getModels.returns([model1]);
    providerMock2.getModels.returns([]);

    const result = factory.getDefaultModel();
    expect(result).to.equal('vid1');
  });

  it('should return empty string if no models are available', () => {
    providerMock1.getModels.returns([]);
    providerMock2.getModels.returns([]);

    const result = factory.getDefaultModel();
    expect(result).to.equal('');
  });
});
