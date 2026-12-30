import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ScriptRegistry, PauseReferences } from '../browser/references.js';
import { remoteFixture } from './fixture.js';

test('retire scripts with their execution context without removing live child frames', () => {
  const scripts = new ScriptRegistry();
  scripts.receive('Debugger.scriptParsed', { executionContextId: 1, scriptId: 'a', url: 'a.ts' });
  for (let n = 2; n < 1002; n++) {
    const scriptId = String(n);
    scripts.receive('Debugger.scriptParsed', { executionContextId: n, scriptId, url: 'b.ts' });
    assert.equal(scripts.get(scriptId), 'b.ts');
    scripts.receive('Runtime.executionContextDestroyed', { executionContextId: n });
    assert.equal(scripts.get(scriptId), undefined);
  }
  assert.equal(scripts.get('a'), 'a.ts');
  scripts.receive('Runtime.executionContextsCleared', {});
  assert.equal(scripts.get('a'), undefined);
});

test('reopening paused scopes reuses handles until the next pause', async () => {
  let requests = 0;
  const remote = remoteFixture((method, params) => {
    assert.equal(method, 'Runtime.getProperties');
    assert.equal(params.objectId, 'scope');
    requests++;
    return { result: [{ name: 'item', value: { objectId: 'item-' + requests, description: 'object' } }] };
  });
  const refs = new PauseReferences();
  assert.equal(refs.reference(undefined), 0);
  for (let i = 0; i < 100; i++) {
    const scope = refs.reference('scope');
    assert.equal(scope, 1);
    const variables = await refs.variables(scope, remote);
    assert.equal(variables[0].variablesReference, 2);
  }
  assert.equal(requests, 1);
  const next = new PauseReferences();
  await assert.rejects(next.variables(1, remote), /Unknown variable/);
  await next.variables(next.reference('scope'), remote);
  assert.equal(requests, 2);
});
