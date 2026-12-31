import assert from 'node:assert/strict';
import { taskTitle } from '../../../src/modules/code/domain/Session.js';

describe('Code task titles', () => {
  it('keeps short titles on one line and retains the request length check', () => {
    assert.equal(taskTitle('  Check\n  my branch '), 'Check my branch');
    assert.equal(taskTitle('Update `defaults.json`'), 'Update defaults.json');
    assert.equal(taskTitle('x'.repeat(90)), 'x'.repeat(90));
    assert.throws(() => taskTitle('x'.repeat(4001)));
  });

  it('ends abbreviated titles at a word boundary with a visible ellipsis', () => {
    const start = 'In the Calendar Reports repository on Studio PC, update defaults.json so weekStartsOn is';
    assert.equal(taskTitle(start + ' set to monday.'), start + '…');
  });

  it('keeps combined characters intact even with no spaces', () => {
    const start = 'x'.repeat(88);
    assert.equal(taskTitle(start + '👩‍💻abcdef'), start + '…');
  });
});
