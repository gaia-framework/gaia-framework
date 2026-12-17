import assert from 'node:assert/strict';
import { WorkMatches, type Candidate } from './WorkMatches.js';

const item: Candidate = {
  type: 'assignment',
  id: 'ff92f957-b106-4d8f-84d6-b62cd828df44',
  title: 'Release B',
  summary: '',
  status: 'waiting',
  revision: 1,
  needsDecision: true,
};

function lookup(query: string, candidate = item, aliases: string[] = []) {
  const search = new WorkMatches('chat', { query }, undefined, new Date(0));
  search.consider(candidate, aliases);
  return search.answer();
}

describe('Work lookup identifiers', () => {
  it('never substitutes a mention for an absent work ID or a different type', () => {
    const other = '85b0a0f9-6f99-4fd8-8967-57e67cfcf371';
    for (const query of [other, 'assignment:' + other, 'run:' + item.id])
      assert.equal(lookup(query, { ...item, title: query }).resolution, 'none');
    for (const query of [item.id, 'assignment:' + item.id, ' ' + item.id.toUpperCase() + ' '])
      assert.equal(lookup(query).work?.id, item.id);
  });

  it('requires the requested repository and PR in the same order with exact boundaries', () => {
    for (const alias of ['ledger/acme#7', 'acme/ledger-7#18', 'acme/ledger#71', 'other/acme/ledger#7'])
      assert.equal(lookup('acme/ledger#7', item, ['pr ' + alias]).resolution, 'none');
    const aliases = ['pr Acme/ledger#7.'];
    for (const query of ['acme/ledger#7', 'acme/ledger', 'PR #7', 'assignment acme/ledger#7'])
      assert.equal(lookup(query, item, aliases).work?.id, item.id);
  });

  it('keeps package versions and release tags in order', () => {
    const aliases = ['npm @gaia/core@3.2.1', 'release acme/ledger v1.3.2'];
    for (const query of ['@gaia/core@1.2.3', '1.2.3', 'v1.2.3', 'acme/ledger v1.2.3'])
      assert.equal(lookup(query, item, aliases).resolution, 'none');
    for (const query of ['@gaia/core@3.2.1', '@gaia/core', '3.2.1', 'v1.3.2'])
      assert.equal(lookup(query, item, aliases).work?.id, item.id);
  });

  it('keeps a trailing letter when matching a spoken name', () => {
    assert.equal(lookup('Release A').resolution, 'none');
    assert.equal(lookup('my Release B').work?.id, item.id);
    assert.equal(lookup('a release').work?.id, item.id);
  });
});
