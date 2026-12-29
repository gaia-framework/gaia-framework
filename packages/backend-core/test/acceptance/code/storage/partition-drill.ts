// Diagnostic only, for disposable two-machine tests. Neither a timeout nor an
// application heartbeat authorizes promotion. The management adapter must remove
// the exact old primary and independently confirm that it cannot restart.
import assert from 'node:assert/strict';

type Observation<T> = T | Promise<T>;

interface ExpectedState {
  primary: string;
  standby: string;
  system: string;
  epoch: string;
}

interface StandbyState {
  id: string;
  system: string;
  epoch: string;
  recovering: boolean;
  replayed: boolean;
  clean: boolean;
}

export interface PartitionControl {
  waitForLoss(): Observation<void>;
  applicationFenced(): Observation<boolean>;
  standby(): Observation<StandbyState>;
  removePrimary(id: string): Observation<string>;
  primaryAbsent(id: string): Observation<boolean | undefined>;
  promote(id: string): Observation<void>;
}

function checkStandby(expected: ExpectedState, observed: StandbyState) {
  assert.equal(observed.id, expected.standby, 'candidate changed');
  assert.equal(observed.system, expected.system, 'wrong database');
  assert.equal(observed.recovering, true, 'candidate is not read only');
  assert.equal(observed.replayed, true, 'missing acknowledged WAL');
  assert.equal(observed.clean, true, 'incomplete generation');
  assert.equal(observed.epoch, expected.epoch, 'stale generation');
}

export function partitionDrill(expected: ExpectedState, control: PartitionControl) {
  const { primary, standby, system, epoch } = expected;
  for (const id of [primary, standby]) assert.match(id, /^[a-f0-9]{64}$/);
  assert.notEqual(primary, standby);
  assert.match(system, /^[0-9]+$/);
  assert.match(epoch, /^[0-9a-f-]{36}$/);
  let attempted = false;
  return async function recover() {
    assert.equal(attempted, false, 'Requires fresh observations after a failed attempt');
    attempted = true;
    await control.waitForLoss();
    assert.equal(await control.applicationFenced(), true, 'application has not fenced');
    checkStandby(expected, await control.standby());
    assert.equal(await control.removePrimary(primary), primary, 'old primary not fenced');
    assert.equal(await control.primaryAbsent(primary), true, 'primary removal unconfirmed');
    checkStandby(expected, await control.standby());
    await control.promote(standby);
  };
}
