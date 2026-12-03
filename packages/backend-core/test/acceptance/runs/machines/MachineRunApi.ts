import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

export interface MachineRunRecord {
  id?: string; runId?: string; status?: string; statusDetail?: string; errorCode?: string;
  consumedToolRounds?: number; pendingApproval?: { approvalRequestId: string };
}

export async function authenticateMachineRunOwner(base: string, email: string, password: string) {
  const login = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-gaia-client': 'gaia-web' },
    body: JSON.stringify({ email, password }), signal: AbortSignal.timeout(30_000),
  });
  assert.equal(login.status, 200, 'Disposable owner login must succeed');
  const { csrfToken } = await login.json() as { csrfToken: string };
  const headers = {
    cookie: login.headers.getSetCookie().map(value => value.split(';')[0]).join('; '),
    origin: base, 'x-gaia-client': 'gaia-web', 'x-gaia-csrf': csrfToken, 'Content-Type': 'application/json',
  };
  async function request<T = MachineRunRecord>(path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${base}/api/v1${path}`, { headers,
      method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000) });
    const result: unknown = await response.json();
    assert(response.ok, `${path}: ${response.status} ${JSON.stringify(result)}`);
    return result as T;
  }

  return {
    request,
    async remove(path: string) {
      const response = await fetch(`${base}/api/v1${path}`, { method: 'DELETE', headers, signal: AbortSignal.timeout(60_000) });
      assert.equal(response.status, 204, await response.text());
    },
    async waitFor(runId: string, predicate: (run: MachineRunRecord) => boolean) {
      return waitForMachineCondition(async () => {
        const run = await request(`/runs/${runId}`);
        if (predicate(run)) return run;
        assert(!['failed', 'cancelled'].includes(run.status ?? '') && run.statusDetail !== 'waiting_for_recovery', JSON.stringify(run));
      }, `Run ${runId}`);
    },
  };
}

export async function waitForMachineCondition<T>(probe: () => T | undefined | Promise<T | undefined>, label: string): Promise<T> {
  const deadline = Date.now() + 120_000;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    assert(Date.now() < deadline, `${label} did not become ready`);
    await delay(200);
  }
}
