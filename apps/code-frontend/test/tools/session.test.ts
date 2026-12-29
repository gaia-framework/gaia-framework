import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { endpoint, verify } from '../../tools/android-check/session.ts';

const task = { id: 'qa', path: 'public/index.html', layout: 'phone' };
const file = { path: task.path, revision: 'file-1', content: '<p>Storefront</p>' };
const row = { id: task.id, state: 'review', version: 4, targetId: 'local', review: { revision: 'review-1' } };
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const render = (html: string, layout: string) => {
  const png = Buffer.from('89504e470d0a1a0a0000000d494844520000043800000960', 'hex');
  return {
    png,
    info: { layout, width: 1080, height: 2400, api: 37, pngSha256: digest(png), sourceSha256: digest(html) },
  };
};
const get = (path: string) => (path.endsWith('qa') ? row : file);

test('requires a trusted transport and a relative HTML path', async () => {
  assert.equal(endpoint('http://127.0.0.1:3001/api/v1/'), 'http://127.0.0.1:3001/api/v1');
  for (const url of [
    'http://example.test/api/v1',
    'https://user@example.test/api/v1',
    'https://example.test/api/v1?q=x',
  ])
    assert.throws(() => endpoint(url));
  for (const path of ['../index.html', '/index.html', 'a//index.html', 'src/secret.ts'])
    await assert.rejects(verify({ ...task, path }, assert.fail, assert.fail), /relative/);
});

test('binds a capture to two matching authorized reads without persisting the source', async () => {
  const calls: string[] = [];
  const { receipt } = await verify(
    task,
    (path) => {
      calls.push(path);
      return get(path);
    },
    render,
  );
  assert.equal(receipt.revision, row.review.revision);
  assert.equal(receipt.fileRevision, file.revision);
  assert.equal(receipt.sourceSha256, digest(file.content));
  assert.equal(calls.length, 4);
  assert.equal(calls[1], '/code/sessions/qa/file?path=public%2Findex.html');
  assert.ok(!JSON.stringify(receipt).includes(file.content));
});

test('rejects stale reviews, changed files and inconsistent images', async () => {
  for (const change of [
    { ...row, version: 5 },
    { ...file, content: 'different' },
  ]) {
    let complete = false;
    await assert.rejects(
      verify(
        task,
        (path) => {
          const initial = get(path);
          return complete && (initial === row ? 'id' in change : 'path' in change) ? change : initial;
        },
        (...args) => {
          complete = true;
          return render(...args);
        },
      ),
      /changed/,
    );
  }
  await assert.rejects(
    verify(task, get, (...args) => {
      const result = render(...args);
      result.info.height++;
      return result;
    }),
    /integrity/,
  );
});
