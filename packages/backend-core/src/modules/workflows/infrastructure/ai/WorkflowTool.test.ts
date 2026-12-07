import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { WorkflowService } from '../../application/WorkflowService.js';
import { WorkflowBindingService } from '../triggers/WorkflowBindingService.js';
import { WorkflowTool } from './WorkflowTool.js';
import type { Workflow } from '../../domain/Workflow.js';
import type { ToolExecutionContext } from '../../../../core/domain/models/tools/ToolExecutionContext.js';

describe('Workflow authoring tools', () => {
  const graph: Workflow['draft'] = {
    schemaVersion: 1,
    entry: 'done',
    nodes: [{ id: 'done', kind: 'output', value: { literal: 'ok' } }],
    edges: [],
  };
  const w: Workflow = {
    id: 'workflow-1',
    userId: 'alice',
    name: 'Example',
    projectId: 'proj',
    draft: graph,
    revision: 1,
    publishedVersion: 1,
    status: 'active',
    createdAt: '2026-12-06T00:00:00.000Z',
    updatedAt: '2026-12-06T00:00:00.000Z',
  };
  const caller: ToolExecutionContext = {
    userId: 'alice',
    contextScope: { version: 1, projectId: 'proj', mode: 'project-only' },
    conversation: { id: 'chat' },
    runId: 'run',
    invocation: { providerToolCallId: 'call', functionName: 'start_workflow' },
  };
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());
  function fixture() {
    const service = sandbox.createStubInstance(WorkflowService);
    service.get.resolves(w);
    service.create.resolves(w);
    service.validate.returns({ valid: true, diagnostics: [] });
    const bindings = sandbox.createStubInstance(WorkflowBindingService);
    const config = sandbox.createStubInstance(ConfigService);
    const functions = new WorkflowTool(service, bindings, config).getFunctions();
    return {
      service,
      bindings,
      get: (n: string) => {
        const f = functions.find((f) => f.schema.name === n);
        assert.ok(f);
        return f;
      },
    };
  }
  it('creates an editable draft in the project supplied by the trusted chat scope', async () => {
    const f = fixture();
    const result = await f.get('create_workflow').handler({ name: 'Example', draft: graph }, 'alice', 'chat', caller);
    assert.equal(result.designerPath, '/workflows/workflow-1');
    assert.equal(result.revision, 1);
    sinon.assert.calledWith(f.service.create, 'alice', { name: 'Example', draft: graph, projectId: 'proj' });
    sinon.assert.notCalled(f.service.start);
    sinon.assert.notCalled(f.service.publish);
  });
  it('rejects inconsistent conversation or project identity before exposing a workflow', async () => {
    const f = fixture();
    await assert.rejects(
      async () => f.get('get_workflow').handler({ workflowId: w.id }, 'alice', 'different', caller),
      /context/,
    );
    await assert.rejects(
      async () =>
        f.get('get_workflow').handler({ workflowId: w.id }, 'alice', 'chat', {
          ...caller,
          contextScope: { version: 1, projectId: 'other', mode: 'default' },
        }),
      /not found/,
    );
  });
  it('binds a protected start to the same exact version, conversation and durable invocation on replay', async () => {
    const f = fixture();
    const start = f.get('start_workflow');
    assert.equal(start.approval?.mandatory, true);
    const data = { workflowId: w.id, version: 1, input: { example: true } };
    await start.handler(data, 'alice', 'chat', caller);
    await start.handler(data, 'alice', 'chat', caller);
    assert.deepEqual(f.service.start.firstCall.args, f.service.start.secondCall.args);
    assert.deepEqual(f.service.start.firstCall.args[2], {
      version: 1,
      input: { example: true },
      conversationId: 'chat',
    });
    await assert.rejects(
      async () => start.handler(data, 'alice', 'chat', { ...caller, invocation: undefined }),
      /invocation identity/,
    );
  });

  it('preserves JSON input values and defaults an omitted input to an empty object', async () => {
    const f = fixture();
    const start = f.get('start_workflow');
    const data = { workflowId: w.id, version: 1 };
    for (const input of [null, false, 0, '', ['item', { nested: true }]]) {
      await start.handler({ ...data, input }, 'alice', 'chat', caller);
      assert.deepEqual(f.service.start.lastCall.args[2].input, input);
    }
    await start.handler(data, 'alice', 'chat', caller);
    assert.deepEqual(f.service.start.lastCall.args[2].input, {});
  });
});
