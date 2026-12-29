import { createServer, type IncomingMessage } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SessionJournal } from './SessionJournal.ts';
import type { CodeReview } from '../../../../src/modules/code/domain/CodeProfile.js';

async function readBody(request: IncomingMessage) {
  let body = '';
  request.setEncoding('utf8');
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 2048) throw new Error('Too large');
  }
  return JSON.parse(body);
}

interface Preview {
  port: number;
  assets: string;
  journal: SessionJournal;
  id: string;
  owner: string;
  model: string;
  firstCheck: CodeReview;
  rerun: () => Promise<CodeReview>;
}

/** Local, synthetic, single-user proof only. No personal tokens, source mounts or model calls. */
export async function preview(input: Preview) {
  const { port, assets, journal, id, owner, model } = input;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid preview port');
  const { host, origin } = new URL(`http://127.0.0.1:${port}`);
  const root = '/api/v1/code';
  const route = root + '/sessions/' + id;
  const seen = new Set<string>();
  let updatedAt = new Date().toISOString();
  let work: Promise<void> | undefined;
  const snapshot = () => {
    const row = journal.read(owner, id);
    return {
      id,
      title: 'Fix the timezone test',
      repository: 'Calendar',
      branch: 'develop',
      host: 'Local Docker',
      model,
      state: row.state,
      version: row.version,
      updatedAt,
      initial: input.firstCheck,
      review: row.evidence ? JSON.parse(row.evidence) : undefined,
    };
  };
  const server = createServer(async (req, res) => {
    const path = req.url;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const send = (status: number, data: unknown = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    try {
      if (req.headers.host !== host || !path || (req.headers.origin && req.headers.origin !== origin))
        return send(403);
      const serveAsset = async () => {
        const file = path === '/' ? 'index.html' : path.slice(1);
        const data = await readFile(join(assets, file));
        const assetType = path.endsWith('.css') ? 'text/css' : 'text/javascript';
        res.writeHead(200, { 'Content-Type': path === '/' ? 'text/html; charset=utf-8' : assetType });
        res.end(data);
      };
      if (req.method === 'GET' && (path === '/' || /^\/assets\/[\w-]+\.(css|js)$/.test(path))) return await serveAsset();
      if (req.headers['x-code-preview'] !== '1' || req.headers['sec-fetch-site'] === 'cross-site')
        return send(403);
      const serveTask = () => {
        if (path === root + '/capabilities')
          return send(200, {
            enabled: true,
            version: 1,
            canCreate: false,
            canReview: true,
            targets: [{ id: 'calendar', name: 'Calendar', branch: 'develop', host: 'Local Docker' }],
          });
        if (path === root + '/sessions') return send(200, { sessions: [snapshot()] });
        if (path === route) return send(200, snapshot());
        return send(404);
      };
      if (req.method === 'GET') return serveTask();
      if (req.method !== 'POST' || path !== route + '/turns') return send(404);
      const runChecks = async () => {
        if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json')
          return send(403);
        const { requestId, version, prompt } = await readBody(req);
        if (
          prompt !== 'Rerun checks' ||
          typeof requestId !== 'string' ||
          !/^[a-f0-9-]{36}$/.test(requestId) ||
          !Number.isSafeInteger(version)
        )
          return send(400);
        const row = journal.read(owner, id);
        if (
          !seen.has(requestId) &&
          (work || seen.size >= 20 || row.version !== version || row.state !== 'review')
        )
          return send(409);
        const admitted = journal.admit({
          owner,
          chat: row.chat,
          target: row.target,
          requestId,
          prompt,
          followUp: { id, version },
        });
        if (admitted.start) {
          seen.add(requestId);
          work = input
            .rerun()
            .then(
              (review) => {
                journal.settle(admitted.session, review);
              },
              () => {
                journal.settle(admitted.session, 'unknown');
              },
            )
            .finally(() => {
              updatedAt = new Date().toISOString();
              work = undefined;
            });
        }
        send(202, snapshot());
      };
      return await runChecks();
    } catch {
      send(400);
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      console.log('Calendar preview', origin);
      resolve();
    });
  });
  await new Promise<void>((resolve) => {
    const stop = () => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      server.close(() => resolve());
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  await work;
}
