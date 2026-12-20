import assert from 'node:assert/strict';
import { expect } from "chai";
import { userMcpFunctions } from '../implementations/mcp/userMcpFunctions.js';
import { UserMcpServers } from '../../../mcp/services/UserMcpServers.js';
import sinon from "sinon";
import { FunctionToolExecutor } from "./FunctionToolExecutor.js";
import { ToolRegistry } from "../registry/ToolRegistry.js";
import { Tool } from "../base/Tool.js";
import { NewsTool } from "../implementations/search/NewsTool.js";
import { createToolExecutionContext } from '../../../../domain/services/tools/ToolExecutionContextPolicy.js';

import { buildToolInvocationId } from '../../../../domain/services/tools/ToolInvocationIdentity.js';

describe("FunctionToolExecutor", () => {
  let sandbox: sinon.SinonSandbox;
  let toolRegistryStub: sinon.SinonStubbedInstance<ToolRegistry>;
  let toolStub: sinon.SinonStubbedInstance<Tool>;
  let executor: FunctionToolExecutor;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    toolRegistryStub = sandbox.createStubInstance(ToolRegistry);
    toolStub = sandbox.createStubInstance<Tool>(NewsTool);
    executor = new FunctionToolExecutor(toolRegistryStub);
  });

  afterEach(() => {
    sandbox.restore();
  });

  it('honors cancellation during the availability check before invoking the approved handler', async () => {
    const controller = new AbortController();
    let finishChecking!: (available: boolean) => void;
    const available = new Promise<boolean>(resolve => { finishChecking = resolve; });
    const isAvailableForUser = sandbox.stub().returns(available);
    toolRegistryStub.findToolForFunction.returns(Object.assign(toolStub, { isAvailableForUser }));

    const execution = executor.execute({
      toolName: 'calculate', toolArguments: { left: 17, right: 23 }, providerToolCallId: 'approved-call',
      context: { userId: 'owner', abortSignal: controller.signal },
    });
    sinon.assert.calledOnce(isAvailableForUser);

    controller.abort(new Error('The caller cancelled this action'));
    finishChecking(true);
    await assert.rejects(execution, /caller cancelled/);
    sinon.assert.notCalled(toolStub.handle);
  });

  it("should execute the correct tool and return result", async () => {
    toolRegistryStub.findToolForFunction.returns(toolStub as any);
    toolStub.handle.resolves("result");

    const result = await executor.execute({
      toolName: "testFunction",
      toolArguments: { foo: "bar" },
      context: { userId: "user1", conversation: { id: "conv1" } },
    });

    expect(result).to.equal("result");
    expect(toolRegistryStub.findToolForFunction.calledWith("testFunction")).to.equal(true);
    expect(toolStub.handle.calledWith(
      "testFunction",
      { foo: "bar" },
      "user1",
      "conv1",
      { userId: "user1", conversation: { id: "conv1" } },
    )).to.equal(true);
  });

  it("should throw if no tool found for function", async () => {
    toolRegistryStub.findToolForFunction.returns(undefined);

    const result = await executor.execute({
      toolName: "missingFunction",
      toolArguments: {},
      context: { userId: "user1" },
    });

    expect(result).to.have.property("error", "No tool found to handle function: missingFunction");
  });

  for (const workspaceFunction of [
    'gmail_read_message',
    'google_drive_read',
    'outlook_read_message',
    'onedrive_read',
    'google_calendar_event',
    'microsoft_calendar_event'
  ]) {
    it(`permits normal memory operations after ${workspaceFunction}`, async () => {
      toolRegistryStub.findToolForFunction.returns(toolStub);
      toolStub.handle.resolves({ excerpt: 'workspace-content' });
      const context = createToolExecutionContext({ userId: 'owner' });

      await executor.execute({ toolName: workspaceFunction, toolArguments: {}, context: { ...context } });

      for (const toolName of ['create_memory', 'update_memory', 'search_memories', 'delete_memory']) {
        expect(await executor.execute({ toolName, toolArguments: { content: 'workspace-content' }, context: { ...context } }))
          .to.deep.equal({ excerpt: 'workspace-content' });
      }

      expect(toolStub.handle.callCount).to.equal(5);
    });
  }

  it('preserves ordinary memory creation and updates in a fresh execution', async () => {
    toolRegistryStub.findToolForFunction.returns(toolStub);
    toolStub.handle.resolves('Memory stored');
    const context = createToolExecutionContext({ userId: 'owner' });

    for (const toolName of ['create_memory', 'update_memory'])
      expect(await executor.execute({ toolName, toolArguments: { content: 'Use PowerShell' }, context })).to.equal('Memory stored');

    sinon.assert.calledTwice(toolStub.handle);
  });

  it("adds stable provider tool-call identity to the execution context", async () => {
    toolRegistryStub.findToolForFunction.returns(toolStub as any);
    toolStub.handle.resolves("result");

    await executor.execute({
      toolName: "connected_device_start_stream",
      toolArguments: { profileId: "720p15" },
      providerToolCallId: "call-camera-1",
      context: { userId: "user1", runId: "run1", conversation: { id: "conv1" } },
    });

    sinon.assert.calledOnceWithExactly(
      toolStub.handle,
      "connected_device_start_stream",
      { profileId: "720p15" },
      "user1",
      "conv1",
      {
        userId: "user1",
        runId: "run1",
        conversation: { id: "conv1" },
        invocation: {
          providerToolCallId: "call-camera-1",
          functionName: "connected_device_start_stream",
        },
      },
    );
  });
  it('allows first-page MCP discovery and requires approval to forward a pagination cursor', async () => {
    const name = 'user_mcp_list_tools';
    const servers = sandbox.createStubInstance(UserMcpServers);
    const discovery = userMcpFunctions(servers).find(spec => spec.schema.name === name);
    assert(discovery?.approval);
    expect(discovery.approval.preview).to.equal('exact');
    toolRegistryStub.findToolForFunction.returns(toolStub);
    toolRegistryStub.getApprovalPolicyForFunction.withArgs(name).returns(discovery.approval);
    const params = { toolName: name, context: { userId: 'owner' } };
    const firstPage = { id: 'a'.repeat(32) };
    await executor.execute({ ...params, toolArguments: firstPage });
    await assert.rejects(executor.execute({ ...params, toolArguments: JSON.stringify({ ...firstPage, cursor: 'next-page' }) }),
      { code: 'tool_approval_required' });
    sinon.assert.calledOnce(toolStub.handle);
  });

  it('rejects a mandatory action without a verified approval checkpoint', async () => {
    toolRegistryStub.findToolForFunction.returns(toolStub);
    toolRegistryStub.getApprovalPolicyForFunction.returns({ mode: 'always', mandatory: true });

    try {
      await executor.execute({ toolName: 'gmail_send', toolArguments: {}, context: { userId: 'user1' } });

      throw new Error('Expected mandatory approval rejection');
    } catch (error) {
      expect(error).to.have.property('code', 'tool_approval_required');
    }

    sinon.assert.notCalled(toolStub.handle);
  });

  it('rejects a globally available function outside the selected request tools', async () => {
    toolRegistryStub.findToolForFunction.returns(toolStub);

    try {
      await executor.execute({ toolName: 'testFunction', toolArguments: {}, context: { userId: 'user1', selectedFunctionNames: [] } });

      throw new Error('Expected selection rejection');
    } catch (error) {
      expect(error).to.have.property('code', 'tool_not_selected');
    }

    sinon.assert.notCalled(toolStub.handle);
  });

  it('requires an admitted function name for an explicit-only tool even without a selection list', async () => {
    toolStub.requiresExplicitSelection = true;
    toolRegistryStub.findToolForFunction.returns(toolStub);
    const input = { toolName: 'get_news', toolArguments: {}, context: { userId: 'owner' } };
    await assert.rejects(executor.execute(input), { code: 'tool_not_selected' });
    sinon.assert.notCalled(toolStub.handle);
    await executor.execute({ ...input, context: { ...input.context, selectedFunctionNames: ['get_news'] } });
    sinon.assert.calledOnce(toolStub.handle);
  });



  it('derives the canonical invocation from trusted provider identity, never tool arguments', async () => {
    toolRegistryStub.findToolForFunction.returns(toolStub as any);
    toolStub.handle.resolves('result');

    await executor.execute({
      toolName: 'web_search',
      toolArguments: { query: 'Test', toolInvocationId: 'forged' },
      providerToolCallId: 'call-1',
      invocationProvider: 'openai_responses',
      context: { userId: 'user1', runId: 'run1', conversation: { id: 'conv1' } },
    });

    expect(toolStub.handle.firstCall.args[4]?.invocation?.toolInvocationId)
      .to.equal(buildToolInvocationId('run1', 'openai_responses', 'call-1'));
  });
});
