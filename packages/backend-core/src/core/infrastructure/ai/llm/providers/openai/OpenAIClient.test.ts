import assert from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import OpenAI from 'openai';
import { OpenAIClient } from './OpenAIClient.js';

async function withServer(handler: RequestListener, test: (baseURL: string) => Promise<void>) {
  const server = createServer(handler);

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));

  const address = server.address();

  assert(address && typeof address !== 'string');

  try {
    await test(`http://127.0.0.1:${address.port}/v1`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

const incompleteError: RequestListener = (request, response) => {
  request.resume();
  response.writeHead(400, { 'content-type': 'application/json' });
  response.write('{"error":');

  const heartbeat = setInterval(() => response.write(' '), 10);

  response.once('close', () => clearInterval(heartbeat));
};

async function within<T>(promise: PromiseLike<T>, milliseconds = 600): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('SDK request exceeded its per-attempt body deadline')), milliseconds);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

function respond(response: Parameters<RequestListener>[1], status: number, body: unknown) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

describe('OpenAIClient terminal error bodies (native loopback)', () => {
  it('retains the first timeout when transport abort synchronously cancels the caller', async () => {
    const caller = new AbortController();
    const client = new OpenAIClient({
      apiKey: 'offline-test', timeout: 20, maxRetries: 0,
      fetch: async (_url, init) => {
        init?.signal?.addEventListener('abort', () => caller.abort(), { once: true });

        return new Response(new ReadableStream({ start() { /* intentionally pending custom body */ } }), { status: 400 });
      },
    });

    await assert.rejects(within(client.responses.create({ model: 'test', input: 'test' }, { signal: caller.signal })), OpenAI.APIConnectionTimeoutError);
    assert.equal(caller.signal.aborted, true);
  });

  it('adopts synchronous text failures without an orphan rejection after cancellation', async () => {
    const caller = new AbortController();
    const unhandled: unknown[] = [];
    const observe = (error: unknown) => { unhandled.push(error); };

    process.on('unhandledRejection', observe);

    try {
      const client = new OpenAIClient({
        apiKey: 'offline-test', timeout: 100, maxRetries: 0,
        fetch: async () => {
          const response = new Response('error', { status: 400 });

          Object.defineProperty(response, 'text', { value: () => { throw new Error('synchronous custom read failure'); }, configurable: true });
          caller.abort();

          return response;
        },
      });

      await assert.rejects(within(client.responses.create({ model: 'test', input: 'test' }, { signal: caller.signal })), OpenAI.APIUserAbortError);
      await delay(10);

      assert.deepEqual(unhandled, []);
    } finally {
      process.removeListener('unhandledRejection', observe);
    }
  });

  it('bounds a trickling terminal 400 body without caller cancellation', async () => {
    await withServer(incompleteError, async baseURL => {
      const client = new OpenAIClient({ apiKey: 'offline-test', baseURL, timeout: 100, maxRetries: 0 });

      await assert.rejects(within(client.responses.create({ model: 'test', input: 'test' })), OpenAI.APIConnectionTimeoutError);
    });
  });

  it('charges header latency against the same error-body attempt deadline', async () => {
    await withServer((request, response) => {
      request.resume();

      const headers = setTimeout(() => {
        response.writeHead(400, { 'content-type': 'application/json' });
        response.write('{"error":');
      }, 70);
      const body = setTimeout(() => response.end('{"message":"too late"}}'), 180);

      response.once('close', () => {
        clearTimeout(headers);
        clearTimeout(body);
      });
    }, async baseURL => {
      const client = new OpenAIClient({ apiKey: 'offline-test', baseURL, timeout: 130, maxRetries: 0 });

      await assert.rejects(within(client.responses.create({ model: 'test', input: 'test' })), OpenAI.APIConnectionTimeoutError);
    });
  });

  it('bounds the final 500 body after exactly the SDK retry count', async () => {
    let requests = 0;

    await withServer((request, response) => {
      requests++;
      request.resume();
      response.writeHead(500, { 'content-type': 'application/json', 'retry-after': '0.01' });
      response.write('{"error":');

      const heartbeat = setInterval(() => response.write(' '), 10);

      response.once('close', () => clearInterval(heartbeat));
    }, async baseURL => {
      const client = new OpenAIClient({ apiKey: 'offline-test', baseURL, timeout: 100, maxRetries: 2 });

      await assert.rejects(within(client.responses.create({ model: 'test', input: 'test' })), OpenAI.APIConnectionTimeoutError);
      assert.equal(requests, 3);
    });
  });

  it('preserves SDK backoff longer than one attempt timeout', async () => {
    let requests = 0;

    await withServer((request, response) => {
      request.resume();

      if (++requests === 1) {
        response.writeHead(500, { 'retry-after': '0.2' });
        response.end('retry');
      } else {
        respond(response, 200, { id: 'retried', output: [] });
      }
    }, async baseURL => {
      const client = new OpenAIClient({ apiKey: 'offline-test', baseURL, timeout: 100, maxRetries: 1 });
      const started = performance.now();
      const result = await within(client.responses.create({ model: 'test', input: 'test' }));

      assert.equal(result.id, 'retried');
      assert.equal(requests, 2);
      assert(performance.now() - started >= 180);
    });
  });

  it('keeps a complete ordinary 400 status and body without adding retries', async () => {
    let requests = 0;

    await withServer((request, response) => {
      requests++;
      request.resume();
      respond(response, 400, { error: { message: 'invalid request', code: 'fixture_code' } });
    }, async baseURL => {
      const client = new OpenAIClient({ apiKey: 'offline-test', baseURL, timeout: 100, maxRetries: 2 });

      await assert.rejects(within(client.responses.create({ model: 'test', input: 'test' })), error =>
        error instanceof OpenAI.BadRequestError && error.status === 400 && error.code === 'fixture_code' && error.message.includes('invalid request'));
      assert.equal(requests, 1);
    });
  });

  it('preserves caller cancellation while a terminal error body is pending', async () => {
    await withServer(incompleteError, async baseURL => {
      const client = new OpenAIClient({ apiKey: 'offline-test', baseURL, timeout: 500, maxRetries: 2 });
      const controller = new AbortController();
      const request = client.responses.create({ model: 'test', input: 'test' }, { signal: controller.signal });
      const observation = assert.rejects(within(request), OpenAI.APIUserAbortError);

      await delay(40);
      controller.abort();
      await observation;
    });
  });

  it('keeps simultaneous timeout, cancellation and ordinary HTTP errors isolated', async () => {
    await withServer((request, response) => {
      if (request.url?.includes('ordinary')) {
        request.resume();
        respond(response, 400, { error: { message: 'ordinary error' } });
      } else {
        incompleteError(request, response);
      }
    }, async baseURL => {
      const client = new OpenAIClient({ apiKey: 'offline-test', baseURL, timeout: 150, maxRetries: 0 });
      const controller = new AbortController();
      const cancelled = assert.rejects(within(client.responses.create({ model: 'test', input: 'test' }, { signal: controller.signal })), OpenAI.APIUserAbortError);
      const timedOut = assert.rejects(within(client.responses.create({ model: 'test', input: 'test' })), OpenAI.APIConnectionTimeoutError);
      const ordinary = assert.rejects(within(client.post('/ordinary', {})), error => error instanceof OpenAI.BadRequestError && error.message.includes('ordinary error'));

      await delay(40);
      controller.abort();
      await Promise.all([cancelled, timedOut, ordinary]);
    });
  });

  it('leaves successful JSON and streaming responses unchanged', async () => {
    await withServer((request, response) => {
      let body = '';

      request.on('data', chunk => { body += String(chunk); });
      request.on('end', () => {
        if (JSON.parse(body).stream) {
          response.writeHead(200, { 'content-type': 'text/event-stream' });
          response.end('data: {"type":"response.completed","response":{"id":"streamed","output":[]}}\n\ndata: [DONE]\n\n');
        } else {
          respond(response, 200, { id: 'normal', output: [] });
        }
      });
    }, async baseURL => {
      const client = new OpenAIClient({ apiKey: 'offline-test', baseURL, timeout: 100, maxRetries: 0 });

      assert.equal((await within(client.responses.create({ model: 'test', input: 'test' }))).id, 'normal');

      const stream = await within(client.responses.create({ model: 'test', input: 'test', stream: true }));
      const events = [];

      for await (const event of stream) events.push(event.type);

      assert.deepEqual(events, ['response.completed']);
    });
  });

  it('does not apply an error-body deadline to a successful open stream', async () => {
    await withServer((request, response) => {
      request.resume();
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(': keep-alive\n\n');

      const completion = setTimeout(() => response.end('data: {"type":"response.completed","response":{"id":"late","output":[]}}\n\ndata: [DONE]\n\n'), 200);

      response.once('close', () => clearTimeout(completion));
    }, async baseURL => {
      const client = new OpenAIClient({ apiKey: 'offline-test', baseURL, timeout: 100, maxRetries: 0 });
      const started = performance.now();
      const stream = await within(client.responses.create({ model: 'test', input: 'test', stream: true }));
      const events = [];

      for await (const event of stream) events.push(event.type);

      assert.deepEqual(events, ['response.completed']);
      assert(performance.now() - started >= 180);
    });
  });

  it('preserves defaults and asynchronous credentials through SDK clones', async () => {
    let credentials = 0;

    await withServer((request, response) => {
      request.resume();

      assert.equal(request.headers.authorization, 'Bearer resolved-key');
      respond(response, 200, { id: 'clone', output: [] });
    }, async baseURL => {
      const client = new OpenAIClient({ apiKey: async () => {
          credentials++;

          return 'resolved-key';
        } });

      assert.equal(client.timeout, OpenAI.DEFAULT_TIMEOUT);
      assert.equal(client.maxRetries, 2);

      const clone = client.withOptions({ baseURL, timeout: 100, maxRetries: 0 });

      assert(clone instanceof OpenAIClient);
      assert.equal(clone.timeout, 100);
      assert.equal(clone.maxRetries, 0);
      await within(clone.responses.create({ model: 'test', input: 'test' }));

      assert.equal(credentials, 1);
    });
  });
});
