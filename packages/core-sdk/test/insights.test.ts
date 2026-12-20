import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InsightsClient } from '../src/clients/InsightsClient';
import { InsightActions } from '../src/models/insights/Insight';

test('mail briefings use explicit owner opt-in with local schedule and bounded Inbox count', async () => {
  const path = '/me/insights/mail-briefings';
  const input = {
    provider: 'microsoft', providerAccountId: 'work', lookbackHours: 12,
    timeZone: 'America/New_York', localTime: '10:30', weekdaysOnly: true,
  } as const;
  const created = { ...input, id: 'schedule', status: 'scheduled' };
  const client = new InsightsClient({
    async request(url, init) {
      if (init.method === 'DELETE') {
        assert.equal(url, path + '/items/schedule');
        return Response.json({ cancelled: true });
      }
      assert.equal(url, path);
      if (init.method === 'GET') return Response.json({ items: [{ ...created, status: 'available', unread: 12, partial: false }] });
      assert.equal(init.method, 'POST');
      assert.deepEqual(JSON.parse(String(init.body)), input);
      return Response.json(created);
    },
  });
  assert.deepEqual(await client.scheduleMailBriefing(input), created);
  assert.equal((await client.mailBriefings()).items[0].unread, 12);
  assert.deepEqual(await client.cancelMailBriefing('schedule'), { cancelled: true });
  assert.throws(() => client.cancelMailBriefing('../other'), TypeError);
});

test('mail follow-ups use owner-only Insights requests with exact recipient, message and deadline', async () => {
  const path = '/me/insights/mail-follow-ups';
  const input = {
    provider: 'microsoft', providerAccountId: 'work', messageId: 'sent', version: 'c1',
    expectedEmail: 'owner@example.test', dueAt: '2027-01-01T19:00:00.000Z', timeZone: 'America/New_York',
  } as const;
  const created = { ...input, id: 'watch', status: 'waiting' };
  const client = new InsightsClient({
    async request(url, init) {
      if (init.method === 'DELETE') {
        assert.equal(url, path + '/items/watch');
        return Response.json({ cancelled: true });
      }
      assert.equal(url, path);
      if (init.method === 'GET') return Response.json({ items: [created] });
      assert.equal(init.method, 'POST');
      assert.deepEqual(JSON.parse(String(init.body)), input);
      return Response.json(created);
    },
  });
  assert.deepEqual(await client.followMail(input), created);
  assert.deepEqual((await client.mailFollowUps()).items, [created]);
  assert.deepEqual(await client.cancelMailFollowUp('watch'), { cancelled: true });
  assert.throws(() => client.cancelMailFollowUp('../other'), TypeError);
});

test('situation edits are revision checked and keep the selected project, Assistant and zero limit', async () => {
  const scope = { projectId: 'project', assistantId: 'assistant' };
  const commands: unknown[] = [];
  const client = new InsightsClient({
    async request(path, init) {
      assert.equal(path, '/me/insights/continuity');
      commands.push(JSON.parse(String(init.body)));
      return Response.json({ situations: [], investigationLimit: 0 });
    },
  });
  const edit = {
    ...scope,
    revision: 7,
    action: 'situation_link',
    id: 'goal',
    itemId: 'item',
    decision: 'exclude',
  } as const;
  const budget = { ...scope, revision: 8, action: 'settings', investigationLimit: 0 } as const;
  assert.deepEqual((await client.updateContinuity(edit)).situations, []);
  assert.equal((await client.updateContinuity(budget)).investigationLimit, 0);
  const link = { ...edit, revision: 9, decision: 'confirm', relation: 'blocks', itemRevision: 3 } as const;
  await client.updateContinuity(link);
  assert.deepEqual(commands, [edit, budget, link]);
});

test('uses account scheduling hours in the revision-checked continuity contract', async () => {
  const timeZone = 'America/New_York';
  const workSchedule = [{ day: 6, start: '22:00', end: '04:00' }];
  const client = new InsightsClient({
    async request(path, init) {
      assert.equal(path, '/me/insights/continuity');
      assert.deepEqual(JSON.parse(String(init.body)), {
        action: 'settings',
        revision: 12,
        timeZone,
        workSchedule,
      });
      return Response.json({ revision: 13, timeZone, workSchedule });
    },
  });
  const updated = await client.updateContinuity({ action: 'settings', revision: 12, timeZone, workSchedule });
  assert.equal(updated.timeZone, timeZone);
  assert.deepEqual(updated.workSchedule, workSchedule);
});

test('round trips estimates and a call-bound answer without reissuing a voice offer', async () => {
  const payloads: unknown[] = [];
  const client = new InsightsClient({
    async request(path, init) {
      payloads.push(JSON.parse(String(init.body)));
      if (path.endsWith('/voice')) return Response.json({ announcement: null, briefing: 'Two updates.' });
      return Response.json({
        spokenBriefings: true,
        briefingLength: 'brief',
        goals: [],
        situations: [{ outlook: { summary: 'On track' } }],
      });
    },
  });
  const edit = {
    revision: 3,
    action: 'save_goal',
    title: 'Test',
    state: 'active',
    targetAt: null,
    steps: [{ label: 'Check release', minutes: 120, done: false }],
  } as const;
  const body = { ...edit, steps: [...edit.steps] };
  assert.equal((await client.updateContinuity(body)).situations?.[0].outlook?.summary, 'On track');
  const reply = { offerId: 'ticket', answer: 'accept', sessionId: 'call', conversationId: 'chat' } as const;
  assert.equal((await client.voice(reply)).briefing, 'Two updates.');
  assert.deepEqual(payloads, [body, reply]);
});

test('Preview accepts each supported operation without submitting a confirmation', async () => {
  const requests: string[] = [];
  const client = new InsightsClient({
    async request(path, init) {
      assert.equal(path, '/me/insights/card/actions/preview');
      const payload = JSON.parse(String(init.body));
      assert.equal(payload.revision, 4);
      requests.push(payload.action);
      return Response.json({});
    },
  });
  for (const action of InsightActions) await client.preview('card', { action, revision: 4 });
  assert.deepEqual(requests, InsightActions);
});

test('Insights uses owner routes with explicit revision, channel and preview details', async () => {
  const signal = new AbortController().signal;
  const options = { signal, token: 'fixture', headers: { 'x-request-id': 'test' } };
  const calls: Array<[string, unknown]> = [];
  const client = new InsightsClient({
    async request(path, init, token) {
      assert.equal(token, options.token);
      assert.equal(init.signal, signal);
      const headers = new Headers(init.headers);
      assert.equal(headers.get('x-request-id'), 'test');
      if (init.body) assert.equal(headers.get('content-type'), 'application/json');
      calls.push([init.method + ' ' + path, init.body ? JSON.parse(String(init.body)) : undefined]);
      return Response.json({});
    },
  });
  const edit = { revision: 9, briefingTime: null, push: false, dailyModelLimit: 0, clarifyDates: true };
  const scope = { projectId: 'a b', assistantId: 'atlas' };
  await client.catchUp(scope, options);
  await client.acknowledge({ ...scope, checkpoint: 'a'.repeat(64) }, options);
  await client.quiet({ ...scope, preview: { dailyLimit: 0 } }, options);
  await client.status(options);
  await client.preferences(options);
  await client.update(edit, options);
  await client.sources(options);
  await client.sources({ ...options, destinationsOnly: true });
  await client.list({ ...scope, history: true, after: 'cursor' }, options);
  await client.briefing({}, options);
  await client.get('a b', options);
  await client.evidence('a b', options);
  await client.response('a b', { action: 'acknowledge', revision: 3 }, options);
  await client.response('a b', { action: 'received', revision: 3, notificationId: 'notice' }, options);
  await client.feedback('a b', { action: 'dismiss', revision: 3 }, options);
  await client.refresh(scope, options);
  await client.clear(options);
  await client.preview('a b', { revision: 3, action: 'draft' }, options);
  await client.confirm('a b', { revision: 3, previewId: 'approved' }, options);
  await client.voice({ conversationId: 'chat', sessionId: 'session' }, options);
  assert.deepEqual(calls, [
    ['GET /me/insights/catch-up?projectId=a+b&assistantId=atlas', undefined],
    ['POST /me/insights/catch-up/acknowledge', { ...scope, checkpoint: 'a'.repeat(64) }],
    ['POST /me/insights/quiet', { ...scope, preview: { dailyLimit: 0 } }],
    ['GET /me/insights/status', undefined],
    ['GET /me/insights/preferences', undefined],
    ['PATCH /me/insights/preferences', edit],
    ['GET /me/insights/sources', undefined],
    ['GET /me/insights/sources?destinationsOnly=true', undefined],
    ['GET /me/insights?projectId=a+b&assistantId=atlas&history=true&after=cursor', undefined],
    ['GET /me/insights/briefing', undefined],
    ['GET /me/insights/a%20b', undefined],
    ['GET /me/insights/a%20b/evidence', undefined],
    ['POST /me/insights/a%20b/response', { action: 'acknowledge', revision: 3 }],
    ['POST /me/insights/a%20b/response', { action: 'received', revision: 3, notificationId: 'notice' }],
    ['POST /me/insights/a%20b/feedback', { action: 'dismiss', revision: 3 }],
    ['POST /me/insights/refresh', scope],
    ['DELETE /me/insights/history', undefined],
    ['POST /me/insights/a%20b/actions/preview', { action: 'draft', revision: 3 }],
    ['POST /me/insights/a%20b/actions', { revision: 3, previewId: 'approved' }],
    ['POST /me/insights/voice', { conversationId: 'chat', sessionId: 'session' }],
  ]);
});

test('Insights rejects malformed IDs and never retries a conflicting confirmation', async () => {
  let attempts = 0;
  const client = new InsightsClient({
    async request() {
      attempts++;
      return Response.json({ error: 'Stale preview' }, { status: 409 });
    },
  });
  for (const id of ['', '..', '.', 'x/y', 'x\\y']) assert.throws(() => client.get(id), TypeError);
  assert.equal(attempts, 0);
  await assert.rejects(client.confirm('safe', { revision: 1, previewId: 'obsolete' }), {
    status: 409,
    message: 'Stale preview',
  });
  assert.equal(attempts, 1);
});
