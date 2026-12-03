import 'reflect-metadata';
import { expect } from 'chai';
import sinon from 'sinon';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import type { Response } from 'express';
import nodeMocksHttp from 'node-mocks-http';
import type { AuthenticatedRequest } from '../../../../../../shared/types/authTypes.js';
import { KnowledgeDocumentService } from '../../../../../application/services/knowledge/KnowledgeDocumentService.js';
import { DocumentFailure } from '../../../../../domain/models/knowledge/KnowledgeDocument.js';
import { KnowledgeDocumentsController } from './KnowledgeDocumentsController.js';

describe('KnowledgeDocumentsController request lifecycle', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function fixture() {
    const service = sandbox.createStubInstance(KnowledgeDocumentService);
    const controller = new KnowledgeDocumentsController(service);
    const req = nodeMocksHttp.createRequest<AuthenticatedRequest>({ userId: 'owner', body: {} });
    const res = nodeMocksHttp.createResponse<Response>({ eventEmitter: EventEmitter });
    req.file = {
      fieldname: 'file',
      originalname: 'Reference.txt',
      encoding: '7bit',
      mimetype: 'text/plain',
      size: 9,
      buffer: Buffer.from('Reference'),
      stream: Readable.from([]),
      destination: '',
      filename: '',
      path: '',
    };

    return { service, controller, req, res };
  }

  for (const outcome of ['accepted', 'failed'] as const) {
    it(`releases the multipart buffer and listeners after an ${outcome} upload`, async () => {
      const { service, controller, req, res } = fixture();
      if (outcome === 'accepted') service.upload.resolves('document-id');
      else service.upload.rejects(new DocumentFailure('document_upload_failed', 'Document upload did not complete.', 503));

      await controller.upload(req, res);

      expect(res.statusCode).to.equal(outcome === 'accepted' ? 202 : 503);
      expect(req.file).to.be.undefined;
      expect(req.listenerCount('aborted')).to.equal(0);
      expect(res.listenerCount('close')).to.equal(0);
      expect(service.upload.firstCall.args[4]).to.be.instanceOf(AbortSignal);
    });
  }

  it('forwards disconnect cancellation and suppresses a late successful response', async () => {
    const { service, controller, req, res } = fixture();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    service.upload.callsFake(async () => {
      await pending;
      return 'late-document';
    });
    const json = sandbox.spy(res, 'json');
    const operation = controller.upload(req, res);

    res.emit('close');
    expect(service.upload.firstCall.args[4]?.aborted).to.equal(true);
    release();
    await operation;

    sinon.assert.notCalled(json);
    expect(req.file).to.be.undefined;
    expect(req.listenerCount('aborted')).to.equal(0);
    expect(res.listenerCount('close')).to.equal(0);
  });

  for (const method of ['GET', 'HEAD'] as const) {
    it(`cancels a ${method} download on disconnect and releases its listeners`, async () => {
      const { service, controller, req, res } = fixture();
      req.method = method;
      req.params = { id: 'a0000000-0000-4000-8000-000000000001' };
      service.download.callsFake((_userId, _id, signal) => new Promise<never>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      }));
      const send = sandbox.spy(res, 'send');
      const operation = controller.download(req, res);

      res.destroyed = true;
      res.emit('close');
      const finished = await Promise.race([
        operation.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 250)),
      ]);

      expect(finished).to.equal(true);
      expect(service.download.firstCall.args[2]?.aborted).to.equal(true);
      sinon.assert.notCalled(send);
      expect(req.listenerCount('aborted')).to.equal(0);
      expect(res.listenerCount('close')).to.equal(0);
    });
  }

  it('preserves download errors and removes listeners when the owner has no original', async () => {
    const { service, controller, req, res } = fixture();
    req.params = { id: 'a0000000-0000-4000-8000-000000000001' };
    service.download.rejects(new DocumentFailure('document_not_found', 'Original document not found.', 404));

    await controller.download(req, res);

    expect(res.statusCode).to.equal(404);
    expect(res._getJSONData()).to.deep.equal({
      error: 'Original document not found.', code: 'document_not_found',
    });
    expect(req.listenerCount('aborted')).to.equal(0);
    expect(res.listenerCount('close')).to.equal(0);
  });
});
