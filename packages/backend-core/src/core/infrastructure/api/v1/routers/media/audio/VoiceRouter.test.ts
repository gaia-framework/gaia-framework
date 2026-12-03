import { expect } from 'chai';
import express, { type Request, type Response, type NextFunction } from 'express';
import sinon from 'sinon';
import request from 'supertest';
import { ConfigService } from '@gaia-framework/config';
import { VoiceController } from '../../../controllers/media/VoiceController.js';
import type { AuthMiddleware } from '../../../middleware/AuthMiddleware.js';
import { VoiceRouter } from './VoiceRouter.js';
import { request as httpRequest } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

describe('VoiceRouter bounded multipart upload', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function createApp({ fileSize = 8, files = 2, total = 12, enabled = true, authorized = true } = {}) {
    const config = sandbox.createStubInstance(ConfigService);
    config.getBoolean.withArgs('ai.speech.enableVoiceCloning').returns(enabled);
    config.getOptionalNumber.withArgs('ai.speech.cloning.maxFileBytes').returns(fileSize);
    config.getOptionalNumber.withArgs('ai.speech.cloning.maxFiles').returns(files);
    config.getOptionalNumber.withArgs('ai.speech.cloning.maxTotalBytes').returns(total);
    const controller = sandbox.createStubInstance(VoiceController);
    controller.cloneVoice.callsFake(async (req, res) => {
      res.json({ fields: req.body, files: (req.files as Express.Multer.File[]).map(file => ({
        name: file.originalname, type: file.mimetype, text: file.buffer.toString(), size: file.size,
      })) });
    });
    controller.list.callsFake(async (_req, res) => { res.json({ voices: [] }); });
    const auth = { authenticate: async (_req: Request, res: Response, next: NextFunction) => {
      if (authorized) next(); else res.status(401).json({ error: 'Unauthorized' });
    } } as AuthMiddleware;
    const app = express();
    app.use('/voice', new VoiceRouter(controller, auth, config).router);
    return { app, controller };
  }

  it('preserves all fields, sample bytes, filenames and types at exact file and combined limits', async () => {
    const { app } = createApp();
    const response = await request(app).post('/voice/clone')
      .field('name', 'My voice').field('description', 'My sample')
      .field('labels', '{"accent":"local"}').field('provider', 'elevenlabs')
      .attach('files', Buffer.from('12345678'), { filename: 'one.wav', contentType: 'audio/wav' })
      .attach('files', Buffer.from('abcd'), { filename: 'two.mp3', contentType: 'audio/mpeg' }).expect(200);
    expect(response.body.fields).to.deep.equal({ name: 'My voice', description: 'My sample', labels: '{"accent":"local"}', provider: 'elevenlabs' });
    expect(response.body.files).to.deep.equal([
      { name: 'one.wav', type: 'audio/wav', text: '12345678', size: 8 },
      { name: 'two.mp3', type: 'audio/mpeg', text: 'abcd', size: 4 },
    ]);
  });

  it('rejects a file one byte over its limit before calling the controller', async () => {
    const { app, controller } = createApp();
    const response = await request(app).post('/voice/clone').attach('files', Buffer.alloc(9), 'sample.wav').expect(413);
    expect(response.body.code).to.equal('voice_upload_too_large');
    expect(controller.cloneVoice.called).to.equal(false);
  });

  it('rejects combined samples one byte over the budget even when each file is permitted', async () => {
    const { app, controller } = createApp();
    await request(app).post('/voice/clone')
      .attach('files', Buffer.alloc(8), 'one.wav').attach('files', Buffer.alloc(5), 'two.wav').expect(413);
    expect(controller.cloneVoice.called).to.equal(false);
  });

  it('rejects excess files', async () => {
    const { app, controller } = createApp();
    await request(app).post('/voice/clone').attach('files', Buffer.from('a'), 'one.wav')
      .attach('files', Buffer.from('b'), 'two.wav').attach('files', Buffer.from('c'), 'three.wav').expect(413);
    expect(controller.cloneVoice.called).to.equal(false);
  });

  it('honors larger configured limits and keeps independent budgets for concurrent requests', async () => {
    const { app, controller } = createApp({ fileSize: 64, total: 64 });
    await Promise.all(Array.from({ length: 4 }, () => request(app).post('/voice/clone')
      .attach('files', Buffer.alloc(64), 'sample.wav').expect(200)));
    expect(controller.cloneVoice.callCount).to.equal(4);
  });

  it('keeps the personal-voice API ceilings when deployment settings exceed them', async () => {
    const { app, controller } = createApp({ files: 10, fileSize: 20_000_000, total: 100_000_000 });
    const fourSamples = request(app).post('/voice/clone');
    for (const name of ['one', 'two', 'three', 'four']) {
      fourSamples.attach('files', Buffer.from(name), name + '.wav');
    }
    await fourSamples.expect(400);
    await request(app).post('/voice/clone').attach('files', Buffer.alloc(10 * 1024 * 1024 + 1), 'sample.wav').expect(413);
    expect(controller.cloneVoice.called).to.equal(false);
  });

  it('releases a failed request budget so a later valid upload succeeds', async () => {
    const { app } = createApp();
    await request(app).post('/voice/clone').attach('files', Buffer.alloc(9), 'large.wav').expect(413);
    await request(app).post('/voice/clone').attach('files', Buffer.alloc(8), 'valid.wav').expect(200);
  });

  it('rejects disabled cloning before parsing malformed multipart data', async () => {
    const { app, controller } = createApp({ enabled: false });
    await request(app).post('/voice/clone').set('Content-Type', 'multipart/form-data').send('malformed').expect(503);
    expect(controller.cloneVoice.called).to.equal(false);
    await request(app).get('/voice').expect(200);
  });

  it('authenticates before processing uploads or exposing feature availability', async () => {
    const { app, controller } = createApp({ authorized: false, enabled: false });
    await request(app).post('/voice/clone').set('Content-Type', 'multipart/form-data').send('malformed').expect(401);
    expect(controller.cloneVoice.called).to.equal(false);
  });

  it('returns a bounded error for malformed or unexpected files', async () => {
    const { app, controller } = createApp();
    await request(app).post('/voice/clone').set('Content-Type', 'multipart/form-data').send('malformed').expect(400);
    await request(app).post('/voice/clone').attach('wrong', Buffer.from('a'), 'one.wav').expect(400);
    expect(controller.cloneVoice.called).to.equal(false);
  });

  it('bounds text field count and size as well as files', async () => {
    const { app, controller } = createApp();
    await request(app).post('/voice/clone').field('description', 'x'.repeat(16_385)).expect(400);
    await request(app).post('/voice/clone').field('a', '1').field('b', '2')
      .field('c', '3').field('d', '4').field('e', '5').field('f', '6').expect(400);
    expect(controller.cloneVoice.called).to.equal(false);
  });

  it('enforces the combined limit on chunked HTTP uploads without Content-Length', async () => {
    const { app, controller } = createApp({ fileSize: 64, total: 12 });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const response = await new Promise<{ status?: number; body: string }>((resolve, reject) => {
        const upload = httpRequest({ host: '127.0.0.1', port: (server.address() as AddressInfo).port,
          path: '/voice/clone', method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=sample' } }, res => {
          let body = '';
          res.on('data', chunk => { body += chunk.toString(); });
          res.on('end', () => resolve({ status: res.statusCode, body }));
        });
        upload.on('error', reject);
        upload.write('--sample\r\nContent-Disposition: form-data; name="files"; filename="sample.wav"\r\nContent-Type: audio/wav\r\n\r\n');
        upload.write('12345678');
        upload.end('abcde\r\n--sample--\r\n');
      });
      expect(response.status).to.equal(413);
      expect(JSON.parse(response.body).code).to.equal('voice_upload_too_large');
      expect(controller.cloneVoice.called).to.equal(false);
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('survives a client disconnect during a partial sample and accepts the next request', async () => {
    const { app, controller } = createApp();
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const incoming = once(server, 'request');
      const upload = httpRequest({ host: '127.0.0.1', port: (server.address() as AddressInfo).port,
        path: '/voice/clone', method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=sample' } });
      upload.on('error', () => { /* Expected socket cancellation. */ });
      upload.write('--sample\r\nContent-Disposition: form-data; name="files"; filename="sample.wav"\r\n\r\n123');
      const [req] = await incoming;
      const aborted = new Promise<void>(resolve => req.once('aborted', resolve));
      upload.destroy();
      await aborted;
      await request(server).post('/voice/clone').attach('files', Buffer.from('valid'), 'sample.wav').expect(200);
      expect(controller.cloneVoice.calledOnce).to.equal(true);
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
});
