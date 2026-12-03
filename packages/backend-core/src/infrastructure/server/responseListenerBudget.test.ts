import { expect } from 'chai';
import { EventEmitter } from 'events';
import { Request, Response } from 'express';
import sinon from 'sinon';

import { responseListenerBudget } from './responseListenerBudget.js';

function createResponse(maxListeners = 10): Response & EventEmitter {
  const response = new EventEmitter() as Response & EventEmitter;
  response.setMaxListeners(maxListeners);
  return response;
}

describe('responseListenerBudget', () => {
  it('raises the response max listener budget and restores it on close', () => {
    const response = createResponse(10);
    const next = sinon.stub();

    responseListenerBudget({ maxListeners: 64 })({} as Request, response, next);

    expect(response.getMaxListeners()).to.equal(64);
    expect(response.listenerCount('close')).to.equal(1);
    sinon.assert.calledOnce(next);

    response.emit('close');

    expect(response.getMaxListeners()).to.equal(10);
    expect(response.listenerCount('close')).to.equal(0);
  });

  it('does not lower an existing larger response listener budget', () => {
    const response = createResponse(100);
    const next = sinon.stub();

    responseListenerBudget({ maxListeners: 64 })({} as Request, response, next);

    expect(response.getMaxListeners()).to.equal(100);
    expect(response.listenerCount('close')).to.equal(0);
    sinon.assert.calledOnce(next);
  });

  it('does not stack close restore handlers when applied more than once', () => {
    const response = createResponse(10);
    const next = sinon.stub();
    const middleware = responseListenerBudget({ maxListeners: 64 });

    middleware({} as Request, response, next);
    middleware({} as Request, response, next);

    expect(response.getMaxListeners()).to.equal(64);
    expect(response.listenerCount('close')).to.equal(1);
    sinon.assert.calledTwice(next);

    response.emit('close');
    response.emit('close');

    expect(response.getMaxListeners()).to.equal(10);
    expect(response.listenerCount('close')).to.equal(0);
  });

  it('keeps a later larger listener budget instead of restoring over it', () => {
    const response = createResponse(10);
    const next = sinon.stub();

    responseListenerBudget({ maxListeners: 64 })({} as Request, response, next);
    response.setMaxListeners(128);
    response.emit('close');

    expect(response.getMaxListeners()).to.equal(128);
  });
});
