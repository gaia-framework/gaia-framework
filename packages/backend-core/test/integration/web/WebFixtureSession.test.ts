import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { it as test } from 'mocha';
import { createWebFixtureSession } from '../../acceptance/web/support/runtime/WebFixtureSession.ts';

const base = 'http://127.0.0.1:45678';
const origin = 'http://127.0.0.1:45679';
const credentials = { email: 'fixture@example.test', password: 'fixture-password' };

function authentication(generation: number, expiresIn = 900): Response {
  return Response.json({ csrfToken: `csrf-${generation}`, expiresIn }, { headers: [
      ['set-cookie', `access=access-${generation}; HttpOnly; Path=/`],
      ['set-cookie', `refresh=refresh-${generation}; HttpOnly; Path=/`],
    ] });
}

function expired(): Response {
  return Response.json({ code: 'invalid_token' }, { status: 401,
    headers: { 'www-authenticate': 'Bearer realm="gaia", error="invalid_token"' } });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });

  return { promise, resolve };
}

test('web fixture refreshes before access expiry and rotates cookies and CSRF for poll, cancel and SSE together', async () => {
  let clock = 0;
  let refreshes = 0;
  const rotation = deferred<Response>();
  const calls: { route: string; init: RequestInit }[] = [];
  const send: typeof fetch = async (input, init = {}) => {
    const route = String(input).slice(base.length);

    calls.push({ route, init });

    if (route.endsWith('/login')) return authentication(1);

    if (route.endsWith('/refresh')) {
      refreshes += 1;

      return rotation.promise;
    }

    return Response.json({ ok: true });
  };
  const session = await createWebFixtureSession(base, origin, credentials, { fetch: send, now: () => clock });

  clock = 721_000;

  const poll = session('/runs/one');
  const cancel = session('/runs/one/cancel', { method: 'POST', body: '{}' });
  const events = session('/runs/one/events');

  assert.equal(refreshes, 1);
  assert.equal(calls.length, 2, 'No API request dispatches before refresh completes');
  rotation.resolve(authentication(2));
  await Promise.all([poll, cancel, events]);

  for (const call of calls.slice(2)) {
    const headers = new Headers(call.init.headers);

    assert.equal(headers.get('cookie'), 'access=access-2; refresh=refresh-2');
    assert.equal(headers.get('x-gaia-csrf'), 'csrf-2');
    assert.equal(headers.get('origin'), origin);
  }

  assert.equal(calls.filter(call => call.route.endsWith('/cancel')).length, 1);
});

test('web fixture retries an explicit expired-token GET once with the rotated session', async () => {
  const calls: string[] = [];
  const send: typeof fetch = async input => {
    const route = String(input);

    calls.push(route);

    if (route.endsWith('/login')) return authentication(1);

    if (route.endsWith('/refresh')) return authentication(2);

    return calls.filter(value => value.endsWith('/runs/one')).length === 1 ? expired() : Response.json({ ok: true });
  };
  const session = await createWebFixtureSession(base, origin, credentials, { fetch: send });

  assert.equal((await session('/runs/one')).status, 200);
  assert.equal(calls.filter(route => route.endsWith('/refresh')).length, 1);
  assert.equal(calls.filter(route => route.endsWith('/runs/one')).length, 2);
});

for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
  test(`web fixture never replays ${method} on an expired-token response`, async () => {
    const calls: string[] = [];
    const send: typeof fetch = async input => {
      calls.push(String(input));

      return String(input).endsWith('/login') ? authentication(1) : expired();
    };
    const session = await createWebFixtureSession(base, origin, credentials, { fetch: send });

    assert.equal((await session('/runs', { method, body: '{}' })).status, 401);
    assert.equal(calls.length, 2, 'No refresh or duplicate mutation after dispatch');
  });
}

test('web fixture does not infer expiry from a generic 401 or retry a repeated token challenge', async () => {
  for (const challenge of [undefined, 'Basic realm="gaia"', 'Bearer error="insufficient_scope"', 'Bearer error="invalid_token"']) {
    let requests = 0;
    let refreshes = 0;
    const send: typeof fetch = async input => {
      if (String(input).endsWith('/login')) return authentication(1);

      if (String(input).endsWith('/refresh')) {
        refreshes += 1;

        return authentication(2);
      }

      requests += 1;

      return Response.json({}, { status: 401, headers: challenge ? { 'www-authenticate': challenge } : {} });
    };
    const session = await createWebFixtureSession(base, origin, credentials, { fetch: send });

    assert.equal((await session('/runs/one')).status, 401);
    assert.equal(requests, challenge?.includes('invalid_token') ? 2 : 1);
    assert.equal(refreshes, challenge?.includes('invalid_token') ? 1 : 0);
  }
});

test('web fixture caller abort during a shared refresh does not cancel another poll or dispatch its mutation', async () => {
  const rotation = deferred<Response>();
  const calls: string[] = [];
  const send: typeof fetch = async input => {
    calls.push(String(input));

    if (String(input).endsWith('/login')) return authentication(1, 1);

    if (String(input).endsWith('/refresh')) return rotation.promise;

    return Response.json({ ok: true });
  };
  let clock = 0;
  const session = await createWebFixtureSession(base, origin, credentials, { fetch: send, now: () => clock });

  clock = 1001;

  const controller = new AbortController();
  const reason = new Error('owned caller aborted');
  const aborted = session('/runs/one/cancel', { method: 'POST', signal: controller.signal });
  const rejected = assert.rejects(aborted, error => error === reason);
  const poll = session('/runs/one');

  controller.abort(reason);
  await rejected;
  rotation.resolve(authentication(2));

  assert.equal((await poll).status, 200);
  assert.equal(calls.filter(route => route.endsWith('/refresh')).length, 1);
  assert.equal(calls.some(route => route.endsWith('/cancel')), false);
});

test('web fixture preserves caller signal through API and SSE body reads and cancellation', async () => {
  let observedSignal: AbortSignal | null | undefined;
  let bodyCancelled = false;
  const send: typeof fetch = async (input, init) => {
    if (String(input).endsWith('/login')) return authentication(1);

    observedSignal = init?.signal;

    return new Response(new ReadableStream({ cancel() {
      bodyCancelled = true;
    } }));
  };
  const session = await createWebFixtureSession(base, origin, credentials, { fetch: send });
  const controller = new AbortController();
  const response = await session('/runs/one/events', { signal: controller.signal });

  assert.equal(observedSignal, controller.signal);
  await response.body!.cancel();

  assert.equal(bodyCancelled, true);
  controller.abort();
});

test('web fixture pre-aborted requests cause neither refresh nor API dispatch', async () => {
  let requests = 0;
  const send: typeof fetch = async () => {
    requests += 1;

    return authentication(1, 1);
  };
  const session = await createWebFixtureSession(base, origin, credentials, { fetch: send, now: () => 0 });
  const controller = new AbortController();

  controller.abort(new Error('already cancelled'));

  await assert.rejects(session('/runs', { method: 'POST', signal: controller.signal }), /already cancelled/);
  assert.equal(requests, 1);
});

test('web fixture refresh failure fails all waiters without login fallback, API dispatch or credential-bearing error', async () => {
  const rotation = deferred<Response>();
  const calls: string[] = [];
  const send: typeof fetch = async input => {
    calls.push(String(input));

    return String(input).endsWith('/login') ? authentication(1, 1) : rotation.promise;
  };
  let clock = 0;
  const session = await createWebFixtureSession(base, origin, credentials, { fetch: send, now: () => clock });

  clock = 1001;

  const first = assert.rejects(session('/runs/one'), /^Error: Web fixture session refresh failed \(401\)$/);
  const second = assert.rejects(session('/runs/one/cancel', { method: 'POST' }), /session refresh failed/);

  rotation.resolve(Response.json({ error: credentials.password }, { status: 401 }));
  await Promise.all([first, second]);

  assert.equal(calls.length, 2);
});

test('late concurrent expired reads reuse an already rotated session instead of rotating again', async () => {
  const pending = [deferred<Response>(), deferred<Response>()];
  let reads = 0;
  let refreshes = 0;
  const send: typeof fetch = async input => {
    if (String(input).endsWith('/login')) return authentication(1);

    if (String(input).endsWith('/refresh')) {
      refreshes += 1;

      return authentication(2);
    }

    reads += 1;

    return reads <= 2 ? pending[reads - 1].promise : Response.json({ ok: true });
  };
  const session = await createWebFixtureSession(base, origin, credentials, { fetch: send });
  const first = session('/runs/one');
  const second = session('/runs/two');

  pending[0].resolve(expired());
  await first;
  pending[1].resolve(expired());
  await second;

  assert.equal(refreshes, 1);
  assert.equal(reads, 4);
});

test('malformed refresh authentication cannot partially install returned cookies', async () => {
  let clock = 0;
  let refreshes = 0;
  const send: typeof fetch = async (input, init) => {
    if (String(input).endsWith('/login')) return authentication(1, 1);

    const headers = new Headers(init?.headers);

    if (String(input).endsWith('/refresh')) {
      assert.equal(headers.get('cookie'), 'access=access-1; refresh=refresh-1');
      refreshes += 1;

      return refreshes === 1
        ? Response.json({ csrfToken: '', expiresIn: 900 }, { headers: { 'set-cookie': 'access=invalid' } })
        : Response.json({ csrfToken: 'csrf-2', expiresIn: 900 }, { headers: [
            ['set-cookie', 'access=access-2'], ['set-cookie', 'refresh=refresh-2'], ['set-cookie', 'obsolete=; Max-Age=0'],
          ] });
    }

    assert.equal(headers.get('cookie'), 'access=access-2; refresh=refresh-2');

    return Response.json({ ok: true });
  };
  const session = await createWebFixtureSession(base, origin, credentials, { fetch: send, now: () => clock });

  clock = 1001;

  await assert.rejects(session('/runs/one'), /Invalid web fixture session CSRF token/);
  assert.equal((await session('/runs/one')).status, 200);
});

test('ambiguous mutation transport failures preserve exception identity and never refresh or replay', async () => {
  let calls = 0;
  const failure = new Error('owned uncertain transport failure');
  const send: typeof fetch = async () => {
    calls += 1;

    if (calls === 1) return authentication(1);

    throw failure;
  };
  const session = await createWebFixtureSession(base, origin, credentials, { fetch: send });

  await assert.rejects(session('/runs', { method: 'POST', body: '{}' }), error => error === failure);
  assert.equal(calls, 2);
});

test('native loopback fetch preserves SSE body abort after a proactive session refresh', async () => {
  let clock = 0;
  let refreshes = 0;
  let eventCookie: string | undefined;
  const server = createServer((request, response) => {
    if (request.url?.endsWith('/events')) {
      eventCookie = request.headers.cookie;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write('data: owned partial event\n\n');

      return;
    }

    const refreshing = request.url?.endsWith('/refresh');

    if (refreshing) refreshes += 1;

    const generation = refreshing ? 2 : 1;

    response.writeHead(200, { 'Content-Type': 'application/json', 'set-cookie': [
        `access=access-${generation}; HttpOnly`, `refresh=refresh-${generation}; HttpOnly`,
      ] });
    response.end(JSON.stringify({ csrfToken: `csrf-${generation}`, expiresIn: refreshing ? 900 : 1 }));
  });

  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));

  try {
    const address = server.address();

    assert(address && typeof address === 'object');

    const local = `http://127.0.0.1:${address.port}`;
    const session = await createWebFixtureSession(local, local, credentials, { now: () => clock });

    clock = 1001;

    const controller = new AbortController();
    const response = await session('/runs/one/events', { signal: controller.signal });
    const reading = response.text();

    controller.abort(new Error('owned SSE cancellation'));

    await assert.rejects(reading, /owned SSE cancellation|abort/i);
    assert.equal(refreshes, 1);
    assert.equal(eventCookie, 'access=access-2; refresh=refresh-2');
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
  }
});
