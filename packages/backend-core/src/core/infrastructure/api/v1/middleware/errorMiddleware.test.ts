import { expect } from 'chai';
import sinon from 'sinon';
import nodeMocksHttp from 'node-mocks-http';
import { createErrorHandler } from './errorMiddleware.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { WinstonLoggerService } from '../../../services/logging/WinstonLoggerService.js';

describe('errorMiddleware', () => {
  it('does not trust an arbitrary error status or a mismatched parser status', () => {
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const handler = createErrorHandler(logger);

    for (const error of [
      Object.assign(new Error('Internal failure'), { status: 400 }),
      Object.assign(new Error('Internal failure'), { type: 'entity.parse.failed', status: 503 }),
      Object.assign(new Error('Internal failure'), { type: '__proto__', status: 400 }),
    ]) {
      const response = nodeMocksHttp.createResponse();
      handler(error, nodeMocksHttp.createRequest(), response, () => undefined);

      expect(response.statusCode).to.equal(500);
      expect(response._getJSONData()).to.deep.equal({ error: 'Internal Server Error' });
    }

    expect(logger.error.callCount).to.equal(3);
    expect(logger.warn.notCalled).to.equal(true);
  });

  it('logs expected AppError rejections as warnings instead of errors', () => {
    const logger = {
      warn: sinon.stub(),
      error: sinon.stub(),
    } as any;
    const handler = createErrorHandler(logger);
    const req = nodeMocksHttp.createRequest();
    const res = nodeMocksHttp.createResponse();

    handler(new AppError(403, 'This account is scheduled for deletion.', { code: 'account_pending_deletion' }), req as any, res as any, sinon.stub() as any);

    expect(logger.warn.calledOnce).to.equal(true);
    expect(logger.error.notCalled).to.equal(true);
    expect(res.statusCode).to.equal(403);
  });

  it('preserves the established AppError 5xx response contract by default', () => {
    const logger = { warn: sinon.stub(), error: sinon.stub() } as any;
    const res = nodeMocksHttp.createResponse();

    createErrorHandler(logger)(
      new AppError(503, 'GitHub integration is unavailable.', { code: 'github_unavailable' }),
      nodeMocksHttp.createRequest() as any,
      res as any,
      sinon.stub() as any,
    );

    expect(res.statusCode).to.equal(503);
    expect(res._getJSONData()).to.include({
      error: 'GitHub integration is unavailable.',
      code: 'github_unavailable',
    });
  });

  it('hides an explicitly unexposed AppError', () => {
    const logger = { warn: sinon.stub(), error: sinon.stub() } as any;
    const res = nodeMocksHttp.createResponse();

    createErrorHandler(logger)(
      new AppError(503, 'raw upstream payload', { expose: false }),
      nodeMocksHttp.createRequest() as any,
      res as any,
      sinon.stub() as any,
    );

    expect(res.statusCode).to.equal(500);
    expect(res._getJSONData()).to.deep.equal({ error: 'Internal Server Error' });
  });
});
