import { test } from 'node:test';
import assert from 'node:assert/strict';
import { partitionDrill } from './partition-drill.mjs';

const expected = { primary: 'a'.repeat(64), standby: 'b'.repeat(64), system: '123', epoch: 'c'.repeat(36) };
const candidate = {
  id: expected.standby,
  system: expected.system,
  recovering: true,
  clean: true,
  replayed: true,
  epoch: expected.epoch,
};
const good = {
  waitForLoss: () => {},
  applicationFenced: () => true,
  standby: () => candidate,
  removePrimary: (id) => id,
  primaryAbsent: () => true,
};
for (const [name, change] of Object.entries({
  'unfenced application': { applicationFenced: () => false },
  'no management connection': {
    removePrimary: () => {
      throw Error('timeout');
    },
  },
  'different primary': { removePrimary: () => expected.standby },
  'unknown old primary': { primaryAbsent: () => undefined },
  'restartable primary': { primaryAbsent: () => false },
  ...Object.fromEntries(
    Object.entries({
      system: '234',
      clean: false,
      replayed: false,
      id: expected.primary,
      epoch: 'd'.repeat(36),
      recovering: false,
    }).map(([key, value]) => [key, { standby: () => ({ ...candidate, [key]: value }) }]),
  ),
}))
  test('deny promotion on ' + name, async () => {
    let promoted = false;
    const recover = partitionDrill(expected, {
      ...good,
      ...change,
      promote: () => {
        promoted = true;
      },
    });
    await assert.rejects(recover());
    await assert.rejects(recover(), /fresh observations/);
    assert.equal(promoted, false);
  });
test('rechecks the candidate after removal', async () => {
  let removed = false,
    promoted = false;
  const recover = partitionDrill(expected, {
    ...good,
    standby: () => ({ ...candidate, clean: !removed }),
    removePrimary: (id) => {
      removed = true;
      return id;
    },
    promote: () => {
      promoted = true;
    },
  });
  await assert.rejects(recover(), /incomplete/);
  assert.ok(removed && !promoted);
});
test('promotes once after confirmed removal', async () => {
  const promoted = [];
  const recover = partitionDrill(expected, { ...good, promote: (id) => promoted.push(id) });
  await recover();
  await assert.rejects(recover());
  assert.deepEqual(promoted, [expected.standby]);
});
