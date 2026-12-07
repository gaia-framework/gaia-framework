#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

function required(key) {
  const value = process.env['GAIA_WORKFLOW_CANARY_' + key];
  if (!value) throw new Error('Missing GAIA_WORKFLOW_CANARY_' + key);
  return value;
}

const api = new URL(required('API').replace(/\/?$/, '/'));
const origin = required('ORIGIN');
const profile = required('PROFILE');
const workflowId = required('WORKFLOW_ID');
const version = Number(process.env.GAIA_WORKFLOW_CANARY_VERSION ?? 1);
if (!Number.isSafeInteger(version) || version < 1) throw new Error('Invalid canary version');
const deadline = AbortSignal.timeout(120_000);
const credentials = { email: required('EMAIL'), password: required('PASSWORD') };
const headers = { origin, 'Content-Type': 'application/json', 'X-GAIA-Client': 'gaia-web' };

async function request(path, method = 'GET', body, extraHeaders = {}) {
  const res = await fetch(new URL(path, api), {
    method,
    headers: { ...headers, ...extraHeaders },
    redirect: 'error',
    signal: deadline,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error('Canary HTTP ' + res.status + ' on ' + method + ' ' + path);
  return res;
}

const login = await request('auth/login', 'POST', credentials);
headers.cookie = login.headers
  .getSetCookie()
  .map((cookie) => cookie.split(';')[0])
  .join('; ');
headers['X-GAIA-CSRF'] = (await login.json()).csrfToken;
const path = 'workflows/' + encodeURIComponent(workflowId);
const { version: published } = await (await request(path + '/versions/' + version)).json();
const { entry, nodes, edges } = published.definition;
if (nodes.length !== 1 || edges.length || nodes[0].id !== entry || nodes[0].kind !== 'output') {
  throw new Error('Canary version must contain exactly one output node');
}

const started = Date.now();
const marker = randomUUID();
const admitted = await request(
  path + '/executions',
  'POST',
  { version, runtimeProfile: profile, input: { marker } },
  { 'Idempotency-Key': marker },
);
const { execution } = await admitted.json();
while (true) {
  const { execution: current } = await (await request('workflow-executions/' + execution.id)).json();
  if (['failed', 'cancelled', 'needs_attention'].includes(current.status))
    throw new Error('Canary reached ' + current.status);
  if (current.status === 'completed') {
    if (current.output !== marker || current.runtimeProfile !== profile || current.version !== version)
      throw new Error('Canary output or pinned runtime/version disagrees');
    console.log(
      JSON.stringify({ profile, executionId: current.id, status: current.status, durationMs: Date.now() - started }),
    );
    break;
  }
  await delay(1000, undefined, { signal: deadline });
}
