import 'reflect-metadata';
import assert from 'node:assert/strict';
import { it } from 'mocha';
import { assertLegacyFleetDrained, type LegacyProducerState } from '../../acceptance/web/support/distributed/LegacyAllocatorCutover.ts';

it('keeps allocator migration closed for old admission, unappended events, live or failed producers', () => {
  const drained: LegacyProducerState = { admissionClosed: true, pendingAppends: 0, exited: true, exitCode: 0 };

  for (const unsafe of [
    { admissionClosed: false }, { pendingAppends: 1 }, { exited: false }, { exitCode: 1 },
  ]) assert.throws(() => assertLegacyFleetDrained([drained, { ...drained, ...unsafe }]));

  assert.throws(() => assertLegacyFleetDrained([drained]), /inventoried/);
  assert.doesNotThrow(() => assertLegacyFleetDrained([drained, drained]));
});
