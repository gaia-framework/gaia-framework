import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import type { Grant } from '../../../../packages/backend-core/src/modules/code/domain/Session.ts';
import type { Access } from '../../../../packages/backend-core/src/infrastructure/code/browser/targets/Targets.ts';
import { createServer, type IncomingMessage } from 'node:http';
import { DesktopShares } from '../../../../packages/backend-core/src/infrastructure/code/browser/desktop/DesktopShares.ts';
import { chromeSelector } from '../../../../packages/backend-core/src/infrastructure/code/browser/chat/ChatTabs.ts';

const title = 'GAIA Observatory ' + randomBytes(4).toString('hex').toUpperCase();
const heading = 'The moon rises at 8:42 pm';
const page = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center;
    background: radial-gradient(ellipse at 65% 0%, #283a60, #0b1529 72%); color: #edf6ff;
    font: 1.1rem/1.5 system-ui, sans-serif; }
  main { max-width: 38rem; padding: 2rem }
  .moon { width: 5rem; height: 5rem; border-radius: 50%; background: #c5fff0;
    box-shadow: 0 0 4rem #c5fff050; margin-bottom: 2rem }
  strong { color: #9ee8db; letter-spacing: .08em }
  h1 { font-size: clamp(2.3rem, 6vw, 4.5rem); line-height: 1.1; margin: .3em 0 }
  p { max-width: 29rem; color: #c5d2e8 }
</style>
<main>
  <div class="moon" aria-hidden="true"></div>
  <strong>${title}</strong>
  <h1>${heading}</h1>
  <p>This fictional forecast is for the GAIA Code bridge demo. Keep this tab open and return to the terminal for the sharing test.</p>
</main>
</html>`;

async function packet(request: IncomingMessage) {
  const parts = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 512 * 1024) throw new Error('Packet too large.');
    parts.push(chunk);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

// The page is inert. Only the native host can submit signed bridge traffic.
// There is no HTTP operation to request a tab, set a URL or send a command.
export async function startFixture(keyFile: string, signal: AbortSignal) {
  const owner = 'reviewer';
  const host = 'review-demo';
  const task = { id: 'synthetic-task', owner };
  let grant: Grant;
  const shares = new DesktopShares(() => [grant], signal);
  let announcedChat = false;
  const server = createServer({ requestTimeout: 6000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    );
    if (req.headers.host !== address) return res.writeHead(403).end();
    if (req.method === 'GET' && req.url === '/') {
      return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page);
    }
    if (req.method !== 'POST' || req.url !== '/code/browser-bridge') return res.writeHead(404).end();
    if (req.headers.origin || req.headers['content-type'] !== 'application/json') {
      return res.writeHead(403).end();
    }
    try {
      const input = await packet(req);
      const result = await shares.poll(input);
      const { listen, request, sequence, end } = JSON.parse(input.body);
      if (listen && !announcedChat) {
        announcedChat = true;
        console.log('Chat listener connected. Type chat to request the sample by title.');
      }
      if (!listen && !request && !end && sequence === 1) {
        console.log('Toolbar share connected. Type toolbar to read it once.');
      }
      if (JSON.parse(result.body).stop) console.log('Share closed.');
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
    } catch (error) {
      res.writeHead(error instanceof Error && 'status' in error && error.status === 409 ? 409 : 403).end();
    }
  });
  signal.addEventListener(
    'abort',
    () => {
      server.close();
      server.closeAllConnections();
    },
    { once: true },
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const socket = server.address();
  if (!socket || typeof socket === 'string') throw new Error('Demo listener did not start.');
  const { host: address, origin } = new URL(`http://127.0.0.1:${socket.port}`);
  const policy = { keyFile, origins: [origin], allowTaskRequests: true, allowSelectedHttps: false };
  const connection = { id: host, label: 'Sample tab', owner, ...policy };
  grant = {
    id: host,
    name: 'Sample',
    branch: 'main',
    test: '',
    users: [owner],
    interactive: true,
    agentDebug: true,
    browser: { chrome: [connection] },
  };
  // The synthetic fixture exercises only the desktop adapter, which reads
  // the task identity and grant. No repository or persistent task is created.
  const access = { grant, task } as Access;
  const config = { host, endpoint: origin + '/code/browser-bridge', ...policy };

  async function open(mode: string) {
    if (mode === 'toolbar') {
      const [target] = shares.targets(access);
      if (!target) throw new Error('Share the sample tab with the toolbar button first.');
      return target.open({ op: 'read' });
    }
    if (mode !== 'chat') throw new Error('Choose toolbar or chat.');
    const prompt = '@chrome "' + title + '" Read the heading.';
    console.log(prompt);
    const selector = chromeSelector(prompt);
    if (!selector) throw new Error('Sample tab selector is unavailable.');
    return shares.fromChat(access, selector, signal);
  }

  async function read(mode: string) {
    const driver = await open(mode);
    try {
      if (mode === 'chat') driver.control?.('agent');
      const frame = await driver.perform({ op: 'read' });
      // Never echo received text, images or tab metadata into the terminal.
      const lines = frame.page?.split('\n').map((line) => line.trim());
      if (frame.address !== origin || frame.tabs || !lines?.includes(title) || !lines.includes(heading)) {
        throw new Error('Expected exactly one sample page. No content displayed.');
      }
      console.log('Verified ' + mode + ' read of ' + title + ' — ' + heading);
    } finally {
      await driver.close();
    }
  }
  return { config, origin, read };
}
