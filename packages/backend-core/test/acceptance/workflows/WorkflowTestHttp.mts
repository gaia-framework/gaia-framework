import assert from 'node:assert/strict';

export async function loginWorkflowTestOwner() {
  const api = new URL(process.env.GAIA_WORKFLOW_TEST_API ?? 'http://localhost:3411/api/v1/');
  if (!api.pathname.endsWith('/')) api.pathname += '/';
  const origin = process.env.GAIA_WORKFLOW_TEST_ORIGIN ?? api.origin;
  const email = process.env.GAIA_WORKFLOW_TEST_EMAIL;
  const password = process.env.GAIA_WORKFLOW_TEST_PASSWORD;
  if (!email || !password) throw new Error('Set the disposable workflow test owner email and password');

  const login = await fetch(new URL('auth/login', api), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-GAIA-Client': 'gaia-web', origin },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(login.status, 200);
  const { csrfToken } = (await login.json()) as { csrfToken: string };
  const cookie = login.headers
    .getSetCookie()
    .map((line) => line.split(';')[0])
    .join('; ');

  async function request(route: string, method = 'GET', body?: unknown, headers?: Record<string, string>) {
    const response = await fetch(new URL(route, api), {
      method,
      headers: {
        'Content-Type': 'application/json',
        cookie,
        origin,
        'X-GAIA-Client': 'gaia-web',
        'X-GAIA-CSRF': csrfToken,
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    const output = await response.json();
    assert.ok(
      response.ok,
      `${method} ${route} failed (${response.status}) ${output.error?.message ?? output.message ?? ''}`,
    );
    return output;
  }

  return { request, async [Symbol.asyncDispose]() { await request('auth/logout', 'POST'); } };
}

export type WorkflowRequest = Awaited<ReturnType<typeof loginWorkflowTestOwner>>['request'];
