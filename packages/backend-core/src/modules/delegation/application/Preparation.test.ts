import assert from 'node:assert/strict';
import type { Assignment } from '../domain/Assignment.js';
import { prepareReport, verifyReport } from './Preparation.js';

const now = Date.parse('2026-12-15T12:00:00.000Z');
const date = (offset: number) => new Date(now + offset).toISOString();

function fixture(): Assignment {
  return {
    id: 'assignment',
    objective: 'Check release\nPrivate preparation report',
    permission: 'prepare',
    status: 'waiting',
    createdAt: date(-90000),
    updatedAt: date(-5000),
    expiresAt: date(20000),
    failures: 0,
    detail: '',
    revision: 3,
    requests: [],
    events: [],
    steps: [
      {
        label: 'Release checklist',
        kind: 'manual',
        status: 'confirmed',
        detail: 'Confirmed by you.',
        verifiedAt: date(-1000),
      },
      {
        label: 'wait ' + date(-2000),
        kind: 'wait',
        status: 'verified',
        detail: 'Time reached.',
        verifiedAt: date(-1000),
      },
      {
        label: 'npm @scope/sdk@1.2.3',
        kind: 'npm',
        status: 'verified',
        detail: '1.2.3 found.\n3. Fake step',
        verifiedAt: date(0),
      },
    ],
  };
}

describe('Private delegation report', () => {
  it('binds destination and ordered receipts, and keeps untrusted text on its own line', () => {
    const a = fixture();
    const report = prepareReport(a, now);
    assert.equal(report.split('\n').length, 7);
    assert.match(report, /Confirmed by you/);
    assert.match(report, /SHA-256 [0-9a-f]{64}$/);
    assert.ok(verifyReport(a, report));
    assert.ok(!verifyReport(a, report.replace('Release checklist', 'Different plan')));
    assert.ok(!verifyReport({ ...a, id: 'other' }, report));
    assert.ok(!verifyReport({ ...a, projectId: 'other' }, report));
    assert.ok(!verifyReport({ ...a, steps: [...a.steps].reverse() }, report));
  });

  it('rejects false claims even if the writer itself generated the digest', () => {
    const a = fixture();
    for (const time of [now - 5000, now + 30000]) {
      assert.ok(!verifyReport(a, prepareReport(a, time)));
    }
    for (const status of ['pending', 'blocked', 'verified', 'failed'] as const) {
      a.steps[0].status = status;
      assert.ok(!verifyReport(a, prepareReport(a, now)));
    }
    a.steps[0].status = 'confirmed';
    a.steps[1].verifiedAt = date(-5000);
    assert.ok(!verifyReport(a, prepareReport(a, now)));
    a.steps[1].verifiedAt = date(0);
    a.permission = 'track';
    assert.ok(!verifyReport(a, prepareReport(a, now)));
  });

  it('requires execution and approval evidence for a workflow, without claiming external success', () => {
    const a = fixture();
    a.permission = 'review';
    const workflow = a.steps[1];
    workflow.kind = 'workflow';
    workflow.version = 2;
    assert.ok(!verifyReport(a, prepareReport(a, now)));
    workflow.authorizedAt = date(-7000);
    workflow.executionId = 'execution';
    const report = prepareReport(a, now);
    assert.ok(verifyReport(a, report));
    assert.match(report, /external effects not verified/);
    workflow.executionId = 'another-execution';
    assert.ok(!verifyReport(a, report));
    workflow.executionId = 'execution';
    workflow.version = 3;
    assert.ok(!verifyReport(a, report));
    a.permission = 'prepare';
    assert.ok(!verifyReport(a, prepareReport(a, now)));
  });

  for (const kind of ['draft-pr', 'remind'] as const) {
    it(`binds a ${kind} receipt to the reviewed action before generating a private report`, () => {
      const a = fixture();
      a.permission = 'review';
      const action = a.steps[1];
      action.kind = kind;
      action.authorizedAt = date(-2000);
      assert.ok(!verifyReport(a, prepareReport(a, now)));
      action.executionId = 'receipt';
      const report = prepareReport(a, now);
      assert.ok(verifyReport(a, report));
      action.authorizedAt = date(0);
      assert.ok(!verifyReport(a, prepareReport(a, now)));
    });
  }
});
