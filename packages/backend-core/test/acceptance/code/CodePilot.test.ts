import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionJournal } from './fixtures/SessionJournal.ts';
import {
  authorizeCode,
  canReviewRevision,
  codeProfile,
} from '../../../src/modules/code/domain/CodeProfile.ts';
import { evidence, repair, fixturePatch } from './fixtures/calendar.ts';

const card = {
  owner: 'alice',
  chat: 'personal',
  target: 'calendar',
  requestId: 'card',
  prompt: 'Fix calendar',
};
const grant = [codeProfile.functionName, 'personal_mail'];
const policy = {
  enabled: true,
  entitled: true,
  durable: true,
  model: 'fixture',
  availableModels: ['fixture'],
  grants: { installation: grant, account: grant, session: grant, executor: grant },
};
const review = {
  base: 'base',
  revision: 'A',
  diff: '-old\n+new',
  truncated: false,
  checks: [{ name: 'timezone', status: 'passed', output: 'OK' }],
};

test('default off, entitlement, target, profile, provider and final tool policy are binding', () => {
  assert.deepEqual(authorizeCode(policy, 'calendar', 1).tools, [{ name: 'codePilot' }]);
  for (const key of ['enabled', 'entitled', 'durable']) {
    assert.throws(() => authorizeCode({ ...policy, [key]: false }, 'calendar', 1));
  }
  for (const scope of Object.keys(policy.grants)) {
    assert.throws(() =>
      authorizeCode({ ...policy, grants: { ...policy.grants, [scope]: [] } }, 'calendar', 1),
    );
  }
  assert.throws(() => authorizeCode({ ...policy, model: 'offline' }, 'calendar', 1));
  assert.throws(() => authorizeCode(policy, 'unrelated', 1));
  assert.throws(() => authorizeCode(policy, 'calendar', 2));
  assert.throws(() => repair('arbitrary'));
  assert.throws(() => repair(fixturePatch + '\nexports.extra = true;'));
  assert.throws(() => repair(fixturePatch.replace('new Date(iso)', 'new Date(Date.now())')));
  assert.match(repair(fixturePatch), /sha256sum/);
  assert.throws(() => evidence('partial result'));
});

test('stale, failed and incomplete checks cannot satisfy review', () => {
  assert(canReviewRevision(review, 'A'));
  assert(!canReviewRevision(review, 'B'));
  assert(!canReviewRevision({ ...review, truncated: true }, 'A'));
  assert(!canReviewRevision({ ...review, checks: [] }, 'A'));
  assert(!canReviewRevision({ ...review, checks: [{ ...review.checks[0], status: 'failed' }] }, 'A'));
});

test('second client, stale cursor, duplicate creation, actor and chat boundaries', () => {
  const db = new SessionJournal(':memory:');
  try {
    const { session } = db.admit(card);
    const follow = { ...card, requestId: 'resume', followUp: { id: session.id, version: 1 } };
    assert.throws(() => db.admit(follow));
    const saved = db.settle(session, review);
    assert.throws(() => db.admit(follow));
    follow.followUp.version = saved.version;
    assert.throws(() => db.admit({ ...follow, chat: 'other' }));
    assert.throws(() => db.admit({ ...follow, owner: 'other' }));
    assert.throws(() => db.admit({ ...card, prompt: 'different' }));
    assert.throws(() => db.read('bob', session.id));
    const resumed = db.admit(follow);
    assert.equal(resumed.session.evidence, null);
    assert.equal(resumed.session.conversation, session.conversation);
    assert.throws(() => db.settle(session, review));
    assert.equal(db.admit(follow).start, false);
    assert.equal(db.admit(card).start, false);
  } finally {
    db.close();
  }
});

test('pending decision and unknown command outcome survive close and reopen without replay', () => {
  const dir = mkdtempSync(join(tmpdir(), 'code-journal-'));
  const file = join(dir, 'test.db');
  let db = new SessionJournal(file);
  try {
    const pending = db.settle(db.admit(card).session, { approval: 'check-1' });
    const other = { ...card, requestId: 'second' };
    const lost = db.settle(db.admit(other).session, 'unknown');
    db.close();
    db = new SessionJournal(file);
    assert.equal(db.read(card.owner, pending.id).pending, 'check-1');
    assert.throws(() => db.deny(pending, 'wrong'));
    db.deny(pending, 'check-1');
    assert.throws(() => db.deny(pending, 'check-1'));
    assert.equal(db.admit(other).start, false);
    assert.equal(db.read(card.owner, lost.id).state, 'blocked');
    assert.throws(() =>
      db.admit({ ...card, requestId: 'retry', followUp: { id: lost.id, version: lost.version } }),
    );
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
