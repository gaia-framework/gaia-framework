import assert from 'node:assert/strict';
import { createMediaChildStartGate } from '../../acceptance/runs/media/RunMediaContextObservation.ts';

describe('Media qualification start alignment', () => {
  it('does not block the parent and releases children only after eight distinct arrivals', async () => {
    const gate = createMediaChildStartGate(async id => id === 'parent' ? undefined : 'parent');

    await gate('parent');

    let released = 0;
    const waits = Array.from({ length: 7 }, (_, i) => gate(`child-${i}`).then(() => { released++; }));
    const duplicate = gate('child-0').then(() => { released++; });

    await new Promise(resolve => setImmediate(resolve));
    assert.equal(released, 0);
    await Promise.all([...waits, duplicate, gate('child-7')]);
    assert.equal(released, 8);
    await gate('child-0');
  });

  it('fails the qualification when the eighth child never arrives', async () => {
    const gate = createMediaChildStartGate(async () => 'parent', 10);

    await assert.rejects(gate('child'), /did not reach/);
  });
});
