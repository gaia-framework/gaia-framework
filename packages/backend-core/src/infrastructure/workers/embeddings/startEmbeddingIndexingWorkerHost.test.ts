import 'reflect-metadata';
import { expect } from 'chai';
import { Container } from 'inversify';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../core/infrastructure/di/types.js';
import { clearActiveRuntimeContext, setActiveRuntimeContext } from '../../runtime/runtimeContext.js';
import { startEmbeddingIndexingWorkerHost } from './startEmbeddingIndexingWorkerHost.js';

describe('Embedding host document scheduling', () => {
  afterEach(() => {
    clearActiveRuntimeContext();
    sinon.restore();
  });

  it('keeps projections progressing during extraction and drains both cycles on shutdown', async () => {
    const clock = sinon.useFakeTimers();
    const config = sinon.createStubInstance(ConfigService);
    config.getOptional.withArgs('ai.embeddings.indexing.hostMode').returns('inline');
    config.getOptionalNumber.withArgs('ai.embeddings.indexing.pollIntervalMs').returns(100);
    const project = sinon.stub().resolves();
    let documentSignal: AbortSignal | undefined;
    const extract = sinon.stub().callsFake(
      (signal: AbortSignal) =>
        new Promise<void>((resolve) => {
          documentSignal = signal;
          signal.addEventListener('abort', () => resolve(), { once: true });
        }),
    );
    const container = new Container();
    container.bind(CoreTypes.ConfigService).toConstantValue(config);
    container.bind(CoreTypes.LoggerService).toConstantValue({ debug() {}, info() {}, error() {} });
    container.bind(CoreTypes.EmbeddingIndexingWorker).toConstantValue({ runCycle: project });
    container.bind(CoreTypes.KnowledgeDocumentWorker).toConstantValue({ runCycle: extract });
    setActiveRuntimeContext({
      container,
      configService: config,
      promptTemplates: {
        defaultSystemMessage: '',
        memoryMessagePrefix: '',
        conversationRecapInstructions: '',
      },
    });

    const host = await startEmbeddingIndexingWorkerHost({ initializeRuntime: false, mode: 'inline' });

    try {
      await clock.tickAsync(350);
      expect(extract.callCount).to.equal(1);
      expect(project.callCount).to.equal(4);
      expect(documentSignal?.aborted).to.equal(false);

      await host!.stop();
      const completedCycles = project.callCount;
      await clock.tickAsync(500);

      expect(documentSignal?.aborted).to.equal(true);
      expect(project.callCount).to.equal(completedCycles);
      expect(extract.callCount).to.equal(1);
    } finally {
      await host?.stop();
      clock.restore();
    }
  });
});
