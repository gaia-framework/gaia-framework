import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitRangeBytes } from '@gaia-framework/action-executor-core/checkout';
import { Ajv2020 } from 'ajv/dist/2020.js';
import express from 'express';
import request from 'supertest';
import { createGaiaOpenApiDocument } from '../../../../src/infrastructure/api/openapi/createGaiaOpenApiDocument.js';
import { GitTransfers } from '../../../../src/infrastructure/code/workspace/GitTransfers.js';

const prefix = '/custom/code/git-transfer/';
const chunkType = 'application/octet-stream';
const cache = 'no-store, no-transform';
const bytes = Buffer.concat([Buffer.alloc(gitRangeBytes), Buffer.from('PACK')]);
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const pack = { size: bytes.length, digest: digest(bytes) };

// Sign the documented wire format independently of the production encoder.
function sign(key: Buffer, id: string, method: 'GET' | 'PUT', sequence: string, start = gitRangeBytes) {
  const end = Math.min(start + gitRangeBytes, pack.size) - 1;
  const chunk = method === 'GET' ? '' : digest(bytes.subarray(start, end + 1));
  const message = JSON.stringify(['gaia-code-git-v1', id, method, start, pack.size, pack.digest, chunk, sequence]);
  const headers: Record<string, string> = {
    'X-GAIA-Size': String(pack.size),
    'X-GAIA-SHA256': pack.digest,
    'X-GAIA-Sequence': sequence,
    'X-GAIA-Signature': createHmac('sha256', key).update(message).digest('hex'),
  };
  if (method === 'GET') return { ...headers, Range: 'bytes=' + start + '-' + end };
  return { ...headers, 'Content-Type': chunkType, 'Content-Range': 'bytes ' + start + '-' + end + '/' + pack.size,
    'X-GAIA-Chunk-SHA256': chunk };
}

describe('Code Git pack HTTP contract', () => {
  const document = createGaiaOpenApiDocument({ apiBasePath: '/custom' });
  const operations = document.paths?.[prefix + '{id}'];
  const ajv = new Ajv2020({ strict: false });
  ajv.addSchema(document, 'api');
  const denied = (method: 'get' | 'put') => (response: request.Response) => {
    const schema = 'api#/paths/~1custom~1code~1git-transfer~1{id}/' + method +
      '/responses/403/content/application~1json/schema';
    assert(ajv.validate(schema, response.body));
    assert.deepEqual(response.body, { error: 'Git transfer unavailable.' });
    assert.equal(response.headers['cache-control'], cache);
  };

  it('requires a grant signature on both operations and describes raw binary ranges and empty acknowledgments', () => {
    assert.deepEqual(operations?.get?.security, [{ codeGitSignature: [] }]);
    assert.deepEqual(operations?.put?.security, [{ codeGitSignature: [] }]);
    const signature = document.components?.securitySchemes?.codeGitSignature;
    assert(signature && !('$ref' in signature) && signature.type === 'apiKey');
    assert.equal(signature.in, 'header');
    assert.equal(signature.name, 'X-GAIA-Signature');
    const read = operations?.get?.responses?.['206'];
    assert(read && !('$ref' in read));
    assert(read.headers?.['Content-Range'] && read.headers['Content-Length']);
    const write = operations?.put?.requestBody;
    assert(write && !('$ref' in write) && write.required);
    for (const media of [write.content[chunkType], read.content?.[chunkType]]) {
      assert.deepEqual(media?.schema, { type: 'string', format: 'binary' });
      assert.equal(media?.example, bytes.subarray(gitRangeBytes).toString());
    }
    const ack = operations?.put?.responses?.['204'];
    assert(ack && !('$ref' in ack) && !ack.content);
    assert.deepEqual(Object.keys(operations?.put?.responses ?? {}), ['204', '403', '429', '503']);
    assert.deepEqual(Object.keys(operations?.get?.responses ?? {}), ['206', '403', '429', '503']);
  });

  it('returns the exact signed range and rejects unsigned, malformed, replayed, revoked and closed reads', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-download-'));
    const path = join(directory, 'sample.pack');
    const key = randomBytes(32);
    const transfers = new GitTransfers();
    const app = express().get(prefix + ':id', transfers.handle);
    let active = true;
    let lastId = '';
    try {
      await writeFile(path, bytes);
      await transfers.exchange(path, 'pull', {
        key,
        authorize() { if (!active) throw new Error('Revoked'); },
        async start(id, manifest) {
          lastId = id;
          assert.deepEqual(manifest, pack);
          const read = () => request(app).get(prefix + id);
          const headers = sign(key, id, 'GET', '1');
          await read().expect(403).expect(denied('get'));
          await read().set(sign(randomBytes(32), id, 'GET', '1')).expect(403).expect(denied('get'));
          await read().set(sign(key, id, 'GET', '1e2')).expect(403).expect(denied('get'));
          await read().set(headers).set('Range', 'bytes=0-3').expect(403).expect(denied('get'));
          const response = await read().set(headers).expect(206).expect('Cache-Control', cache)
            .expect('Content-Type', chunkType).expect('Content-Length', '4')
            .expect('Content-Range', 'bytes 524288-524291/524292');
          assert.deepEqual(response.body, bytes.subarray(gitRangeBytes));
          await read().set(headers).expect(403).expect(denied('get'));
          await read().set(sign(key, id, 'GET', '2')).expect(206);
          active = false;
          await read().set(sign(key, id, 'GET', '3')).expect(403).expect(denied('get'));
          active = true;
          return pack;
        },
      });
      await request(app).get(prefix + lastId).set(sign(key, lastId, 'GET', '4')).expect(403).expect(denied('get'));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  for (const parsed of [false, true]) {
    it('validates, reorders and acknowledges ' + (parsed ? 'buffered' : 'streamed') + ' PUT ranges', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'gaia-upload-'));
      const path = join(directory, 'sample.pack');
      const key = randomBytes(32);
      const transfers = new GitTransfers();
      const app = express();
      if (parsed) app.use(express.raw({ type: chunkType, limit: gitRangeBytes }));
      app.put(prefix + ':id', transfers.handle);
      try {
        await transfers.exchange(path, 'push', {
          key,
          authorize() {},
          async start(id) {
            const send = (sequence: string, start = gitRangeBytes) =>
              request(app).put(prefix + id).set(sign(key, id, 'PUT', sequence, start));
            const tail = bytes.subarray(gitRangeBytes);
            await send('1').send(Buffer.from('oops')).expect(403).expect(denied('put'));
            await send('2').send(Buffer.from('bad size')).expect(403).expect(denied('put'));
            const ack = await send('3').send(tail).expect(204).expect('Cache-Control', cache);
            assert.equal(ack.text, '');
            await send('3').send(tail).expect(403).expect(denied('put'));
            await send('4').send(tail).expect(204);
            await send('5', 0).send(bytes.subarray(0, gitRangeBytes)).expect(204);
            return pack;
          },
        });
        assert.deepEqual(await readFile(path), bytes);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });
  }
});
