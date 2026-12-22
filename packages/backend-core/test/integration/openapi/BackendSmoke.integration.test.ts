import assert from 'node:assert/strict';
import sharp from 'sharp';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import { createGaiaOpenApiDocument } from '../../../src/infrastructure/api/openapi/createGaiaOpenApiDocument.js';
import { backendSmokeSetupTimeoutMs, startBackendSmokeFixture } from './support/BackendSmokeFixture.ts';

describe('Compiled candidate backend HTTP smoke', function () {
  this.timeout(150_000);
  let candidate: Awaited<ReturnType<typeof startBackendSmokeFixture>>;
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  (addFormats as unknown as FormatsPlugin)(ajv);
  before(async function () {
    this.timeout(backendSmokeSetupTimeoutMs);
    candidate = await startBackendSmokeFixture();
    ajv.addSchema(createGaiaOpenApiDocument({ apiBasePath: candidate.prefix }), 'smoke');
  });
  after(async function () {
    if (!candidate) return;
    if (process.env.GAIA_OPENAPI_KEEP_FIXTURE === 'true' && this.currentTest?.state !== 'failed') {
      console.log(`Disposable candidate browser session: ${candidate.credentialsPath}`);
      candidate.detach();
    } else await candidate.close();
  });

  async function assertJsonResponse<T = unknown>(
    route: string,
    method: 'get' | 'post' | 'put' | 'patch',
    response: Response,
  ): Promise<T> {
    const path = `${candidate.prefix}${route}`.replace(/~/g, '~0').replace(/\//g, '~1');
    const validate = ajv.getSchema(
      `smoke#/paths/${path}/${method}/responses/${response.status}/content/application~1json/schema`,
    );
    assert(validate, `${method} ${route} HTTP ${response.status} must have a JSON response contract`);
    const body = await response.json();
    const valid = validate(body);
    const details = JSON.stringify(validate.errors?.map(error => error.params));
    assert(valid, `${method} ${route}: ${ajv.errorsText(validate.errors)} ${details}`);
    return body as T;
  }

  it('probes real readiness and serves local docs at a custom prefix with both builder overloads', async () => {
    const health = await fetch(`${candidate.base}/health/ready`);
    assert.equal(health.status, 200);
    const catalog = await candidate.request('/models');
    assert.equal(catalog.status, 200);
    const models = await assertJsonResponse('/models', 'get', catalog);
    assert(JSON.stringify(models).includes('video-fixture/seed'));
    const document = await fetch(`${candidate.base}${candidate.prefix}/openapi.json`);
    assert.equal(document.status, 200);
    const spec = (await document.json()) as {
      openapi: string;
      paths: Record<string, { get?: { operationId?: string } }>;
    };
    assert.equal(spec.openapi, '3.1.1');
    assert(spec.paths[`${candidate.prefix}/models`]);
    assert.equal(spec.paths[`${candidate.prefix}/fixture/extension`]?.get?.operationId, 'getSmokeExtension');
    for (const route of ['/docs', '/docs/', '/docs/scalar.js', '/docs/config.js', '/openapi.yaml']) {
      const response = await fetch(`${candidate.base}${candidate.prefix}${route}`);
      assert.equal(response.status, 200, route);
      assert((await response.text()).length > 0);
    }
    assert.deepEqual(await (await candidate.request('/fixture/legacy')).json(), { legacy: true });
    assert.deepEqual(await (await candidate.request('/fixture/extension')).json(), { extension: true });
    assert.equal((await fetch(`${candidate.base}/api/v1/models`)).status, 404);
  });

  it('mounts both execution status routes for the signed-in owner at the configured prefix', async () => {
    const id = '4168c36c-1469-4b2b-9122-8f696e585dd5';
    const history = `/executions?triggerKind=webhook_delivery&triggerId=${id}`;
    for (const route of [history, `/executions/${id}`]) {
      const anonymous = await fetch(`${candidate.base}${candidate.prefix}${route}`);
      assert.equal(anonymous.status, 401);
    }
    const list = await candidate.request(history);
    assert.equal(list.status, 200);
    assert.equal(list.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await assertJsonResponse('/executions', 'get', list), { runs: [] });
    const missing = await candidate.request(`/executions/${id}`);
    assert.equal(missing.status, 404);
    assert.deepEqual(await assertJsonResponse('/executions/{runId}', 'get', missing), {
      error: 'Execution run not found',
    });
  });

  it('rejects realtime bootstrap before provider work without authentication or cookie CSRF', async () => {
    for (const route of ['/realtime/sessions', '/realtime']) {
      const url = `${candidate.base}${candidate.prefix}${route}`;
      const body = JSON.stringify({ offer: 'v=0\r\n' });
      const anonymous = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
      });
      assert.equal(anonymous.status, 401);
      await assertJsonResponse(route, 'post', anonymous);

      const cookieWithoutCsrf = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: candidate.headers.cookie, origin: candidate.base },
        body,
      });
      assert.equal(cookieWithoutCsrf.status, 403);
      await assertJsonResponse(route, 'post', cookieWithoutCsrf);
    }
  });

  it('requires authentication and CSRF, persists conversation updates and deletes owned state', async () => {
    assert.equal((await fetch(`${candidate.base}${candidate.prefix}/conversations`)).status, 401);
    const denied = await fetch(`${candidate.base}${candidate.prefix}/conversations`, {
      method: 'POST',
      headers: {
        cookie: candidate.headers.cookie,
        origin: candidate.base,
        'x-gaia-client': 'gaia-web',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ title: 'Denied without CSRF', model: 'video-fixture/seed' }),
    });
    assert.equal(denied.status, 403);
    const created = await candidate.request('/conversations', {
      title: 'OpenAPI candidate smoke',
      model: 'video-fixture/seed',
    });
    assert.equal(created.status, 200);
    const conversation = await assertJsonResponse<{ id: string }>('/conversations', 'post', created);
    await assertJsonResponse(
      '/conversations/{conversationId}', 'get', await candidate.request(`/conversations/${conversation.id}`),
    );
    const updated = await candidate.request(
      `/conversations/${conversation.id}`,
      { title: 'Persisted smoke title', instructions: 'Fixture only', model: 'video-fixture/seed' },
      'PUT',
    );
    assert.equal(updated.status, 200);
    const retrieved = await candidate.request(`/conversations/${conversation.id}`);
    assert.equal(retrieved.status, 200);
    const read = await assertJsonResponse('/conversations/{conversationId}', 'get', retrieved);
    assert(JSON.stringify(read).includes('Persisted smoke title'));
    await assertJsonResponse('/conversations', 'get', await candidate.request('/conversations'));
    const deleted = await candidate.request(`/conversations/${conversation.id}`, undefined, 'DELETE');
    assert.equal(deleted.status, 200);
    assert.equal((await candidate.request(`/conversations/${conversation.id}`)).status, 404);
  });

  it('protects private answer state with authentication, CSRF, ownership and revision validation', async () => {
    const contract = '/conversations/{conversationId}/messages/{messageId}/interactive-state/{invocationId}';
    const route = '/conversations/missing/messages/67658732-5038-4124-846d-c67a1061d390/interactive-state/missing';
    const url = candidate.base + candidate.prefix + route;
    const state = { revision: 0, values: {} };
    assert.equal((await fetch(url)).status, 401);
    const denied = await fetch(url, {
      method: 'PUT',
      headers: { cookie: candidate.headers.cookie, origin: candidate.base, 'x-gaia-client': 'gaia-web', 'Content-Type': 'application/json' },
      body: JSON.stringify(state),
    });
    assert.equal(denied.status, 403);
    await assertJsonResponse(contract, 'put', denied);

    const invalid = await candidate.request(route, { ...state, revision: -1 }, 'PUT');
    assert.equal(invalid.status, 400);
    await assertJsonResponse(contract, 'put', invalid);
    for (const method of ['get', 'put'] as const) {
      const response = await candidate.request(route, method === 'put' ? state : undefined, method.toUpperCase());
      assert.equal(response.status, 404);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      await assertJsonResponse(contract, method, response);
    }
  });

  it('validates authenticated catalogs and owned resource lists against their response contracts', async () => {
    const routes = [
      '/tools', '/users/me', '/sessions/local-agent', '/notifications', '/connected-devices',
      '/admin/users', '/admin/credential-verification', '/admin/api-keys', '/admin/bot-services', '/admin/allowed-users',
      '/users/me/api-keys', '/users/me/preferences/instructions', '/tasks', '/workspaces/runs', '/integrations/connected',
    ];
    for (const route of routes) {
      const response = await candidate.request(route);
      assert.equal(response.status, 200, route);
      await assertJsonResponse(route, 'get', response);
    }
  });

  it('serves private Activity and assignment settings only in the owner session', async () => {
    for (const route of ['/me/activity', '/me/activity/summary', '/me/activity/continuity', '/me/delegations/capabilities']) {
      const anonymous = await fetch(candidate.base + candidate.prefix + route);
      assert.equal(anonymous.status, 401, route);
      await assertJsonResponse(route, 'get', anonymous);
      const response = await candidate.request(route);
      assert.equal(response.status, 200, route);
      assert.match(response.headers.get('cache-control') ?? '', /no-store/);
      await assertJsonResponse(route, 'get', response);
    }
  });

  it('persists private planning previews, rejects a stale proposal and never starts it implicitly', async () => {
    const route = '/me/activity/continuity';
    const start=await assertJsonResponse<{revision:number;planning:{limit:number}}>(route,'get',await candidate.request(route));
    assert.equal(start.planning.limit,3);
    const choices={action:'planning',revision:start.revision,suggestPlans:true,autoReplan:true,suggestRoutines:false,maxReplans:2};
    const invalid=await candidate.request(route,{...choices,maxReplans:4});
    assert.equal(invalid.status,400);
    await assertJsonResponse(route,'post',invalid);
    const current=await assertJsonResponse<{revision:number;planning:{autoReplan:boolean}}>(route,'post',await candidate.request(route,choices));
    assert.equal(current.planning.autoReplan,true);
    const request = {
      action: 'plan', revision: current.revision, objective: 'Prepare a handover',
      milestones: ['Confirm the source', 'Review the outcome'],
    };
    const preview = await candidate.request(route, request);
    assert.equal(preview.status, 200);
    assert.match(preview.headers.get('cache-control') ?? '', /no-store/);
    const next = await assertJsonResponse<{ revision: number; plan: { id: string; steps: string[] } }>(
      route, 'post', preview,
    );
    assert.deepEqual(next.plan.steps, request.milestones);
    const proposal = { action: 'propose', title: request.objective, planId: next.plan.id, steps: next.plan.steps };
    const stale = await candidate.request(route, { ...proposal, revision: current.revision });
    assert.equal(stale.status, 409);
    await assertJsonResponse(route, 'post', stale);
    const result = await candidate.request(route, { ...proposal, revision: next.revision });
    assert.equal(result.status, 200);
    const saved = await assertJsonResponse<{ proposalId: string }>(route, 'post', result);
    const detail = await candidate.request('/me/delegations/' + saved.proposalId);
    const assignment = await assertJsonResponse<{ status: string }>('/me/delegations/{id}', 'get', detail);
    assert.equal(assignment.status, 'proposed');
  });

  it('validates real request-validation failures across API families', async () => {
    const cases: Array<{ route: string; contract?: string; method?: 'post' | 'put' | 'patch'; body?: unknown }> = [
      { route: '/tasks' },
      { route: '/tasks/00000000-0000-4000-8000-000000000999', contract: '/tasks/{taskId}', method: 'put' },
      { route: '/assistants' },
      { route: '/prompts' },
      { route: '/conversations' },
      { route: '/conversations/00000000-0000-4000-8000-000000000999/messages',
        contract: '/conversations/{conversationId}/messages' },
      { route: '/runs' },
      { route: '/notifications' },
      { route: '/notifications/preferences', method: 'patch' },
      { route: '/notifications/push/endpoints' },
      { route: '/notifications/push/endpoints/unregister' },
      { route: '/connected-devices/enrollments', body: { runtimeKind: 'invalid' } },
      { route: '/images' },
      { route: '/videos' },
      { route: '/audio/speech/tts/synthesize' },
      { route: '/embeddings' },
      { route: '/embeddings/search' },
      { route: '/memories' },
      { route: '/me/delegations/proposals', body: { objective: 'Invalid limit', permission: 'review', changeLimit: -1 } },
      { route: '/me/activity/continuity', body: { action: 'plan', revision: 0, objective: 'Test', userId: 'other' } },
      { route: '/me/delegations/policy', body: { frozen: false, revision: -1 } },
    ];

    for (const { route, contract = route, method = 'post', body = {} } of cases) {
      const response = await candidate.request(route, body, method.toUpperCase());
      assert.equal(response.status, 400, route);
      await assertJsonResponse(contract, method, response);
    }
  });

  it('validates persisted notifications through read, unread, update and archive operations', async () => {
    const created = await candidate.request('/notifications', {
      type: 'contract.audit', title: 'Synthetic notification', preview: 'Disposable contract check.',
    });
    assert.equal(created.status, 201);
    const notification = await assertJsonResponse<{ id: string }>('/notifications', 'post', created);
    const route = `/notifications/${notification.id}`;
    try {
      const retrieved = await candidate.request(route);
      assert.equal(retrieved.status, 200);
      await assertJsonResponse('/notifications/{notificationId}', 'get', retrieved);
      const listed = await candidate.request('/notifications');
      assert.equal(listed.status, 200);
      await assertJsonResponse('/notifications', 'get', listed);
      const updated = await candidate.request(route, { body: 'Updated body' }, 'PATCH');
      assert.equal(updated.status, 200);
      await assertJsonResponse('/notifications/{notificationId}', 'patch', updated);
      for (const action of ['read', 'unread', 'archive']) {
        const response = await candidate.request(`${route}/${action}`, {});
        assert.equal(response.status, 200);
        await assertJsonResponse(`/notifications/{notificationId}/${action}`, 'post', response);
      }
      const readAll = await candidate.request('/notifications/read-all', {});
      assert.equal(readAll.status, 200);
      await assertJsonResponse('/notifications/read-all', 'post', readAll);
    } finally {
      assert.equal((await candidate.request(route, undefined, 'DELETE')).status, 204);
    }
  });

  it('validates a redeemed device and its persisted public details without connecting hardware', async () => {
    const created = await candidate.request('/connected-devices/enrollments', {
      label: 'Synthetic contract device',
      runtimeKind: 'embedded_http',
      transport: 'embedded_http',
    });
    assert.equal(created.status, 201);
    const enrollment = await assertJsonResponse<{ userCode: string }>(
      '/connected-devices/enrollments', 'post', created,
    );
    const redeemed = await fetch(`${candidate.base}${candidate.prefix}/connected-devices/enrollments/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: enrollment.userCode, deviceName: 'Synthetic embedded device', platform: 'test' }),
    });
    assert.equal(redeemed.status, 201);
    const provisioned = (await redeemed.clone().json()) as { deviceId: string; deviceKey: string };
    try {
      await assertJsonResponse('/connected-devices/enrollments/redeem', 'post', redeemed);

      const session = await fetch(`${candidate.base}${candidate.prefix}/connected-devices/embedded/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Device ${provisioned.deviceKey}` },
        body: JSON.stringify({}),
      });
      assert.equal(session.status, 201);
      await assertJsonResponse('/connected-devices/embedded/sessions', 'post', session);
      await assertJsonResponse(
        '/connected-devices/{deviceId}/connections', 'get',
        await candidate.request(`/connected-devices/${provisioned.deviceId}/connections`),
      );

      await assertJsonResponse(
        '/connected-devices/{deviceId}', 'get', await candidate.request(`/connected-devices/${provisioned.deviceId}`),
      );
      await assertJsonResponse('/connected-devices', 'get', await candidate.request('/connected-devices'));
      await assertJsonResponse(
        '/connected-devices/enrollments', 'get', await candidate.request('/connected-devices/enrollments'),
      );
    } finally {
      assert.equal((await candidate.request(`/connected-devices/${provisioned.deviceId}/revoke`, {})).status, 200);
      assert.equal((await candidate.request(`/connected-devices/${provisioned.deviceId}`, undefined, 'DELETE')).status, 204);
    }
  });

  const taskSchedules = [
    { name: 'recurring', schedule: { recurrenceRule: '0 0 0 1 1 *', timezone: 'UTC' } },
    { name: 'relative one-off', schedule: { relative: { amount: 7, unit: 'days' }, timezone: 'UTC' } },
    {
      name: 'absolute one-off',
      schedule: { dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), timezone: 'America/New_York' },
    },
  ];

  for (const { name, schedule } of taskSchedules) {
    it(`validates persisted ${name} tasks through reads, updates and lifecycle changes`, async () => {
      const created = await candidate.request('/tasks', {
        executionMode: 'message',
        deliveryChannels: ['conversation'],
        schedule,
        payload: { kind: 'message', content: [{ type: 'text', text: 'Synthetic future task.' }] },
      });
      assert.equal(created.status, 201);
      const task = await assertJsonResponse<{ id: string }>('/tasks', 'post', created);
      try {
        await assertJsonResponse('/tasks/{taskId}', 'get', await candidate.request(`/tasks/${task.id}`));
        await assertJsonResponse('/tasks', 'get', await candidate.request('/tasks'));
        assert.equal((await candidate.request(`/tasks/${task.id}/pause`, {})).status, 204);
        const resumed = await candidate.request(`/tasks/${task.id}/resume`, {});
        assert.equal(resumed.status, 200);
        await assertJsonResponse('/tasks/{taskId}/resume', 'post', resumed);
        const updated = await candidate.request(`/tasks/${task.id}`, {
          payload: { kind: 'message', content: [{ type: 'text', text: 'Updated synthetic task.' }] },
        }, 'PUT');
        assert.equal(updated.status, 200);
        await assertJsonResponse('/tasks/{taskId}', 'put', updated);
        assert.equal((await candidate.request(`/tasks/${task.id}/cancel`, {})).status, 204);
        await assertJsonResponse('/tasks/{taskId}', 'get', await candidate.request(`/tasks/${task.id}`));
      } finally {
        assert.equal((await candidate.request(`/tasks/${task.id}`, undefined, 'DELETE')).status, 204);
      }
    });
  }

  it('validates persisted API-key metadata before use, after use and after revocation', async () => {
    const created = await candidate.request('/users/me/api-keys', { name: 'OpenAPI key metadata fixture' });
    assert.equal(created.status, 200);
    const credential = await assertJsonResponse<{ apiKey: string }>('/users/me/api-keys', 'post', created);
    const initial = await candidate.request('/users/me/api-keys');
    const rows = (await initial.clone().json()) as Array<{ id: string; name: string }>;
    const key = rows.find(row => row.name === 'OpenAPI key metadata fixture');
    assert(key);
    try {
      await assertJsonResponse('/users/me/api-keys', 'get', initial);
      await assertJsonResponse('/admin/api-keys', 'get', await candidate.request('/admin/api-keys'));
      assert(!Object.hasOwn(key, 'hashedSecret'));
      const catalog = await fetch(`${candidate.base}${candidate.prefix}/models`, {
        headers: { 'x-api-key': credential.apiKey },
      });
      assert.equal(catalog.status, 200);
      const activity = await fetch(candidate.base + candidate.prefix + '/me/activity', {
        headers: { 'x-api-key': credential.apiKey },
      });
      assert.equal(activity.status, 403);
      await assertJsonResponse('/me/activity', 'get', activity);
      await assertJsonResponse('/users/me/api-keys', 'get', await candidate.request('/users/me/api-keys'));
    } finally {
      assert.equal((await candidate.request(`/users/me/api-keys/${key.id}`, undefined, 'DELETE')).status, 204);
    }
    await assertJsonResponse('/users/me/api-keys', 'get', await candidate.request('/users/me/api-keys'));
    await assertJsonResponse('/admin/api-keys', 'get', await candidate.request('/admin/api-keys'));
  });

  it('validates persisted memory timestamps across list, search and update responses', async () => {
    const created = await candidate.request('/memories', { memory: 'Synthetic OpenAPI memory timestamp fixture.' });
    assert.equal(created.status, 200);
    await assertJsonResponse('/memories', 'post', created);
    const listing = await candidate.request('/memories');
    const memories = (await listing.clone().json()) as { memories: Array<{ id: string }> };
    const memory = memories.memories[0];
    assert(memory);
    try {
      await assertJsonResponse('/memories', 'get', listing);
      await assertJsonResponse('/memories', 'get', await candidate.request('/memories?limit=100'));
      const updated = await candidate.request(`/memories/${memory.id}`, { memory: 'Updated synthetic memory.' }, 'PATCH');
      assert.equal(updated.status, 200);
      await assertJsonResponse('/memories/{memoryId}', 'patch', updated);
    } finally {
      assert.equal((await candidate.request(`/memories/${memory.id}`, undefined, 'DELETE')).status, 200);
    }
  });

  async function verifyRunInspection(runId: string) {
    const route = '/runs/' + runId + '/inspection';
    assert.equal((await fetch(candidate.base + candidate.prefix + route)).status, 401);

    const response = await candidate.request(route);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');

    const inspection = await assertJsonResponse<{
      runId: string;
      status: string;
      timeline: Array<{ kind: string; state?: string }>;
    }>('/runs/{runId}/inspection', 'get', response);

    assert.equal(inspection.runId, runId);
    assert.equal(inspection.status, 'completed');
    assert(inspection.timeline.some(event => event.kind === 'state' && event.state === 'completed'));
    assert.doesNotMatch(JSON.stringify(inspection), /Synthetic image fixture|data:image|signedUrl/);
  }

  it('persists image upload through Run intake, streams and replays SSE, and delivers signed media bytes', async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'orange' } })
      .png()
      .toBuffer();
    const created = await candidate.request('/conversations', {
      title: 'SSE and media smoke',
      model: 'video-fixture/seed',
    });
    assert.equal(created.status, 200);
    const conversation = (await created.json()) as { id: string };
    const started = await candidate.request('/runs', {
      conversationId: conversation.id,
      model: 'video-fixture/seed',
      content: [
        { type: 'text', text: 'Synthetic image fixture.' },
        { type: 'image', url: `data:image/png;base64,${png.toString('base64')}` },
      ],
      providerStreamingEnabled: true,
    });
    assert.equal(started.status, 202);
    const { runId } = await assertJsonResponse<{ runId: string }>('/runs', 'post', started);
    const events = await candidate.request(`/runs/${runId}/events`);
    assert.equal(events.status, 200);
    assert.match(events.headers.get('content-type') ?? '', /^text\/event-stream/);
    const stream = await events.text();
    assert(stream.includes('event: run.completed'), stream);
    const sequences = [...stream.matchAll(/^id: (\d+)$/gm)].map((match) => Number(match[1]));
    assert(sequences.length > 1);
    const replay = await candidate.request(`/runs/${runId}/events`, undefined, 'GET', {
      'Last-Event-ID': String(sequences[0]),
    });
    assert.equal(replay.status, 200);
    const replayText = await replay.text();
    assert(replayText.includes('event: run.completed'));
    assert([...replayText.matchAll(/^id: (\d+)$/gm)].every((match) => Number(match[1]) > sequences[0]!));

    await verifyRunInspection(runId);

    const execution = await candidate.request(`/runs/${runId}/execution`);
    assert.equal(execution.status, 200);
    const status = await assertJsonResponse<{
      runId: string;
      consumedToolRounds: number;
      compactions: number;
      recoveryRequired: boolean;
      uncertainToolCallIds: string[];
    }>('/runs/{runId}/execution', 'get', execution);
    assert.equal(status.runId, runId);
    assert(status.consumedToolRounds >= 0);
    assert(status.compactions >= 0);
    assert.equal(status.recoveryRequired, false);
    assert.deepEqual(status.uncertainToolCallIds, []);
    const persistedRun = await assertJsonResponse<Record<string, unknown>>('/runs/{runId}', 'get', await candidate.request(`/runs/${runId}`));
    // The Run DAO preserves nullable lineage columns for ordinary persisted Runs. Worker detail
    // projections instead omit absent identities; these are intentionally distinct wire values.
    for (const field of ['subagentId', 'parentRunId', 'rootRunId']) assert.equal(persistedRun[field], null, field);
    const absentResult = await candidate.request(`/runs/${runId}/tool-results/missing-checkpoint/missing-call`);
    assert.equal(absentResult.status, 404);
    await assertJsonResponse('/runs/{runId}/tool-results/{checkpointId}/{providerCallId}', 'get', absentResult);
    const resume = await candidate.request(`/runs/${runId}/resume`, undefined, 'POST');
    assert.equal(resume.status, 409);
    const resumeFailure = await assertJsonResponse<{ code: string }>('/runs/{runId}/resume', 'post', resume);
    assert.equal(resumeFailure.code, 'run_recovery_not_pending');

    const history = await assertJsonResponse(
      '/conversations/{conversationId}/messages', 'get',
      await candidate.request(`/conversations/${conversation.id}/messages?includeIntermediate=true`),
    );
    function findImage(value: unknown): string | undefined {
      if (!value || typeof value !== 'object') return undefined;
      const item = value as Record<string, unknown>;
      if (item.type === 'image' && typeof item.mediaId === 'string') return item.mediaId;
      return Object.values(item).map(findImage).find(Boolean);
    }
    const mediaId = findImage(history);
    assert(mediaId);
    const metadata = await candidate.request(`/media/${mediaId}`);
    assert.equal(metadata.status, 200);
    const media = await assertJsonResponse<{ signedUrl: string }>('/media/{id}', 'get', metadata);
    assert.equal(new URL(media.signedUrl).origin, candidate.base);
    const downloaded = await fetch(media.signedUrl);
    assert.equal(downloaded.status, 200);
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), png);
    const range = await fetch(media.signedUrl, { headers: { Range: 'bytes=0-7' } });
    assert.equal(range.status, 206);
    assert.equal(range.headers.get('content-range'), `bytes 0-7/${png.length}`);
    assert.deepEqual(Buffer.from(await range.arrayBuffer()), png.subarray(0, 8));
    const head = await fetch(media.signedUrl, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    // The Run's durable content still references this media; deletion is protected.
    assert.equal((await candidate.request(`/media/${mediaId}`, undefined, 'DELETE')).status, 409);
    assert.equal((await candidate.request(`/conversations/${conversation.id}`, undefined, 'DELETE')).status, 200);
  });
  // Last: exhaust only this disposable backend's local limiter after persisted resources are cleaned up.
  it('documents the real shared IP limit, including webhook and documentation rejection, without throttling health', async () => {
    let response: Response | undefined;
    for (let count = 0; count <= 1000; count++) {
      response = await fetch(`${candidate.base}${candidate.prefix}/docs/config.js`);
      await response.arrayBuffer();
      if (response.status === 429) break;
      assert.equal(response.status, 200);
    }
    assert.equal(response?.status, 429);

    for (const route of ['/models', '/docs/config.js', '/webhooks/github', '/code-reviews/webhooks/github']) {
      const method = route.endsWith('/github') ? 'post' : 'get';
      const rejected = await fetch(`${candidate.base}${candidate.prefix}${route}`, { method: method.toUpperCase() });
      assert.equal(rejected.status, 429, route);
      assert.equal(rejected.headers.get('x-ratelimit-limit'), '1000');
      assert.equal(rejected.headers.get('x-ratelimit-remaining'), '0');
      assert(Number(rejected.headers.get('retry-after')) > 0);
      assert(Number(rejected.headers.get('x-ratelimit-reset')) > 0);
      await assertJsonResponse(route, method, rejected);
    }
    const head = await fetch(`${candidate.base}${candidate.prefix}/media/content/synthetic-id`, { method: 'HEAD' });
    assert.equal(head.status, 429);
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    for (const route of ['/', '/health', '/health/live', '/health/ready', '/.well-known/jwks.json']) {
      const probe = await fetch(`${candidate.base}${route}`);
      assert.equal(probe.status, 200, route);
      await probe.arrayBuffer();
    }
  });
});
