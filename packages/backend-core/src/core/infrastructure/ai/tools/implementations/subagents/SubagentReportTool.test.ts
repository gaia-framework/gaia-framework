import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { SubagentReportTool } from './SubagentReportTool.js';
import { SubagentProgressService } from '../../../../../application/services/subagents/SubagentProgressService.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';

describe('Worker-only report tool scope', () => {
  function setup() {
    const progress = sinon.createStubInstance(SubagentProgressService);
    const config = sinon.createStubInstance(ConfigService);
    const tool = new SubagentReportTool(progress, config).getFunctions()[0];
    const context: ToolExecutionContext = { userId: 'owner', runId: 'current-child', subagentBudget: true,
      invocation: { providerToolCallId: 'report-call', functionName: 'subagent_report' } };
    return { progress, config, tool, context };
  }

  it('requires child budget execution, matching ownership and durable invocation before calling the application service', async () => {
    const f = setup();
    const contexts: Array<ToolExecutionContext | undefined> = [undefined,
      { ...f.context, subagentBudget: undefined, subagentCoordination: true },
      { ...f.context, userId: 'foreign-user' }, { ...f.context, runId: undefined }, { ...f.context, invocation: undefined }];
    for (const context of contexts)
      await assert.rejects(f.tool.handler({ message: 'Milestone' }, 'owner', undefined, context), { code: 'tool_scope_denied' });
    sinon.assert.notCalled(f.progress.report);
  });

  it('uses only the executing child identity and lets the application service reject forged parent or origin identities', async () => {
    const f = setup();
    const report = { id: 'report-id', subagentId: 'retained-worker', childRunId: 'current-child', parentRunId: 'current-parent',
      sequence: 1, message: 'Milestone', createdAt: new Date() };
    f.progress.report.withArgs('owner', 'current-child').resolves(report);
    for (const runId of ['current-parent', 'origin-parent']) {
      f.progress.report.withArgs('owner', runId).rejects(new AppError(404, 'Not an admitted child', { code: 'subagent_not_found' }));
      await assert.rejects(f.tool.handler({ message: 'Milestone' }, 'owner', undefined, { ...f.context, runId }), { code: 'subagent_not_found' });
    }
    assert.deepEqual(await f.tool.handler({ message: '  Milestone  ' }, 'owner', 'unrelated-conversation', f.context), report);
    sinon.assert.calledWithExactly(f.progress.report, 'owner', 'current-child', 'report-call', 'Milestone');
    const callsBeforeSpoof = f.progress.report.callCount;
    for (const spoof of [{ parentRunId: 'origin-parent' }, { childRunId: 'forged-child' }, { subagentId: 'forged-worker' }])
      await assert.rejects(f.tool.handler({ message: 'Milestone', ...spoof }, 'owner', undefined, f.context));
    assert.equal(f.progress.report.callCount, callsBeforeSpoof);
  });

  it('keeps a rate-limited optional report from interrupting the assignment without claiming it was sent or retrying', async () => {
    const f = setup();
    f.progress.report.rejects(new AppError(429, 'Reporting limit reached', { code: 'subagent_report_limit' }));

    const outcome = await f.tool.handler({ message: 'Repeated milestone' }, 'owner', undefined, f.context);

    assert.deepEqual(outcome, { reported: false, reason: 'report_limit',
      message: 'This progress report was not sent because the reporting limit was reached. Continue the assignment without repeating this milestone.' });
    sinon.assert.calledOnceWithExactly(f.progress.report, 'owner', 'current-child', 'report-call', 'Repeated milestone');
  });

  it('preserves closed-parent, authorization, other rate-limit and unexpected failures', async () => {
    const f = setup();
    const failures = [new AppError(409, 'Parent closed', { code: 'parent_run_closed' }),
      new AppError(403, 'Denied', { code: 'tool_scope_denied' }), new AppError(429, 'Provider quota', { code: 'provider_quota' }),
      new Error('Unexpected report failure')];

    for (const failure of failures) {
      f.progress.report.rejects(failure);
      await assert.rejects(f.tool.handler({ message: 'Milestone' }, 'owner', undefined, f.context), error => error === failure);
    }
    assert.equal(f.progress.report.callCount, failures.length);
  });
});
