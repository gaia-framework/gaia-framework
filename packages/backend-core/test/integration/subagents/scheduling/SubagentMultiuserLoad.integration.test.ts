import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startSubagentBackendFixture, type FixtureReply } from '../support/backend/SubagentBackendFixture.ts';
import type { SubagentFixtureUser } from '../support/backend/SubagentFixtureUsers.ts';
import { subagentFixtureApiUrl } from '../support/backend/SubagentFixtureApiUrl.ts';

type Fixture = Awaited<ReturnType<typeof startSubagentBackendFixture>>;
type Client = {
  id: string;
  request(route: string, body?: unknown): Promise<FixtureReply>;
  readEvents(runId: string): Promise<string>;
};
type Root = { client: Client; runId: string; workers: Array<{ id: string; latestRunId: string }> };
type Markers = { entered: string[]; exited: Set<string>; started: Map<string, number> };
const model = 'subagent-fixture/multiuser';
const globalLimit = 10;
const perUserLimit = 4;

for (const profile of ['standalone', 'distributed'] as const)
for (const campaign of ['sustained', 'capacity'] as const)
describe(`${campaign === 'sustained' ? 'Sustained' : 'One hundred concurrent'} multiuser subagent scheduling (${profile})`, function () {
  this.timeout(900_000);
  let fixture: Fixture;
  const identities: SubagentFixtureUser[] = Array.from({ length: 5 }, () => ({
    id: randomUUID(), email: `load-${randomBytes(12).toString('hex')}@example.test`,
    password: `Fixture-${randomBytes(24).toString('hex')}!`,
  }));

  before(async function () {
    if (profile === 'distributed' && process.env.GAIA_TEST_SUBAGENT_DISTRIBUTED !== 'true') this.skip();

    fixture = await startSubagentBackendFixture({ profile, startupTimeoutMs: 300_000,
      additionalUsers: identities, parallelProviderBarrier: true, parallelProviderTimeoutMs: 120_000,
      runWorkerConcurrency: campaign === 'capacity' ? 128 : 16, subagentPolicy: { maxConcurrent: 20, maxTotal: 20,
        scheduling: campaign === 'capacity' ? { maxConcurrent: 100, maxConcurrentPerUser: 20, userLimits: {} }
          : { maxConcurrent: globalLimit, maxConcurrentPerUser: perUserLimit, userLimits: { [identities[0].id]: 2 } } } });
  });
  after(async () => { await fixture?.close(); });

  if (campaign === 'sustained') it('shares ten slots fairly across five authenticated users and one hundred mixed-duration children', async () => {
    const clients: Client[] = [];
    const roots: Root[] = [];
    const ownerByChild = new Map<string, string>();
    const released = new Set<string>();
    const peakByUser = new Map<string, number>();
    const completedAt = new Map<string, number>();
    let peakGlobal = 0;

    for (const identity of identities) clients.push(await login(identity));

    try {
      // Four users build a persistent backlog before the fifth user arrives.
      for (const client of clients.slice(0, 4)) await addUserRoots(client);
      await until(async () => {
        const markers = await readMarkers();
        observeCapacity(markers);
        return markers.entered.length === globalLimit;
      }, 30_000, 'Initial users did not saturate the global provider capacity');
      assert.equal((await readMarkers()).exited.size, 0);

      await assertOrdinaryRun(clients[0]);
      await addUserRoots(clients[4]);
      const lateChildren = new Set(roots.filter(root => root.client.id === clients[4].id)
        .flatMap(root => root.workers.map(worker => worker.latestRunId)));
      assert(!(await readMarkers()).entered.some(id => lateChildren.has(id)), 'A full global reservation must queue the late user');
      assert.equal((await clients[1].request(`/runs/${roots[0].runId}`)).status, 404);
      assert.equal((await clients[1].request(`/subagents/${roots[0].workers[0].id}`)).status, 404);

      // A newly eligible user must receive service while all earlier users still have queued work.
      for (let grants = 0; grants < clients.length; grants++) {
        const markers = await readMarkers();
        observeCapacity(markers);
        if (markers.entered.some(id => lateChildren.has(id))) break;
        const next = markers.entered.find(id => !released.has(id));
        assert(next, 'Saturated providers must be available for a bounded release');
        await releaseChildren([next]);
        await until(async () => {
          const current = await readMarkers();
          observeCapacity(current);
          return current.entered.length > markers.entered.length;
        }, 10_000, 'Freed capacity was not assigned to a queued user');
      }
      assert((await readMarkers()).entered.some(id => lateChildren.has(id)), 'The late user must enter within five released slots');
      for (const client of clients.slice(0, 4))
        assert(roots.filter(root => root.client.id === client.id).flatMap(root => root.workers)
          .some(worker => !released.has(worker.latestRunId)), 'Earlier users must still have outstanding work when the late user is served');

      const releaseWidths = [1, 3, 2, 4];
      let rounds = 0;
      const deadline = performance.now() + 100_000;

      while (released.size < 100 && performance.now() < deadline) {
        const markers = await readMarkers();
        observeCapacity(markers);
        const available = markers.entered.filter(id => !released.has(id));
        if (available.length === 0) {
          await delay(50);
          continue;
        }

        await releaseChildren(available.slice(0, releaseWidths[rounds++ % releaseWidths.length]));
      }
      assert.equal(released.size, 100, 'Every queued child must eventually receive provider service');
      assert(rounds > 10, 'The campaign must exercise sustained scheduling rather than one initial cohort');

      for (const root of roots) await verifyRoot(root);
      const final = await readMarkers();
      observeCapacity(final);
      assert.equal(final.entered.length, 100);
      assert.equal(final.exited.size, 100);
      assert.equal(peakGlobal, globalLimit);
      assert.equal(peakByUser.get(identities[0].id), 2, 'The exact-user override must apply across both roots');
      assertReservationIntervals(final.started, completedAt, ownerByChild, identities[0].id);
      console.info('Sustained multiuser scheduling settled:', JSON.stringify({ profile, users: clients.length,
        roots: roots.length, children: final.entered.length, releaseRounds: rounds, peakGlobal,
        peakPerUser: identities.map(user => peakByUser.get(user.id) ?? 0) }));
    } finally {
      await writeFile(join(fixture.diagnosticsDirectory, 'parallel-release'), 'release');
    }

    async function addUserRoots(client: Client): Promise<void> {
      for (let index = 0; index < 2; index++) {
        const created = await createRun(client, model, true);
        let workers: Root['workers'] = [];
        await until(async () => {
          const response = await client.request(`/runs/${created}/subagents`);
          assert.equal(response.status, 200);
          workers = response.value.subagents as Root['workers'];
          return workers.length === 10;
        }, 20_000, 'Every root must admit ten children without rejecting saturated capacity');

        roots.push({ client, runId: created, workers });
        for (const worker of workers) {
          assert(!ownerByChild.has(worker.latestRunId), 'Each child Run must have one owning root');
          ownerByChild.set(worker.latestRunId, client.id);
        }
      }
    }

    function observeCapacity(markers: Markers): void {
      const active = markers.entered.filter(id => !markers.exited.has(id));
      assert(active.length <= globalLimit, 'Actual provider entry must respect the system cap');
      peakGlobal = Math.max(peakGlobal, active.length);

      for (const identity of identities) {
        const count = active.filter(id => ownerByChild.get(id) === identity.id).length;
        assert(count <= (identity.id === identities[0].id ? 2 : perUserLimit), 'A user cannot multiply capacity by opening another chat');
        peakByUser.set(identity.id, Math.max(peakByUser.get(identity.id) ?? 0, count));
      }
    }

    async function releaseChildren(ids: string[]): Promise<void> {
      for (const id of ids) {
        assert(!released.has(id));
        released.add(id);
        await writeFile(join(fixture.diagnosticsDirectory, `parallel-release-${id}`), 'release');
      }

      await Promise.all(ids.map(async id => {
        const client = clients.find(user => user.id === ownerByChild.get(id));
        assert(client);
        const run = await waitCompleted(client, id, 10_000);
        const timestamp = typeof run.updatedAt === 'number' ? run.updatedAt : Date.parse(String(run.updatedAt));
        assert(Number.isFinite(timestamp), 'Canonical child completion must have a timestamp');
        completedAt.set(id, timestamp);
      }));
    }
  });

  if (campaign === 'capacity') it('holds one hundred actual provider calls across five users and queues the next child', async () => {
    const startedAt = performance.now();
    const clients = await Promise.all(identities.map(login));
    const roots: Root[] = [];
    const childrenByUser = new Map<string, string[]>();

    try {
      for (const client of clients) {
        const children: string[] = [];
        for (let index = 0; index < 2; index++) {
          const runId = await createRun(client, model, true);
          let workers: Root['workers'] = [];
          await until(async () => {
            const response = await client.request(`/runs/${runId}/subagents`);
            assert.equal(response.status, 200);
            workers = response.value.subagents as Root['workers'];
            return workers.length === 10;
          }, 20_000, 'Each capacity root must admit ten child Runs');
          roots.push({ client, runId, workers });
          children.push(...workers.map(worker => worker.latestRunId));
        }
        childrenByUser.set(client.id, children);
      }

      await until(async () => (await readMarkers()).entered.length === 100,
        60_000, 'Five users must overlap at one hundred actual controlled-provider entries');
      const saturated = await readMarkers();
      assert.equal(saturated.exited.size, 0, 'All one hundred providers must remain held together');
      for (const client of clients) {
        const children = childrenByUser.get(client.id)!;
        assert.equal(children.length, 20);
        assert.equal(saturated.entered.filter(id => children.includes(id)).length, 20,
          'Each authenticated user must contribute twenty simultaneous provider calls across two roots');
      }
      const saturatedAtMs = Math.round(performance.now() - startedAt);

      const probeClient: Client = { id: 'fixture-owner-capacity-probe', request: fixture.request, readEvents: fixture.readEvents };
      const probeRoot = await createRun(probeClient, 'subagent-fixture/parallel-one', true);
      let probeWorkers: Root['workers'] = [];
      await until(async () => {
        const response = await probeClient.request(`/runs/${probeRoot}/subagents`);
        assert.equal(response.status, 200);
        probeWorkers = response.value.subagents as Root['workers'];
        return probeWorkers.length === 1;
      }, 20_000, 'The one hundred and first child must be accepted into the queue');
      // The dispatcher polls every two seconds; retain saturation through two scheduling passes.
      await delay(4500);
      const probeRun = await probeClient.request(`/runs/${probeWorkers[0].latestRunId}`);
      assert.equal(probeRun.status, 200);
      assert.equal(probeRun.value.status, 'queued');
      const queued = await readMarkers();
      assert.equal(queued.entered.length, 100, 'An independent user cannot exceed the global one hundred slots');
      assert.equal(queued.exited.size, 0);
      assert(!queued.entered.includes(probeWorkers[0].latestRunId));
      const releasedId = roots[0].workers[0].latestRunId;
      await writeFile(join(fixture.diagnosticsDirectory, `parallel-release-${releasedId}`), 'release');
      await waitCompleted(clients[0], releasedId, 10_000);
      await until(async () => (await readMarkers()).entered.includes(probeWorkers[0].latestRunId),
        10_000, 'The queued child must enter after a reservation reaches terminal completion');
      const resumed = await readMarkers();
      assert.equal(resumed.entered.length, 101);
      assert.equal(resumed.entered.filter(id => !resumed.exited.has(id)).length, 100);

      await writeFile(join(fixture.diagnosticsDirectory, 'parallel-release'), 'release');
      for (const root of roots) await verifyRoot(root);
      await waitCompleted(probeClient, probeRoot, 20_000);
      await waitCompleted(probeClient, probeWorkers[0].latestRunId, 10_000);
      await until(async () => (await readMarkers()).exited.size === 101, 10_000,
        'All capacity providers must leave the controlled barrier');
      console.info('One hundred concurrent multiuser providers settled:', JSON.stringify({ profile,
        users: clients.length, roots: roots.length, simultaneousProviders: 100, perUser: 20,
        acceptedQueuedProbe: 1, saturatedAtMs, elapsedMs: Math.round(performance.now() - startedAt) }));
    } finally {
      await writeFile(join(fixture.diagnosticsDirectory, 'parallel-release'), 'release');
    }
  });

  async function readMarkers(): Promise<Markers> {
    const files = await readdir(fixture.diagnosticsDirectory);
    const entries = files.filter(name => name.startsWith('parallel-enter-'));
    const entered = await Promise.all(entries.map(async file => {
      return JSON.parse(await readFile(join(fixture.diagnosticsDirectory, file), 'utf8')) as { runId: string; enteredAt: string };
    }));
    assert.equal(new Set(entered.map(entry => entry.runId)).size, entered.length);

    return { entered: entered.map(entry => entry.runId), started: new Map(entered.map(entry => [entry.runId, Date.parse(entry.enteredAt)])),
      exited: new Set(files.filter(name => name.startsWith('parallel-exit-'))
      .map(name => name.slice('parallel-exit-'.length, -'.json'.length))) };
  }

  async function login(user: SubagentFixtureUser): Promise<Client> {
    const response = await fetch(subagentFixtureApiUrl(fixture.base, '/auth/login'), {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-gaia-client': 'gaia-web' },
      body: JSON.stringify({ email: user.email, password: user.password }), signal: AbortSignal.timeout(15_000),
    });
    assert.equal(response.status, 200, 'Disposable user must authenticate through normal email login');
    const auth = await response.json() as { csrfToken: string };
    const headers = { cookie: response.headers.getSetCookie().map(value => value.split(';')[0]).join('; '),
      origin: fixture.base, 'x-gaia-client': 'gaia-web', 'x-gaia-csrf': auth.csrfToken,
      'Content-Type': 'application/json' };

    return { id: user.id, async readEvents(runId) {
      const result = await fetch(subagentFixtureApiUrl(fixture.base, `/runs/${runId}/events`), {
        headers, redirect: 'error', signal: AbortSignal.timeout(30_000),
      });
      assert.equal(result.status, 200);
      return result.text();
    }, async request(route, body) {
      const result = await fetch(subagentFixtureApiUrl(fixture.base, route), { headers, redirect: 'error',
        method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30_000) });
      return { status: result.status, value: await result.json() as Record<string, unknown> };
    } };
  }

  async function createRun(client: Client, selectedModel: string, delegated: boolean): Promise<string> {
    const conversation = await client.request('/conversations', { title: 'Disposable multiuser capacity load',
      model: selectedModel, delegation: { enabled: delegated } });
    assert.equal(conversation.status, 200);
    const run = await client.request('/runs', { conversationId: conversation.value.id, model: selectedModel,
      tools: [], content: [{ type: 'text', text: 'Complete this independent deterministic fixture assignment.' }],
      providerStreamingEnabled: true });
    assert.equal(run.status, 202);
    return String(run.value.runId);
  }

  async function assertOrdinaryRun(client: Client): Promise<void> {
    const id = await createRun(client, 'subagent-fixture/child', false);
    await waitCompleted(client, id, 10_000);
    assert.deepEqual((await client.request(`/runs/${id}/subagents`)).value.subagents, []);
  }

  async function verifyRoot(root: Root): Promise<void> {
    await waitCompleted(root.client, root.runId, 20_000);
    const result = JSON.stringify((await root.client.request(`/runs/${root.runId}/result`)).value);
    for (let index = 1; index <= 10; index++)
      assert(result.includes(`Fixture parallel worker-${index} initial task root-${root.runId}`), 'Every result must belong to its original root');
    for (const worker of root.workers) {
      const response = await root.client.request(`/subagents/${worker.id}/runs`);
      assert.equal(response.status, 200, 'Canonical worker history must be available');
      const history = response.value.runs as Array<Record<string, unknown>>;
      assert(Array.isArray(history), 'Canonical worker history must contain its Run collection');
      assert.equal(history.length, 1);
      assert.equal(history[0].status, 'completed');
    }

    await until(async () => Number((await fixture.recoveryDiagnostics(root.runId, false)).root.activeCount) === 0,
      10_000, 'Settled roots must release every aggregate reservation');
    const events = await root.client.readEvents(root.runId);
    assert.equal((events.match(/event: run.completed/g) ?? []).length, 1);
    assert(!events.includes('event: run.failed'));
  }

  async function waitCompleted(client: Client, runId: string, timeoutMs: number): Promise<Record<string, unknown>> {
    let completed: Record<string, unknown> = {};
    await until(async () => {
      const run = await client.request(`/runs/${runId}`);
      assert.equal(run.status, 200);
      assert(!['failed', 'cancelled'].includes(String(run.value.status)), `${JSON.stringify(run.value)}\n${fixture.diagnostics()}`);
      completed = run.value;
      return completed.status === 'completed';
    }, timeoutMs, 'A scheduled Run did not complete');

    return completed;
  }
});

function assertReservationIntervals(started: Map<string, number>, completed: Map<string, number>, owners: Map<string, string>, overrideUser: string): void {
  const timeline = [...started].flatMap(([runId, at]) => {
    const end = completed.get(runId);
    assert(end !== undefined && end >= at, 'Every provider entry must retain its slot until canonical terminal completion');
    return [{ at, runId, delta: 1 }, { at: end, runId, delta: -1 }];
  }).sort((left, right) => left.at - right.at || left.delta - right.delta);
  const activeByUser = new Map<string, number>();
  let active = 0;

  for (const event of timeline) {
    const owner = owners.get(event.runId);
    assert(owner);
    active += event.delta;
    const userActive = (activeByUser.get(owner) ?? 0) + event.delta;
    activeByUser.set(owner, userActive);
    assert(active >= 0 && active <= globalLimit, 'System capacity includes providers released but not yet terminal');
    assert(userActive >= 0 && userActive <= (owner === overrideUser ? 2 : perUserLimit), 'Per-user capacity spans roots through terminal completion');
  }

  assert.equal(active, 0);
}

async function until(predicate: () => Promise<boolean>, timeoutMs: number, message: string): Promise<void> {
  const deadline = performance.now() + timeoutMs;

  while (performance.now() < deadline) {
    if (await predicate()) return;
    // Observation must stay below normal API rate limits even on fast hosted runners.
    await delay(500);
  }

  assert.fail(message);
}


describe('Synthetic multiuser worker concurrency bounds', () => {
  it('rejects invalid and unbounded concurrency before starting a backend', async () => {
    for (const runWorkerConcurrency of [0, 129, 1.5, Number.NaN])
      await assert.rejects(startSubagentBackendFixture({ runWorkerConcurrency }), /Bounded synthetic worker concurrency/);
  });
});
