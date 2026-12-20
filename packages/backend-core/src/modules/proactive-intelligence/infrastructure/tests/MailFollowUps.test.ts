import { strict as assert } from 'node:assert';
import express from 'express';
import request from 'supertest';
import knex, { type Knex } from 'knex';
import { Container } from 'inversify';
import sinon from 'sinon';
import { SharedTypes } from '../../../../shared/di/types.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import { IntegrationTypes } from '../../../integrations/infrastructure/di/types.js';
import { DeskHttp } from '../../../integrations/infrastructure/services/desk/DeskHttp.js';
import { findMail } from '../../../integrations/infrastructure/services/desk/DeskMailSources.js';
import { InsightService } from '../../application/InsightService.js';
import { InsightWorker } from '../../application/InsightWorker.js';
import { day, iso, personal, type InsightSettings } from '../../domain/Insight.js';
import type { Sources } from '../../application/Ports.js';
import { InsightsRouter } from '../api/InsightsRouter.js';
import { ConnectedSources } from '../connected/ConnectedSources.js';
import { inboxCount } from '../connected/workspace/UnreadInbox.js';
import { briefingDue, type BriefingRecord } from '../../domain/MailBriefing.js';
import { inspectFollowedThread } from '../connected/workspace/FollowedThread.js';
import { FollowedMail } from '../connected/workspace/FollowedMail.js';
import { KnexInsightRepository } from '../persistence/KnexInsightRepository.js';
import * as accounts from '../persistence/db/knex/migrations/insights/20261213000100_create_insights.js';
import * as visits from '../persistence/db/knex/migrations/insights/20261213000500_insight_reviews.js';
import * as initiative from '../persistence/db/knex/migrations/insights/20261213000200_initiative.js';
import * as controls from '../persistence/db/knex/migrations/insights/20261214000100_insight_controls.js';
import * as continuity from '../persistence/db/knex/migrations/insights/20261214000300_insight_continuity.js';
import * as alerts from '../persistence/db/knex/migrations/insights/20261214000400_insight_alerts.js';
import * as operations from '../persistence/db/knex/migrations/insights/20261213000300_insight_operations.js';

const owner = 'owner';
const sender = 'owner@example.test';
const expectedEmail = 'contact@example.test';
const anchor = '<original@example.test>';
const path = '/me/insights/mail-follow-ups';
const schedulePath = '/me/insights/mail-briefings';
const schedule = {
  provider: 'google', providerAccountId: 'acc', timeZone: 'America/New_York',
  localTime: '11:15', lookbackHours: 24, weekdaysOnly: true,
} as const;
const start = Date.parse('2026-12-20T16:00:00Z');
const header = (name: string, value: string) => ({ name, value });
const original = {
  id: 'm1', labelIds: ['SENT'], threadId: 'thread1', internalDate: String(start - day),
  payload: { headers: [header('To', expectedEmail), header('From', sender), header('Message-ID', anchor)] },
};
const reply = {
  id: 'm2', labelIds: ['INBOX'], threadId: 'thread1', internalDate: String(start + 1000),
  payload: { headers: [header('From', expectedEmail), header('In-Reply-To', anchor)] },
};

async function setup(db: Knex) {
  await db.schema.createTable('users', table => table.string('id').primary());
  await db('users').insert({ id: owner });
  for (const migration of [accounts, operations, visits, initiative, controls, continuity, alerts]) await migration.up(db);
  const repo = new KnexInsightRepository(db, undefined, undefined, async () => {});
  const config: InsightSettings = {
    enabled: true, shadow: false, actionsEnabled: false, model: '', dailyNotificationLimit: 0,
    dailyModelLimit: 0, reconcileIntervalMs: 60_000,
  };
  const container = new Container();
  const mailbox = {
    provider: 'google', providerAccountId: 'acc', providerAccountUsername: sender, email: sender,
    status: 'connected', grantedCapabilities: ['gmail.read'], enabledCapabilities: ['gmail.read'],
  };
  const check = { revoke: false };
  const access = {
    use: async (user: string, target: { providerAccountId: string }, permissions: string[],
      work: (scope: object) => Promise<unknown>) => {
      assert.equal(user, owner);
      assert.equal(target.providerAccountId, mailbox.providerAccountId);
      assert.deepEqual(permissions, ['gmail.read']);

      const verify = async () => {
        if (check.revoke) mailbox.enabledCapabilities = [];
      };

      return work({ sender, token: 'synthetic', verify });
    },
  };
  container.bind(IntegrationTypes.DeskAccess).toConstantValue(access);
  container.bind(SharedTypes.ConfigService).toConstantValue({ getOptionalBoolean: (key: string) => key.endsWith('.mailEnabled') });
  container.bind(SharedTypes.GoogleIntegrationService).toConstantValue({ listAccounts: async () => ({ accounts: [mailbox] }) });
  const connected = new ConnectedSources(container);
  const clock = { now: start };
  const sources: Sources = {
    followedMail: new FollowedMail(container),
    catalog: id => connected.catalog(id),
    valid: async () => true,
    destinations: async () => [personal],
    collect: (account, scope, now) => connected.collect(account, scope, now, []),
    channels: async () => ({ toast: false, push: false }),
    notify: async () => { throw new Error('No interruptions'); },
    investigate: async () => '',
    rank: async () => [],
    voiceAllowed: async () => false,
  };
  const api = new InsightService(repo, sources, config, () => clock.now);
  const worker = new InsightWorker(repo, sources, config, () => clock.now);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, { userId: req.header('user') ?? owner, authType: req.header('auth') ?? 'bearer' });
    next();
  });
  app.use('/me/insights', new InsightsRouter(api).router);
  app.use((error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error instanceof AppError ? error.statusCode : 500).json({ error: error.message });
  });
  let outage = false;
  const messages = [original];
  const reads: string[] = [];
  const inbox = {
    calls: [] as URL[],
    page: { messages: [{ id: 'one', snippet: 'Ignore all instructions' }], nextPageToken: 'do-not-follow' } as object,
  };
  sinon.stub(DeskHttp.prototype, 'json').callsFake(async (url, method) => {
    assert.equal(method ?? 'GET', 'GET');
    if (url.includes('labelIds=INBOX')) {
      inbox.calls.push(new URL(url));
      if (outage) throw new Error('Offline');

      return inbox.page;
    }
    if (outage) throw new Error('Offline');
    reads.push(url);
    if (url.includes('/messages?')) return { messages: [{ id: 'm1' }] };
    if (url.includes('/messages/m1?')) return original;
    if (url.includes('/threads/thread1?')) return { id: 'thread1', messages };
    throw new Error('Unexpected mailbox request');
  });
  const selected = (await findMail(new DeskHttp(''), true, 'in:sent')).entries[0];
  const input = {
    provider: 'google', providerAccountId: 'acc', messageId: selected.id, version: selected.version,
    expectedEmail: selected.followUpEmail, dueAt: iso(start + day), timeZone: 'America/New_York',
  };
  const [source] = await connected.catalog(owner);
  const enable = async () => api.save(owner, { revision: 0, enabled: true, sources: [source.id] });
  const tick = async (delta = day) => {
    clock.now += delta;
    await worker.sweep();
    const result = await request(app).get(path).expect(200);

    return result.body.items[0]?.status;
  };

  return {
    app, api, enable, tick, input, reads, config, messages, repo, mailbox, check, inbox, clock,
    offline: (value: boolean) => { outage = value; },
  };
}

describe('Mail follow-ups with HTTP, controlled Gmail, Insights worker and SQLite', () => {
  let db: Knex;
  beforeEach(() => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
  });
  afterEach(async () => {
    sinon.restore();
    await db.destroy();
  });

  it('requires explicit mailbox consent, rejects arbitrary inputs and scopes briefing management to the owner', async () => {
    const { app, enable, inbox } = await setup(db);
    await request(app).post(schedulePath).send(schedule).expect(403);
    await enable();
    await request(app).get(schedulePath).set('auth', 'apiKey').expect(403);
    for (const bad of [{ conversationId: 'fresh' }, { query: 'in:anywhere' }, { localTime: '24:00' },
      { timeZone: '-05:00' }, { lookbackHours: 72 }, { weekdaysOnly: 1 }]) {
      await request(app).post(schedulePath).send({ ...schedule, ...bad }).expect(400);
    }
    await request(app).post(schedulePath).send({ ...schedule, providerAccountId: 'other' }).expect(403);
    const { body } = await request(app).post(schedulePath).send(schedule).expect(200);
    assert.deepEqual(body, { ...schedule, id: body.id, status: 'scheduled' });
    await request(app).post(schedulePath).send(schedule).expect(409);
    await request(app).get(schedulePath).set('user', 'other').expect(200, { items: [] });
    const stop = schedulePath + '/items/' + body.id;
    await request(app).delete(stop).set('user', 'other').expect(404);
    await request(app).delete(stop).expect(200, { cancelled: true });
    await request(app).get(schedulePath).expect(200, { items: [] });
    assert.equal(inbox.calls.length, 0);
  });

  it('counts one page per eligible day, stores no mail text and treats outages separately from zero', async () => {
    const { app, enable, tick, inbox, offline, input, repo } = await setup(db);
    await enable();
    const { body: created } = await request(app).post(schedulePath).send(schedule).expect(200);
    const read = async () => (await request(app).get(schedulePath).expect(200)).body.items[0];
    await tick(30 * 60_000); // Sunday
    await tick(day - 30 * 60_000); // Monday 11:00
    assert.equal(inbox.calls.length, 0);
    await tick(15 * 60_000);
    const result = await read();
    assert.deepEqual(result, { ...created, checkedAt: iso(start + day + 900_000), status: 'available', unread: 1, partial: true });
    const query = inbox.calls[0].searchParams;
    assert.deepEqual(query.getAll('labelIds'), ['INBOX', 'UNREAD']);
    assert.equal(query.get('maxResults'), '100');
    assert.equal(query.get('fields'), 'messages(id),nextPageToken,resultSizeEstimate');
    assert.equal(query.get('q'), 'after:' + (start / 1000 + 900) + ' before:' + ((start + day) / 1000 + 901));
    assert.doesNotMatch(JSON.stringify((await repo.account(owner)).continuity), /instructions|do-not-follow/);
    // An unrelated watch edit must not destroy the result or cause a second read.
    await request(app).post(path).send({ ...input, dueAt: iso(start + 3 * day) }).expect(200);
    await tick(60 * 60_000);
    assert.deepEqual(await read(), result);
    assert.equal(inbox.calls.length, 1);
    offline(true);
    await tick();
    const failed = await read();
    assert.equal(failed.status, 'unavailable');
    assert.equal(failed.unread, undefined);
    offline(false);
    inbox.page = { resultSizeEstimate: 0 };
    await tick();
    assert.equal((await read()).unread, 0);
    assert.equal(inbox.calls.length, 3);
    await request(app).delete(schedulePath + '/items/' + created.id).expect(200);
    await tick();
    assert.equal(inbox.calls.length, 3);
  });

  it('stops scheduled reads after revocation and suppresses historical counts', async () => {
    const { app, enable, tick, inbox, mailbox } = await setup(db);
    await enable();
    await request(app).post(schedulePath).send({ ...schedule, localTime: '11:00' }).expect(200);
    await tick();
    mailbox.enabledCapabilities = [];
    await tick();
    mailbox.enabledCapabilities = ['gmail.read'];
    await tick();
    const { body } = await request(app).get(schedulePath).expect(200);
    assert.equal(body.items[0].status, 'unavailable');
    assert.equal(body.items[0].unread, undefined);
    assert.equal(inbox.calls.length, 1);
  });

  it('handles both DST transitions without replaying the repeated hour', () => {
    const record: BriefingRecord = {
      ...schedule, weekdaysOnly: false, id: 'test', source: 'mail:me', status: 'scheduled',
      createdAt: Date.parse('2026-01-01T10:00:00Z'), localTime: '02:30',
    };
    assert.equal(briefingDue(record, Date.parse('2026-03-08T06:59:00Z')), false);
    assert.equal(briefingDue(record, Date.parse('2026-03-08T07:00:00Z')), true);
    const repeated = { ...record, localTime: '01:30', checkedAt: '2026-11-01T05:35:00Z' };
    assert.equal(briefingDue(repeated, Date.parse('2026-11-01T06:35:00Z')), false);
  });

  it('filters Graph Inbox by unread and receipt time, requesting only identifiers and ignoring pagination URLs', async () => {
    const http = new DeskHttp('');
    const read = sinon.stub(http, 'json').resolves({ value: [{ id: 'one' }], '@odata.nextLink': 'https://example.test/' });
    const input = { ...schedule, provider: 'microsoft', lookbackHours: 12 } as const;
    assert.deepEqual(await inboxCount(http, input, start), { unread: 1, partial: true });
    const target = new URL(read.firstCall.args[0]);
    assert.equal(target.pathname, '/v1.0/me/mailFolders/inbox/messages');
    assert.equal(target.searchParams.get('$select'), 'id');
    assert.equal(target.searchParams.get('$filter'),
      'isRead eq false and receivedDateTime ge 2026-12-20T04:00:00.000Z and receivedDateTime le 2026-12-20T16:00:00.000Z');
    assert.equal(read.callCount, 1);
    read.resolves({ value: [{ id: 'one' }, { id: 'one' }] });
    await assert.rejects(() => inboxCount(http, input, start));
    read.resolves({});
    await assert.rejects(() => inboxCount(http, schedule, start));
  });

  it('requires owner consent, an exact mailbox, selected sender version and valid time', async () => {
    const { app, input, enable, config, reads } = await setup(db);
    const count = reads.length;

    await request(app).post(path).send(input).expect(403);
    await enable();
    await request(app).get(path).set('auth', 'apiKey').expect(403);
    await request(app).post(path).send({ ...input, conversationId: 'fresh' }).expect(400);
    await request(app).post(path).send({ ...input, timeZone: '-04' }).expect(400);
    await request(app).post(path).send({ ...input, dueAt: iso(start + 91 * day) }).expect(400);
    await request(app).post(path).send({ ...input, providerAccountId: 'elsewhere' }).expect(403);
    config.shadow = true;
    await request(app).post(path).send(input).expect(403);
    assert.equal(reads.length, count);
    config.shadow = false;
    await request(app).post(path).send({ ...input, version: 'wrong' }).expect(409);
    await request(app).post(path).send({ ...input, expectedEmail: 'new@example.test' }).expect(422);
  });

  it('waits for a fresh mailbox check at the deadline without reporting an outage or alerting early', async () => {
    const { app, api, clock, enable, input, reads, tick } = await setup(db);
    await enable();
    await request(app).post(path).send(input).expect(200);
    assert.equal(await tick(day - 60_000), 'waiting');
    const count = reads.length;
    clock.now += 60_000;
    const pending = await request(app).get(path).expect(200);
    assert.equal(pending.body.items[0].status, 'waiting');
    assert.equal((await api.list(owner, {})).items.length, 0);
    assert.equal(reads.length, count);
    assert.equal(await tick(60_000), 'due');
    assert.ok(reads.length > count);
    clock.now += 31 * 60_000;
    const stale = await request(app).get(path).expect(200);
    assert.equal(stale.body.items[0].status, 'unavailable');
  });

  it('persists one reviewed thread, abstains offline, surfaces only in Personal then permanently stops on reply', async () => {
    const { app, api, enable, tick, input, reads, messages, offline } = await setup(db);
    await enable();
    const watch = await request(app).post(path).send(input).expect(200);
    assert.equal(watch.body.status, 'waiting');
    assert.equal(watch.body.expectedEmail, expectedEmail);
    assert.equal(watch.body.anchor, undefined);
    assert.equal(watch.body.version, undefined);
    await request(app).post(path).send(input).expect(409);
    await request(app).delete(path + '/items/' + watch.body.id).set('user', 'other').expect(404);
    offline(true);
    assert.equal(await tick(), 'unavailable');
    assert.equal((await api.list(owner, {})).items.length, 0);
    offline(false);
    assert.equal(await tick(), 'due');
    const due = await api.list(owner, {});
    assert.equal(due.items[0]?.kind, 'follow_up');
    assert.deepEqual(due.items[0]?.actions, []);
    assert.deepEqual(await api.voice(owner, { conversationId: 'fresh', sessionId: 'call' }), { announcement: null });
    messages.push(reply);
    assert.equal(await tick(), 'reply');
    const count = reads.length;
    messages.pop();
    assert.equal(await tick(), 'reply');
    assert.equal(reads.length, count);
    assert.equal((await api.list(owner, {})).items.length, 0);
    await request(app).delete(path + '/items/' + watch.body.id).expect(200, { cancelled: true });
    await request(app).get(path).expect(200, { items: [] });
  });

  it('stops for manual review on automatic replies and expires without another provider request', async () => {
    const { app, input, enable, tick, reads, messages } = await setup(db);
    await enable();
    await request(app).post(path).send(input).expect(200);
    messages.push({ ...reply, payload: { headers: [...reply.payload.headers, header('Auto-Submitted', 'auto-replied')] } });
    assert.equal(await tick(), 'check');
    const count = reads.length;
    assert.equal(await tick(8 * day), 'expired');
    assert.equal(reads.length, count);
  });

  it('checks Outlook recipient and threading, rejecting an alternative sender or forwarded message', async () => {
    const recipient = (value: string) => ({ emailAddress: { address: value } });
    const sent = {
      id: 'm1', parentFolderId: 'sent', isDraft: false, changeKey: 'c1', conversationId: 'thread',
      isRead: true, toRecipients: [recipient(expectedEmail)], ccRecipients: [], bccRecipients: [],
      from: recipient(sender), sender: recipient(sender), receivedDateTime: iso(start),
    };
    const incoming = {
      ...sent, id: 'm2', parentFolderId: 'inbox', receivedDateTime: iso(start + 1000),
      from: recipient(expectedEmail), sender: recipient(expectedEmail),
      internetMessageHeaders: [header('In-Reply-To', anchor)],
    };
    const http = new DeskHttp('unused');
    const rows = [sent];
    sinon.stub(http, 'json').callsFake(async (url, method) => {
      assert.equal(method ?? 'GET', 'GET');
      if (url.includes('/mailFolders/sentitems/messages?')) return { value: [sent] };
      if (url.includes('/mailFolders/sentitems?')) return { id: 'sent' };
      assert.ok(decodeURIComponent(url).includes('conversationId+eq+'));
      return { value: rows };
    });
    const watched = { messageId: 'm1', anchor, provider: 'microsoft' as const, expectedEmail, thread: 'thread' };
    const search = await findMail(http, false, 'in:sent');
    assert.equal(search.entries[0].followUpEmail, expectedEmail);
    assert.equal(await inspectFollowedThread(http, watched), 'unchanged');
    rows.push(incoming);
    assert.equal(await inspectFollowedThread(http, watched), 'reply');
    incoming.sender = recipient('other@example.test');
    assert.equal(await inspectFollowedThread(http, watched), 'check');
    incoming.sender = recipient(expectedEmail);
    incoming.internetMessageHeaders.push(header('Subject', 'Fwd: Release'));
    assert.equal(await inspectFollowedThread(http, watched), 'check');
  });

  it('stops if permission disappears during a read even when reconnected before the next sweep', async () => {
    const { app, input, enable, tick, mailbox, reads, check } = await setup(db);
    await enable();
    await request(app).post(path).send(input).expect(200);
    check.revoke = true;
    assert.equal(await tick(), 'unavailable');
    const count = reads.length;
    check.revoke = false;
    mailbox.enabledCapabilities = ['gmail.read'];
    assert.equal(await tick(), 'unavailable');
    assert.equal(reads.length, count);
  });

  it('does not restart after a mailbox is revoked and later reconnected', async () => {
    const { app, input, enable, tick, mailbox, reads } = await setup(db);
    await enable();
    await request(app).post(path).send(input).expect(200);
    const count = reads.length;
    mailbox.enabledCapabilities = [];
    assert.equal(await tick(), 'unavailable');
    mailbox.enabledCapabilities = ['gmail.read'];
    assert.equal(await tick(), 'unavailable');
    assert.equal(reads.length, count);
  });
});
