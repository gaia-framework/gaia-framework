import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';

// The UI fixture may exercise only memory APIs on the disposable owner. Its token stays off the simulator.
export async function withAppleMemorySimulator(
  base: string, token: string, clip: string, verify: (port: number) => Promise<void>,
) {
  assert.equal(new URL(base).hostname, '127.0.0.1');
  const wav = await readFile(clip);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  let pcm: Buffer | undefined, validFormat = false;
  for (let offset = 12; offset + 8 <= wav.length;) {
    const length = wav.readUInt32LE(offset + 4), start = offset + 8;
    assert(start + length <= wav.length);
    const name = wav.toString('ascii', offset, offset + 4);
    if (name === 'fmt ') validFormat = length >= 16 && wav.readUInt16LE(start) === 1 &&
      wav.readUInt16LE(start + 2) === 1 && wav.readUInt32LE(start + 4) === 24000 && wav.readUInt16LE(start + 14) === 16;
    if (name === 'data') pcm = wav.subarray(start, start + length);
    offset = start + length + length % 2;
  }
  assert(validFormat && pcm?.length && pcm.length % 2 === 0, 'Expected a mono 24 kHz PCM16 confirmation from the voice-save test');
  await withMemoryClientRelay(base,token,verify,pcm);
}
export async function withMemoryClientRelay(base:string,token:string,verify:(port:number)=>Promise<void>,audio?:Buffer) {
  assert.equal(new URL(base).hostname,'127.0.0.1');
  async function readBody(req: IncomingMessage) {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const part of req) {
      size += part.length;
      assert(size <= 8192);
      parts.push(part);
    }
    return Buffer.concat(parts).toString('utf8');
  }
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (audio && url.pathname === '/fixture/confirmation.pcm' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(audio);
        return;
      }
      const allowed = req.method === 'GET' && url.pathname === '/api/v1/projects' ||
        (req.method === 'GET' || req.method === 'PATCH') && url.pathname === '/api/v1/conversations/recall/preferences' ||
        req.method === 'POST' && url.pathname === '/api/v1/memories/organize' ||
        req.method === 'GET' && /^\/api\/v1\/memories(?:\/(?:learned|learning|chat-default))?$/.test(url.pathname) ||
        req.method === 'PUT' && /^\/api\/v1\/memories\/(?:learning|chat-default)$/.test(url.pathname) ||
        req.method === 'PATCH' && /^\/api\/v1\/memories\/learned\/[\da-f-]{36}$/i.test(url.pathname);
      if (!allowed || req.headers.authorization !== 'Bearer simulator-fixture') {
        res.writeHead(403).end();
        return;
      }
      const upstream = await fetch(base + url.pathname + url.search, {
        method: req.method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: req.method === 'GET' ? undefined : await readBody(req), redirect: 'error',
      });
      console.info('Local memory fixture', req.method, url.pathname.replace(/[\da-f-]{36}$/i, ':id'), upstream.status);
      res.writeHead(upstream.status, { 'content-type': 'application/json' }).end(Buffer.from(await upstream.arrayBuffer()));
    } catch {
      res.writeHead(502).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert(address && typeof address === 'object');
    await verify(address.port);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}
