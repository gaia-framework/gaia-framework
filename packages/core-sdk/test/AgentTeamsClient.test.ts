import assert from 'node:assert/strict';
import test from 'node:test';
import { AgentTeamsClient } from '../src/clients/AgentTeamsClient.js';
import { ApiClientError } from '../src/clients/AuthClient.js';
import { SubagentsClient } from '../src/clients/SubagentsClient.js';
import type { Transport } from '../src/transport/index.js';

test('Agent Teams preserve revision, attempt, request identity, read cursors and cancellation', async () => {
  const calls: Array<{ path: string; init?: RequestInit; token?: string }> = [];
  const client = new AgentTeamsClient({ request: async (path, init, token) => {
    calls.push({ path, init, token });
    return init?.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json({});
  } } satisfies Transport);
  const options = { token: 'test', headers: { 'x-test': 'custom' }, signal: new AbortController().signal };
  const write = { ...options, idempotencyKey: 'request-key' };
  const roles = [{ key: 'QA', name: 'Reviewer', assistantId: 'assistant' }];
  const tasks = [{ key: 'QA1', role: 'QA', instructions: 'Check logs', acceptance: 'List all errors', dependsOn: [] }];
  const assignment = { expectedTaskRevision: 3, expectedBindingRevision: 2, inputs: [{ taskKey: 'A', revision: 2, findingKey: 'sample' }] };
  const decision = { expectedTaskRevision: 5, decision: 'accept' as const, attempt: 2, childRunId: 'child', reason: 'Verified', findings: [{ key: 'result', text: 'OK' }] };
  await client.capabilities(options);
  await client.createPreset({ name: 'Release', roles }, write);
  await client.updatePreset('team/1', { name: 'Review', expectedRevision: 1, roles }, write);
  assert.equal(await client.deletePreset('team/1', 2, write), undefined);
  await client.create('parent/id', { objective: 'Verify', roles, tasks }, write);
  await client.edit('parent/id', { expectedRevision: 1, tasks }, write);
  await client.get('parent/id', options);
  await client.getTask('parent/id', 'task/key', options);
  await client.assign('parent/id', 'QA1', assignment, write);
  await client.assign('parent/id', 'QA1', assignment, write);
  await client.decide('parent/id', 'QA1', decision, write);
  await client.events('parent/id', { ...options, after: 0, limit: 50 });
  const root = '/runs/parent%2Fid/team';
  assert.deepEqual(calls.map(call => [call.init?.method, call.path]), [
    ['GET', '/agent-teams'], ['POST', '/agent-teams'], ['PUT', '/agent-teams/team%2F1'],
    ['DELETE', '/agent-teams/team%2F1?expectedRevision=2'], ['POST', root], ['POST', root + '/edits'],
    ['GET', root], ['GET', root + '/tasks/task%2Fkey'], ['POST', root + '/tasks/QA1/attempts'],
    ['POST', root + '/tasks/QA1/attempts'], ['POST', root + '/tasks/QA1/decisions'], ['GET', root + '/events?after=0&limit=50'],
  ]);
  for (const { init, token } of calls) {
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('x-test'), 'custom');
    assert.equal(init?.signal, options.signal);
    assert.equal(token, options.token);
    if (init?.method !== 'GET') assert.equal(headers.get('Idempotency-Key'), write.idempotencyKey);
    if (init?.body) assert.equal(headers.get('Content-Type'), 'application/json');
  }
  assert.deepEqual(calls[8], calls[9]);
  assert.deepEqual(JSON.parse(String(calls[8].init?.body)), assignment);
  assert.deepEqual(JSON.parse(String(calls[10].init?.body)), decision);
  await assert.rejects(client.decide('parent/id', 'QA1', decision, { idempotencyKey: ' ' }), /idempotency key/);
  assert.equal(calls.length, 12);
});

test('blocked tasks are discoverable before the first worker, conflicts retain details', async () => {
  const boardSummary = { revision: 2, objective: 'Check', status: 'active' };
  const transport: Transport = { request: async path => path.endsWith('/subagents')
    ? Response.json({ subagents: [], teamMode: true, team: boardSummary })
    : Response.json({ code: 'team_revision_conflict', message: 'Refresh', details: { revision: 2 } }, { status: 409 }) };
  const group = await new SubagentsClient(transport).listSubagents('root');
  assert.deepEqual(group.team, boardSummary);
  assert.equal(group.teamMode, true);
  await assert.rejects(new AgentTeamsClient(transport).edit('root', { expectedRevision: 1 }, { idempotencyKey: 'edit' }),
    error => error instanceof ApiClientError && error.status === 409 && error.code === 'team_revision_conflict'
      && (error.details as { revision: number }).revision === 2);
});
