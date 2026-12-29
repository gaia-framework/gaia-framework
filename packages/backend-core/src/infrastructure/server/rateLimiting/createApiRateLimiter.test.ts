import assert from 'node:assert/strict';
import express from 'express';
import { MemoryStore } from 'express-rate-limit';
import request from 'supertest';
import sinon from 'sinon';
import { createApiRateLimiter } from './createApiRateLimiter.js';

function fixture(store = new MemoryStore()) {
  const app = express();
  const warn = sinon.spy();
  app.use(createApiRateLimiter({ create: () => store }, { warn }));
  app.post('/frame', (_req, res) => {
    res.locals.acceptedCodeAudioFrame = true;
    res.sendStatus(200);
  });
  app.post('/failed', (_req, res) => {
    res.locals.acceptedCodeAudioFrame = true;
    res.sendStatus(500);
  });
  app.post('/unpaired', (_req, res) => res.sendStatus(403));
  app.post('/ordinary', (_req, res) => res.sendStatus(200));

  return { api: request(app), store, warn };
}

describe('Global API accounting for Code calls', () => {
  it('credits accepted audio frames and retains the shared limit for other requests', async () => {
    const { api, store, warn } = fixture();
    try {
      await api.post('/frame').expect(200).expect('X-RateLimit-Remaining', '999');
      await api.post('/frame').expect(200).expect('X-RateLimit-Remaining', '999');
      await api.post('/ordinary').expect('X-RateLimit-Remaining', '999');
      await api.post('/unpaired').expect(403).expect('X-RateLimit-Remaining', '998');
      await api.post('/failed').expect(500).expect('X-RateLimit-Remaining', '997');
      await api.post('/frame').expect(200).expect('X-RateLimit-Remaining', '996');
      await api.post('/ordinary').expect(200).expect('X-RateLimit-Remaining', '996');
      assert.equal(warn.callCount, 0);
    } finally {
      store.shutdown();
    }
  });

  it('contains a late accounting failure after delivering audio', async () => {
    const store = new MemoryStore();
    sinon.stub(store, 'decrement').rejects(new Error('Store disconnected'));
    const { api, warn } = fixture(store);
    try {
      await api.post('/frame').expect(200);
      await api.post('/ordinary').expect('X-RateLimit-Remaining', '998');
      assert.equal(warn.callCount, 1);
    } finally {
      store.shutdown();
    }
  });
});
