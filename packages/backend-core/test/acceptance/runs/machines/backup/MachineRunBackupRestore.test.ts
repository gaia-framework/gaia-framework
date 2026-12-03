import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertRestoredFixtureEnvironment } from './MachineRunBackupRestore.ts';

test('restored private environment permits equivalent field order', () => {
  assertRestoredFixtureEnvironment({ A: 'one', B: 'two' }, { B: 'two', A: 'one' });
});

test('rejected restored environment does not disclose either private value', () => {
  const actual = 'DUMMY_CHANGED_PRIVATE_VALUE', expected = 'DUMMY_ORIGINAL_PRIVATE_VALUE';
  let rejected: unknown;
  try { assertRestoredFixtureEnvironment({ PRIVATE_KEY: actual }, { PRIVATE_KEY: expected }); }
  catch (error) { rejected = error; }
  assert(rejected instanceof Error);
  assert.doesNotMatch(rejected.message, /DUMMY_CHANGED_PRIVATE_VALUE|DUMMY_ORIGINAL_PRIVATE_VALUE/);
});

test('restored private environment refuses missing authority fields', () => {
  assert.throws(() => assertRestoredFixtureEnvironment({}, { PRIVATE_KEY: 'DUMMY_PRIVATE_VALUE' }));
});
