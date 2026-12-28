import { CodeClient } from '@gaia-framework/code-preview-client';
import { expect, test, vi } from 'vitest';

const target = { requestId: 'stop-this-run', version: 10, attempt: 'original' };
const session = { id: 'task', version: 11, attempt: 'original', state: 'running' };

function stopClient(...responses: Array<Response | Error>) {
  const request = vi.fn(async (_path: string, _options?: RequestInit) => {
    const response = responses.shift();
    if (response instanceof Error) throw response;
    if (!response) throw new Error('Unexpected request');
    return response;
  });
  const api = new CodeClient({ request });
  return {
    stop: (signal?: AbortSignal) => api.stop(session.id, target, { signal }),
    calls: request.mock.calls,
  };
}

test.each(['stopping', 'stopped'])('accepts a confirmed %s response without another write', async (state) => {
  const { stop, calls } = stopClient(Response.json({ ...session, state }));
  await expect(stop()).resolves.toMatchObject({ state });
  expect(calls).toHaveLength(1);
});

test.each([
  new Error('Connection lost'),
  new Response(null, { status: 409 }),
  Response.json({ ...session, attempt: undefined, state: 'stopped' }),
])('recovers an uncertain stop by checking the original attempt', async (response) => {
  const { stop, calls } = stopClient(response, Response.json({ ...session, state: 'stopped' }));
  await expect(stop()).resolves.toMatchObject({ state: 'stopped', attempt: 'original' });
  expect(calls.map(([, init]) => init?.method)).toEqual(['POST', 'GET']);
});

test('repeats an interrupted stop once with the exact same request key and attempt', async () => {
  const { stop, calls } = stopClient(
    new Response(null, { status: 503 }),
    Response.json(session),
    new Error('Receipt lost'),
    Response.json({ ...session, state: 'stopping' }),
  );
  await expect(stop()).resolves.toMatchObject({ state: 'stopping' });
  expect(calls.map(([, init]) => init?.method)).toEqual(['POST', 'GET', 'POST', 'GET']);
  expect(calls[0][1]?.body).toEqual(JSON.stringify(target));
  expect(calls[2][1]?.body).toEqual(calls[0][1]?.body);
});

test('never redirects a late Stop to a new attempt', async () => {
  const next = { ...session, attempt: 'new' };
  const { stop, calls } = stopClient(new Error('Connection lost'), Response.json(next));
  await expect(stop()).rejects.toThrow('task changed');
  expect(calls).toHaveLength(2);
});

test('does not retry after access fails, a conflict or caller cancellation', async () => {
  const denied = stopClient(new Response(null, { status: 403 }));
  await expect(denied.stop()).rejects.toMatchObject({ status: 403 });
  expect(denied.calls).toHaveLength(1);

  const conflict = stopClient(new Response(null, { status: 409 }), Response.json(session));
  await expect(conflict.stop()).rejects.toThrow('still active');
  expect(conflict.calls).toHaveLength(2);

  const cancelled = stopClient();
  await expect(cancelled.stop(AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
  expect(cancelled.calls).toHaveLength(0);
});
