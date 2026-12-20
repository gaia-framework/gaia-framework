import { strict as assert } from 'node:assert';
import { FileState, MediaProcessing, type Content, type Files } from '@google/genai';
import sinon from 'sinon';
import { GoogleVideoFiles } from './GoogleVideoFiles.js';
import { getGoogleModelProfile } from '../GoogleConfig.js';

describe('Google video files', () => {
  const profile = getGoogleModelProfile('gemini-3.8-flash')!;
  const clip: Content[] = [{ role: 'user', parts: [{ inlineData: {
    displayName: 'gaia-media-id', mimeType: 'video/mp4', data: 'AQID',
  } }] }];
  const ready = (id: number) => ({ name: `files/${id}`, uri: `https://example.test/files/${id}`,
    state: FileState.ACTIVE, expirationTime: new Date(Date.now() + 3600_000).toISOString() });

  it('coalesces uploads, selects processing per model and keeps the input history portable', async () => {
    const upload = sinon.stub().resolves(ready(1));
    const get = sinon.stub().resolves(ready(1));
    const files = new GoogleVideoFiles({ upload, get } as unknown as Files, 'config-a');
    const other = getGoogleModelProfile('gemini-3.1-flash-lite')!;

    const helium = getGoogleModelProfile('gemini-helium')!;
    const [a, b, automatic] = await Promise.all([
      files.prepare(clip, profile),
      files.prepare(clip, other),
      files.prepare(clip, helium),
    ]);

    assert.equal(a[0].parts?.[0].mediaProcessing, MediaProcessing.AGENTIC);
    assert.equal(b[0].parts?.[0].mediaProcessing, MediaProcessing.STATIC);
    assert.deepEqual(automatic[0].parts?.[0], { fileData: a[0].parts?.[0].fileData });
    assert.deepEqual(a[0].parts?.[0].fileData, b[0].parts?.[0].fileData);
    assert.equal(upload.callCount, 1);

    await files.prepare(clip, profile);

    assert.equal(upload.callCount, 1);
    assert.equal(clip[0].parts?.[0].inlineData?.data, 'AQID');
    assert.equal(clip[0].parts?.[0].fileData, undefined);
  });

  it('re-uploads an expired reference without asking Google to validate it', async () => {
    const now = sinon.stub(Date, 'now').callThrough();

    try {
      const epoch = Date.now();
      const upload = sinon.stub().onFirstCall().resolves(ready(1)).onSecondCall().resolves({
        ...ready(2), expirationTime: new Date(epoch + 3 * 3600_000).toISOString(),
      });
      const get = sinon.stub();
      const files = new GoogleVideoFiles({ upload, get } as unknown as Files, 'config-a');

      await files.prepare(clip, profile);
      now.returns(epoch + 2 * 3600_000);

      const [next] = await files.prepare(clip, profile);

      assert.equal(next.parts?.[0].fileData?.fileUri, ready(2).uri);
      assert.equal(upload.callCount, 2);
      assert.equal(get.callCount, 0);
    } finally {
      now.restore();
    }
  });

  it('cancels a waiter promptly without interrupting the active upload', async () => {
    let finish!: () => void;
    const upload = sinon.stub().returns(new Promise(resolve => { finish = () => resolve(ready(1)); }));
    const files = new GoogleVideoFiles({ upload } as unknown as Files, 'config-a');
    const controller = new AbortController();
    const owner = files.prepare(clip, profile);
    const waiter = files.prepare(clip, profile, controller.signal);
    controller.abort();

    await assert.rejects(waiter, { name: 'AbortError' });
    finish();

    await owner;

    assert.equal(upload.callCount, 1);
  });

  it('retries a rejected request only when the provider file disappeared before inference', async () => {
    const missing = Object.assign(new Error('File no longer exists'), { status: 404 });
    const get = sinon.stub().onFirstCall().rejects(missing).onSecondCall().resolves(ready(2)).onThirdCall().resolves(ready(2));
    const upload = sinon.stub().onFirstCall().resolves(ready(1)).onSecondCall().resolves(ready(2));
    const files = new GoogleVideoFiles({ upload, get } as unknown as Files, 'config-a');
    const send = sinon.stub().onFirstCall().rejects(missing).onSecondCall().resolves('ok');

    assert.equal(await files.dispatch(clip, profile, undefined, send), 'ok');
    assert.equal(send.secondCall.args[0][0].parts[0].fileData.fileUri, ready(2).uri);

    const denied = sinon.stub().rejects(Object.assign(new Error('model access denied'), { status: 403 }));

    await assert.rejects(files.dispatch(clip, profile, undefined, denied), /model access denied/);
    assert.equal(denied.callCount, 1);
    assert.equal(upload.callCount, 2);
  });

  it('refreshes a removed file and propagates transient errors without duplicate uploads', async () => {
    const upload = sinon.stub();
    upload.onFirstCall().resolves(ready(1));
    upload.onSecondCall().resolves(ready(2));
    const get = sinon.stub();
    get.onFirstCall().rejects(Object.assign(new Error('missing'), { status: 404 }));
    get.onSecondCall().rejects(Object.assign(new Error('busy'), { status: 503 }));
    const files = new GoogleVideoFiles({ upload, get } as unknown as Files, 'config-a');

    await files.prepare(clip, profile);

    assert.equal((await files.prepare(clip, profile))[0].parts?.[0].fileData?.fileUri, ready(2).uri);

    await assert.rejects(files.prepare(clip, profile), /busy/);
    assert.equal(upload.callCount, 2);
  });

  it('rejects cancellation, a failed upload and a model with unknown video capability', async () => {
    const upload = sinon.stub().resolves({ ...ready(1), state: FileState.FAILED });
    const files = new GoogleVideoFiles({ upload } as unknown as Files, 'config-a');

    await assert.rejects(files.prepare(clip, profile, AbortSignal.abort()));
    await assert.rejects(files.prepare(clip, getGoogleModelProfile('gemini-nano-banana-2.1')!), /cannot inspect/);
    assert.equal(upload.callCount, 0);

    await assert.rejects(files.prepare(clip, profile), /could not prepare/);
  });
});
