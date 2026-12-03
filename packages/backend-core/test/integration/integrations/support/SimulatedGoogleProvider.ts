import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

/** A separate loopback provider; accepting a send here never sends real email. */
export async function startSimulatedGoogleProvider() {
  const accountId = 'synthetic-google-account';
  const email = 'google-recovery@example.test';
  const accessToken = randomBytes(32).toString('base64url');
  const refreshToken = randomBytes(32).toString('base64url');
  const codes = new Map<string, { challenge: string; scopes: string[] }>();
  let scopes: string[] = [];
  let acceptedSends = 0;
  let readRequests = 0;
  let revocations = 0;
  let loseAcknowledgement = false;

  const server = createServer((request, response) => {
    void handle(request, response).catch(() => {
      response.writeHead(500).end();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();

  assert(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;

  function json(response: ServerResponse, value: unknown) {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(value));
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url!, base);

    if (url.pathname === '/authorize') {
      const code = randomBytes(24).toString('base64url');
      codes.set(code, {
        challenge: url.searchParams.get('code_challenge')!,
        scopes: url.searchParams.get('scope')!.split(' '),
      });
      const callback = new URL(url.searchParams.get('redirect_uri')!);

      assert.equal(callback.hostname, '127.0.0.1');
      callback.searchParams.set('state', url.searchParams.get('state')!);
      callback.searchParams.set('code', code);
      response.writeHead(302, { Location: callback.toString() }).end();

      return;
    }

    if (url.pathname === '/token') {
      const input = JSON.parse(await body(request)) as { code?: string; verifier?: string; refreshToken?: string };

      if (input.refreshToken !== refreshToken) {
        const authorization = codes.get(input.code!);
        codes.delete(input.code!);

        if (!authorization || createHash('sha256').update(input.verifier!).digest('base64url') !== authorization.challenge) {
          response.writeHead(400).end();

          return;
        }

        scopes = authorization.scopes;
      }

      json(response, { accessToken, refreshToken, scopes });

      return;
    }

    if (url.pathname === '/revoke') {
      const input = JSON.parse(await body(request)) as { token: string };

      assert([accessToken, refreshToken].includes(input.token));
      revocations++;
      json(response, { revoked: true });

      return;
    }

    if (request.headers.authorization !== `Bearer ${accessToken}`) {
      response.writeHead(401).end();

      return;
    }

    if (url.pathname === '/identity') {
      json(response, { sub: accountId, email });

      return;
    }

    if (url.pathname === '/gmail/messages/send' && request.method === 'POST') {
      const input = JSON.parse(await body(request)) as { raw?: string };

      assert(typeof input.raw === 'string' && input.raw.length > 0);
      acceptedSends++;

      if (loseAcknowledgement) {
        loseAcknowledgement = false;
        request.socket.destroy();

        return;
      }

      json(response, { id: `simulated-message-${acceptedSends}`, threadId: 'simulated-thread' });

      return;
    }

    if (url.pathname === '/gmail/messages') {
      readRequests++;
      json(response, { messages: [], resultSizeEstimate: 0 });

      return;
    }

    response.writeHead(404).end();
  }

  return {
    base,
    accountId,
    email,
    loseNextSendAcknowledgement: () => { loseAcknowledgement = true; },
    statistics: () => ({ acceptedSends, readRequests, revocations }),
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  };
}

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let length = 0;

  for await (const chunk of request) {
    const bytes = Buffer.from(chunk);
    length += bytes.length;

    assert(length <= 64_000, 'Synthetic provider request exceeds fixture bound');
    chunks.push(bytes);
  }

  return Buffer.concat(chunks).toString('utf8');
}
