import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
const fixture = JSON.parse(await readFile(process.env.GAIA_INSIGHTS_FIXTURE_FILE!, 'utf8'));
const base = fixture.GAIA_INSIGHTS_FIXTURE_API;
assert.equal(new URL(base).hostname, '127.0.0.1');
assert.equal(fixture.email, 'insights-test@example.invalid');
async function request(path: string, body?: object, method = body ? 'POST' : 'GET') {
  const result = await fetch(base + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + fixture.GAIA_INSIGHTS_FIXTURE_TOKEN,
      'content-type': 'application/json',
    },
    body: body && JSON.stringify(body),
  });
  assert.ok(result.ok, path + ' ' + result.status);
  return result.status === 204 ? {} : result.json();
}
const root = '/me/insights';
const preference = root + '/preferences';
const prefs = await request(preference);
const title = 'I will review the cobalt rehearsal tomorrow.';
const alerts = async () =>
  (await request('/notifications')).notifications.filter(
    (n: { type: string }) => n.type === 'insight.available',
  );
const baseline = (await alerts()).length;
const now = new Date();
const local = now.toISOString().slice(11, 16);
try {
  await request('/memories', { memory: title });
  const held = await request(
    preference,
    {
      revision: prefs.revision,
      focusUntil: new Date(Date.now() + 3600000).toISOString(),
      level: 'minimal',
      timeZone: 'UTC',
      toast: true,
      push: false,
      quietStart: '00:00',
      quietEnd: '00:00',
      briefingTime: local,
    },
    'PATCH',
  );
  assert.deepEqual((await request('/notifications/preferences')).categories.insights, {
    toast: true,
    push: false,
  });
  await sleep(4200);
  assert.equal((await alerts()).length, baseline);
  const quiet = await request(root + '/quiet', {});
  assert.ok(quiet.reasons.some((reason: { code: string }) => reason.code === 'focus'));
  const settings = await request(preference, { revision: held.revision, focusUntil: null }, 'PATCH');
  for (let i = 0; i < 25 && (await alerts()).length === baseline; i++) await sleep(1000);
  const current = await alerts();
  assert.equal(current.length, baseline + 1);
  assert.equal(current[0].action.type, 'open_insight');
  assert.equal(current[0].action.href, '/insights');
  assert.ok(!JSON.stringify(current[0]).includes('cobalt'));
  assert.ok(
    (await request(root + '/briefing')).items.some((item: { summary: string }) => item.summary === title),
  );
  await request(root + '/refresh', {});
  await sleep(4000);
  assert.equal((await alerts()).length, baseline + 1);
  await request(preference, { revision: settings.revision, paused: true }, 'PATCH');
  assert.equal((await request(root)).items.length, 0);
  console.log(
    'PASS focus hold and resume, private scheduled briefing, notification preferences, deduplication, pause',
  );
} finally {
  const latest = await request(preference);
  await request(preference, { ...prefs, revision: latest.revision }, 'PATCH');
  const memory = (await request('/memories')).memories.find((m: { content: string }) => m.content === title);
  if (memory) await request('/memories/' + memory.id, undefined, 'DELETE');
}
