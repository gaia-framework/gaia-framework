import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import sinon from 'sinon';
import type { SubagentProgressService } from '../../../../src/core/application/services/subagents/SubagentProgressService.js';
import { installSubagentReportReplyGate, SubagentReportReplyGate } from '../../subagents/support/barriers/SubagentReportReplyGate.ts';

describe('Fixture report reply gate', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'gaia-subagent-integration-'));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('publishes the real report before holding its reply and releases only on observer request', async () => {
    const gate = new SubagentReportReplyGate(directory);
    const report = {
      id: randomUUID(),
      subagentId: randomUUID(),
      childRunId: randomUUID(),
      parentRunId: randomUUID(),
      sequence: 1,
      message: 'Milestone',
      createdAt: new Date()
    };
    const publish = sinon.stub().resolves(report);
    const service: Pick<SubagentProgressService, 'report'> = { report: publish };
    const stop = installSubagentReportReplyGate(service, directory);

    assert.equal(await service.report('owner', report.childRunId, 'first', report.message), report,
      'An unarmed gate must leave the earlier reuse/restart test unchanged');
    await gate.arm();
    let returned = false;
    const held = service.report('owner', report.childRunId, 'second', report.message).then(value => {
      returned = true;

      return value;
    });

    try {
      const deadline = Date.now() + 1000;

      while (true) {
        try {
          await access(join(directory, `report-reply-held-${report.childRunId}`));
          break;
        }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || Date.now() >= deadline) throw error;
        }

        await delay(5);
      }

      sinon.assert.calledTwice(publish);
      assert.equal(returned, false);
      await gate.release();
      assert.equal(await held, report);
    } finally {
      stop();
      await held.catch(() => undefined);
    }
  });

  it('fails on an unreleased deadline without manufacturing successful completion', async () => {
    const gate = new SubagentReportReplyGate(directory, 10);

    await gate.arm();
    await assert.rejects(gate.wait(randomUUID()), /bounded release deadline/);
    await assert.rejects(access(join(directory, 'report-replies-released')), { code: 'ENOENT' });
  });

  it('aborts held replies during fixture shutdown after the real report was committed', async () => {
    const gate = new SubagentReportReplyGate(directory);

    await gate.arm();
    const report = {
      id: randomUUID(),
      subagentId: randomUUID(),
      childRunId: randomUUID(),
      parentRunId: randomUUID(),
      sequence: 1,
      message: 'Committed milestone',
      createdAt: new Date()
    };
    const publish = sinon.stub().resolves(report);
    const service: Pick<SubagentProgressService, 'report'> = { report: publish };
    const stop = installSubagentReportReplyGate(service, directory);
    const held = service.report('owner', report.childRunId, 'call', report.message);

    stop();
    await assert.rejects(held, { name: 'AbortError' });
    sinon.assert.calledOnce(publish);
  });

  it('honors cancellation and rejects paths outside the owned fixture', async () => {
    const gate = new SubagentReportReplyGate(directory);

    await gate.arm();
    const cancellation = new AbortController();

    cancellation.abort(new Error('Observer cancelled'));
    await assert.rejects(gate.wait(randomUUID(), cancellation.signal), /Observer cancelled/);
    assert.throws(() => new SubagentReportReplyGate(tmpdir()));
    await assert.rejects(gate.wait('../outside'));
  });
});
