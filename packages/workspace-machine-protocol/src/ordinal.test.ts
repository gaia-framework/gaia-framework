import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareOrdinalStrings } from './ordinal.js';

test('opaque identifiers keep the original signed UTF-16 ordering', () => {
  const keys = ['é', '\uE000', 'a', '10', '😀', 'A', '2', 'a', 'e\u0301'];
  assert.deepEqual(keys.sort(compareOrdinalStrings),
    ['10', '2', 'A', 'a', 'a', 'e\u0301', 'é', '😀', '\uE000']);
  assert.equal(compareOrdinalStrings('same', 'same'), 0);
});
