import assert from 'node:assert/strict';
import { assertDeploymentReports, deploymentProgressBarrier, type DeploymentReport } from '../../../acceptance/deployment/SubagentDeploymentProgress.ts';

describe('Deployment report evidence validation', () => {
  const children = ['Atlas', 'Boreal', 'Cedar'].map((name, index) => ({ id: `worker-${index}`, currentRunId: `child-${index}`, task: `Attribution task ${name}: check` }));
  const reports: DeploymentReport[] = children.flatMap((child, index) => [1, 2].map(sequence => ({
    id: `${child.id}-${sequence}`,
    subagentId: child.id,
    childRunId: child.currentRunId,
    parentRunId: 'parent',
    sequence,
    message: `${['Atlas', 'Boreal', 'Cedar'][index]} milestone ${sequence}: checked`,
    createdAt: '2026-10-22T12:00:00Z',
  })));
  const items = () => reports.map(report => ({
    type: 'intermediate_text',
    text: `Progress from ${report.message.split(' ')[0]}: ${report.message}`
  }));

  it('accepts attributable interleaved reports independent of arrival order', () => {
    assertDeploymentReports(children, 'parent', [...reports].reverse(), items());
  });

  it('rejects cross-parent or cross-child provenance even if every text is present', () => {
    for (const field of ['parentRunId', 'childRunId'] as const)
      assert.throws(() => assertDeploymentReports(children, 'parent', reports.map((report, index) => index ? report : { ...report, [field]: 'foreign' }), items()));
  });

  it('rejects duplicate delivery or missing attribution instead of accepting matching text globally', () => {
    assert.throws(() => assertDeploymentReports(children, 'parent', reports, [...items(), items()[0]]));
    assert.throws(() => assertDeploymentReports(children, 'parent', reports, items().map(item => ({ ...item, text: item.text.replace('Progress from Atlas:', 'Progress from Cedar:') }))));
  });

  it('does not release either authenticated cohort until both have active children', async () => {
    const barrier = deploymentProgressBarrier(2, 1000);
    let released = false;
    const first = barrier.arrive().then(() => {
      released = true;
    });

    await Promise.resolve();
    assert.equal(released, false);
    await barrier.arrive();
    await first;
    assert.equal(released, true);
    barrier.dispose();
  });
});
