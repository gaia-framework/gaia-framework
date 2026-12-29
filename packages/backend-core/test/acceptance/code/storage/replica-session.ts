import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import type { Task } from '../../../../build/src/modules/code/domain/Session.js';
import { sessionReply, type SessionReply } from '../identity/session-transport.ts';

export type Pairing = { code: string; expiresAt: string };

export async function loginOwner(root: string, port: number) {
  const base = 'http://127.0.0.1:' + port,
    endpoint = base + '/api/v1',
    web = 'http://127.0.0.1:24563';
  const { nonce } = JSON.parse(readFileSync(root + '/qa.json', 'utf8'));
  const login = await fetch(endpoint + '/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-gaia-client': 'gaia-web', origin: web },
    body: JSON.stringify({
      email: 'workspace-' + nonce + '@example.test',
      password: 'Fixture-' + nonce + '!',
    }),
  });
  console.log('Login', login.status);
  if (!login.ok) throw new Error('login failed');
  return browserSession(sessionReply(login), endpoint, web);
}

export async function browserSession(login: SessionReply, endpoint: string, web: string) {
  const loginData = await login.json();
  assert.ok(loginData.csrfToken, 'Missing CSRF token after login');
  const csrfToken = loginData.csrfToken;
  const cookie = login.cookies.map((a) => a.split(';')[0]).join('; ');

  async function call<T>(
    path: string,
    body?: unknown,
    token?: string,
    method?: string,
    extra?: Record<string, string>,
  ): Promise<T> {
    const headers: Record<string, string> = token
      ? { authorization: 'Bearer ' + token }
      : { cookie, 'x-gaia-client': 'gaia-web', 'x-gaia-csrf': csrfToken, origin: web };
    const response = await fetch(endpoint + path, {
      headers: { ...headers, 'content-type': 'application/json', ...extra },
      method: method ?? (body ? 'POST' : 'GET'),
      body: body ? JSON.stringify(body) : undefined,
    });
    const data: unknown = await response.json().catch(() => ({}));
    if (!response.ok) {
      const reason = data && typeof data === 'object' && 'error' in data ? data.error : response.statusText;
      throw Object.assign(new Error(path + ' ' + response.status + ' ' + String(reason).slice(0, 120)), {
        status: response.status,
      });
    }
    return data as T;
  }

  async function paired() {
    const { code } = await call<Pairing>('/code/pairings', {});
    const { token } = await call<{ token: string }>('/code/exchange', { code });
    assert.ok(token);
    return token;
  }

  async function wait(id: string) {
    let state: string | undefined;
    for (let i = 0; i < 180; i++) {
      const t = await call<Task>('/code/sessions/' + id);
      if (state !== t.message) {
        console.log(t.state, t.version, t.message?.slice(0, 90));
        state = t.message;
      }
      if (!['running', 'stopping'].includes(t.state)) return t;
      await delay(1500);
    }
    throw new Error('timeout');
  }

  return { call, paired, wait, endpoint, web };
}
