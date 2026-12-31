import { test } from 'node:test';
import assert from 'node:assert/strict';
import { partitionDrill, type PartitionControl } from './partition-drill.ts';

const expected = { primary: 'a'.repeat(64), standby: 'b'.repeat(64), system: '123', epoch: 'c'.repeat(36) };

const candidate = {
  id: expected.standby,
  system: expected.system,
  recovering: true,
  clean: true,
  replayed: true,
  epoch: expected.epoch,
};

const good: Omit<PartitionControl, 'promote'> = {
  waitForLoss: () => {},
  applicationFenced: () => true,
  standby: () => candidate,
  removePrimary: (id) => id,
  primaryAbsent: () => true,
};

function invalidCandidate(fields: Partial<typeof candidate>) {
  return { standby: () => ({ ...candidate, ...fields }) };
}

const failures: Record<string, Partial<PartitionControl>> = {
  'unfenced application': { applicationFenced: () => false },
  'no management connection': {
    removePrimary: () => {
      throw Error('timeout');
    },
  },
  'different primary': { removePrimary: () => expected.standby },
  'unknown old primary': { primaryAbsent: () => undefined },
  'restartable primary': { primaryAbsent: () => false },
  'different database': invalidCandidate({ system: '234' }),
  'incomplete generation': invalidCandidate({ clean: false }),
  'missing acknowledged WAL': invalidCandidate({ replayed: false }),
  'changed candidate': invalidCandidate({ id: expected.primary }),
  'stale generation': invalidCandidate({ epoch: 'd'.repeat(36) }),
  'writable candidate': invalidCandidate({ recovering: false }),
};

for (const [name, change] of Object.entries(failures)) {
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
}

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
  const promoted: string[] = [];
  const recover = partitionDrill(expected, {
    ...good,
    promote: (id) => {
      promoted.push(id);
    },
  });
  await recover();
  await assert.rejects(recover());
  assert.deepEqual(promoted, [expected.standby]);
});
