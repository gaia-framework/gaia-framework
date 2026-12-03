import assert from 'node:assert/strict';
import { settleToolBatch } from './SettleToolBatch.js';
import { SubagentBudgetAdmissionSuspended } from '../../../../domain/errors/SubagentBudgetAdmissionSuspended.js';

it('waits for sibling outcome persistence before propagating assignment budget admission suspension', async () => {
  const pause = new SubagentBudgetAdmissionSuspended('budget_exhausted');
  let release!: () => void;
  let persisted = false;
  let settled = false;
  const sibling = new Promise<void>(resolve => {
    release = () => {
      persisted = true;
      resolve();
    };
  });
  const result = settleToolBatch([Promise.reject(pause), sibling]);

  void result.then(() => {
    settled = true;
  }, () => {
    settled = true;
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  release();
  await assert.rejects(result, error => error === pause);
  assert.equal(persisted, true);
});
