import assert from 'node:assert/strict';
import { subagentFixtureApiUrl } from '../../../integration/subagents/support/backend/SubagentFixtureApiUrl.ts';

describe('Owned fixture API destinations', () => {
  const base = 'http://127.0.0.1:45123';

  it('retains API paths and encoded query values on the owned origin', () => {
    const url = subagentFixtureApiUrl(base, '/runs?conversationId=owned&hasSubagents=true');

    assert.equal(url.href, `${base}/api/v1/runs?conversationId=owned&hasSubagents=true`);
  });

  it('rejects foreign origins and decorated fixture bases', () => {
    for (const candidate of ['https://example.test', 'http://127.0.0.1', 'http://user:pass@127.0.0.1:45123',
      `${base}/other`, `${base}?destination=elsewhere`, `${base}#fragment`]) {
      assert.throws(() => subagentFixtureApiUrl(candidate, '/runs'));
    }
  });

  it('rejects absolute, protocol-relative, traversal and ambiguous routes before fetch', () => {
    for (const route of ['https://example.test/runs', '//example.test/runs', '/../../elsewhere', '/%2e%2e/%2e%2e/elsewhere',
      '/\\example.test', '/runs#fragment', '/runs\r\nCookie: stolen', 'runs']) {
      assert.throws(() => subagentFixtureApiUrl(base, route));
    }
  });
});
