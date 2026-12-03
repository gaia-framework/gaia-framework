import assert from 'node:assert/strict';
import { subagentFixtureApiUrl } from '../../integration/subagents/support/backend/SubagentFixtureApiUrl.ts';
import type { FixtureReply } from '../../integration/subagents/support/backend/SubagentBackendFixture.ts';
import type { SubagentFixtureUser } from '../../integration/subagents/support/backend/SubagentFixtureUsers.ts';

export interface SubagentDeploymentClient {
  id: string;
  request(route: string, body?: unknown, requestHeaders?: Record<string, string>): Promise<FixtureReply>;
  events(id: string): Promise<string>;
  refresh(): Promise<void>;
  refreshCount(): number;
}

/** Normal browser-session rotation with a private cookie jar; no lifetime/configuration override. */
export async function loginSubagentDeploymentClient(base: string, user: SubagentFixtureUser): Promise<SubagentDeploymentClient> {
  const cookies = new Map<string, string>();
  const headers = { cookie: '', origin: base, 'x-gaia-client': 'gaia-web', 'x-gaia-csrf': '',
    'Content-Type': 'application/json' };
  let refreshAt = 0;
  let refreshes = 0;
  let generation = 0;
  let refreshing: Promise<void> | undefined;
  const response = await fetch(subagentFixtureApiUrl(base, '/auth/login'), {
    method: 'POST', headers, body: JSON.stringify({ email: user.email, password: user.password }), signal: AbortSignal.timeout(15_000) });
  assert.equal(response.status, 200, 'Disposable user login must succeed');
  applySession(response, await response.json() as Record<string, unknown>);

  function applySession(reply: Response, body: Record<string, unknown>): void {
    assert.equal(typeof body.csrfToken, 'string', 'Session rotation must return its current CSRF token');
    for (const value of reply.headers.getSetCookie()) {
      const cookie = value.split(';')[0];
      const separator = cookie.indexOf('=');
      assert(separator > 0);
      cookies.set(cookie.slice(0, separator), cookie.slice(separator + 1));
    }
    headers.cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    headers['x-gaia-csrf'] = String(body.csrfToken);
    const lifetime = Number(body.expiresIn ?? 900);
    assert(Number.isFinite(lifetime) && lifetime > 0);
    refreshAt = Date.now() + Math.max(1, lifetime - 60) * 1000;
    generation++;
  }

  async function refresh(): Promise<void> {
    refreshing ??= (async () => {
      const reply = await fetch(subagentFixtureApiUrl(base, '/auth/session/refresh'), {
        method: 'POST', headers, body: '{}', signal: AbortSignal.timeout(15_000) });
      assert.equal(reply.status, 200, 'Normal browser refresh rotation must succeed');
      applySession(reply, await reply.json() as Record<string, unknown>);
      refreshes++;
    })().finally(() => { refreshing = undefined; });
    await refreshing;
  }

  async function authorized(route: string, body?: unknown, requestHeaders?: Record<string, string>): Promise<Response> {
    if (Date.now() >= refreshAt) await refresh();
    const sentGeneration = generation;
    const send = () => fetch(subagentFixtureApiUrl(base, route), { headers: { ...headers, ...requestHeaders }, redirect: 'error',
      method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000) });
    let reply = await send();
    if (reply.status === 401) {
      await reply.arrayBuffer();
      if (sentGeneration === generation) await refresh();
      reply = await send();
    }
    return reply;
  }

  return { id: user.id, refresh, refreshCount: () => refreshes, async request(route, body, requestHeaders) {
    const reply = await authorized(route, body, requestHeaders);
    return { status: reply.status, value: await reply.json() as Record<string, unknown> };
  }, async events(id) {
    const reply = await authorized(`/runs/${id}/events`);
    assert.equal(reply.status, 200);
    return reply.text();
  } };
}
