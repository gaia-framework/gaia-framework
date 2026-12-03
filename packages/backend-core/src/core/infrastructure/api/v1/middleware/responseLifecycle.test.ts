import { expect } from 'chai';
import { EventEmitter } from 'events';
import { Response } from 'express';

import { onResponseLifecycleComplete, ResponseLifecycleEvent } from './responseLifecycle.js';

function createResponse(statusCode = 200): Response & EventEmitter {
  const response = new EventEmitter() as Response & EventEmitter;
  response.statusCode = statusCode;
  Object.defineProperty(response, 'writableEnded', {
    configurable: true,
    value: true,
  });
  return response;
}

describe('onResponseLifecycleComplete', () => {
  it('shares one close listener across multiple callbacks', () => {
    const response = createResponse(204);
    const events: ResponseLifecycleEvent[] = [];

    onResponseLifecycleComplete(response, event => events.push(event));
    onResponseLifecycleComplete(response, event => events.push(event));

    expect(response.listenerCount('finish')).to.equal(0);
    expect(response.listenerCount('close')).to.equal(1);

    response.emit('close');

    expect(events).to.deep.equal([
      { reason: 'finish', statusCode: 204 },
      { reason: 'finish', statusCode: 204 },
    ]);
    expect(response.listenerCount('finish')).to.equal(0);
    expect(response.listenerCount('close')).to.equal(0);
  });

  it('runs callbacks once when close fires before finish', () => {
    const response = createResponse(200);
    const events: ResponseLifecycleEvent[] = [];
    Object.defineProperty(response, 'writableEnded', {
      configurable: true,
      value: false,
    });

    onResponseLifecycleComplete(response, event => events.push(event));

    response.emit('close');
    response.emit('finish');

    expect(events).to.deep.equal([{ reason: 'close', statusCode: 200 }]);
  });
});
