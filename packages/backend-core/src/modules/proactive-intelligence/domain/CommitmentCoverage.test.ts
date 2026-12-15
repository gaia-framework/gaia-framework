import assert from 'node:assert/strict';
import type { TaskDefinition } from '../../../core/domain/models/tasks/TaskDefinition.js';
import type { Watcher } from '../../watchers/domain/Watcher.js';
import type { Preview } from '../application/Ports.js';
import { automationPlan } from '../application/initiative/LinkedPlan.js';
import { CommitmentCoverage } from './CommitmentCoverage.js';
import { allowsNotification, allowsSpeech } from './Interruption.js';
import { defaults, iso, day, type Candidate } from './Insight.js';

describe('Explicit commitment coverage', () => {
  const now = Date.parse('2026-12-13T12:00:00Z');
  const first = 'I will rehearse the';
  const second = 'keynote at noon tomorrow.';
  const item = {
    key: 'memory:pledge',
    kind: 'commitment',
    summary: first + ' ' + second,
    evidence: [{ excerpt: first }, { excerpt: second }],
    expiresAt: iso(now + day),
    urgent: true,
  } as Candidate;
  const active = {
    status: 'active',
    createdAt: new Date(now),
    nextTriggerAt: new Date(now + 3600000),
    payload: { kind: 'message', content: [{ type: 'text', text: item.summary }] },
  } as TaskDefinition;

  it('uses both speech fragments in confirmed reminders and matches only the whole pledge', () => {
    const coverage = new CommitmentCoverage(now, now);
    const plan = automationPlan(item, { action: 'create_reminder', expires: now + 300000 } as Preview, 'test');
    assert.equal(plan.payload?.content[0].text, 'Review this commitment. ' + item.summary);
    const text = plan.payload!.content[0].text;
    coverage.reminder({ ...active, payload: { kind: 'message', content: [{ type: 'text', text }] } });
    assert.equal(coverage.covers(item), true);
    assert.equal(coverage.covers({ ...item, summary: first }), false);
    assert.equal(coverage.covers({ ...item, summary: item.summary.replace('noon', 'midnight') }), false);
  });

  it('ignores paused, old and late reminders and requires the linked Watcher target', () => {
    const coverage = new CommitmentCoverage(now, now);
    coverage.reminder({ ...active, status: 'paused' });
    coverage.reminder({ ...active, createdAt: new Date(now - 1) });
    coverage.reminder({ ...active, nextTriggerAt: new Date(now + day + 1) });
    const watcher = {
      status: 'active',
      createdAt: iso(now),
      nextCheckAt: iso(now + 1000),
      observe: {
        kind: 'tool',
        function: 'read_linked_commitment',
        arguments: { memoryId: 'pledge', after: iso(now + 500) },
      },
    } as const;
    coverage.watcher({ ...watcher, contextScope: { fresh: true } as Watcher['contextScope'] });
    assert.equal(coverage.covers(item), false);
    coverage.watcher(watcher);
    assert.equal(coverage.covers(item), true);
    assert.equal(coverage.covers({ ...item, key: 'memory:another' }), false);
  });

  it('withholds speech and notifications if the granted coverage check is unavailable', () => {
    const c = { ...item, covered: 'unknown' as const };
    assert.equal(allowsNotification(c, defaults(), true), false);
    assert.equal(allowsSpeech(c, defaults()), false);
  });
});
