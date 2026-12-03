import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import sinon from 'sinon';
import { writeVoiceSpoolManifest, type VoiceSpoolManifest } from './VoiceRecordingFinalizer.js';

describe('Atomic voice spool replacement', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  const manifest = {} as VoiceSpoolManifest;

  it('retains the pending manifest while retrying a bounded Windows sharing conflict', async function() {
    if (process.platform !== 'win32')
      this.skip();

    const write = sandbox.stub(fs, 'writeFile').resolves();
    const rename = sandbox.stub(fs, 'rename');
    rename.onCall(0).rejects(Object.assign(new Error('Sharing violation'), { code: 'EPERM' }));
    rename.onCall(1).resolves();

    await writeVoiceSpoolManifest('segment', manifest);

    assert.equal(write.callCount, 1);
    assert.equal(rename.callCount, 2);
    assert.deepEqual(rename.firstCall.args, rename.secondCall.args);
  });

  it('does not hide a permanent write failure or remove the previous manifest', async () => {
    sandbox.stub(fs, 'writeFile').resolves();
    const error = Object.assign(new Error('Disk error'), { code: 'EIO' });
    const rename = sandbox.stub(fs, 'rename').rejects(error);
    const remove = sandbox.stub(fs, 'rm');

    await assert.rejects(writeVoiceSpoolManifest('segment', manifest), error);
    assert.equal(rename.callCount, 1);
    assert.equal(remove.callCount, 0);
  });

  it('reports a persistent sharing conflict after the bounded attempts', async function() {
    if (process.platform !== 'win32')
      this.skip();

    sandbox.stub(fs, 'writeFile').resolves();
    const error = Object.assign(new Error('Still locked'), { code: 'EPERM' });
    const rename = sandbox.stub(fs, 'rename').rejects(error);

    await assert.rejects(writeVoiceSpoolManifest('segment', manifest), error);
    assert.equal(rename.callCount, 4);
  });
});
