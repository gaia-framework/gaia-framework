import { expect } from "chai";
import sinon from "sinon";
import { DefaultToolInvocationService } from "./DefaultToolInvocationService.js";

describe("DefaultToolInvocationService", () => {
  it('recovers each resource at its highest public revision regardless of completion order', async () => {
    const saved = (resourceId: string, revision: number) => ({
      toolId: 'order', functionName: 'edit', status: 'completed',
      displayResult: { value: { resourceId, revision, confirmation: 'Saved ' + revision } }
    });
    const hidden = { ...saved('cart', 4), displayResult: { ...saved('cart', 4).displayResult, redactions: [{ path: '$' }] } };
    const repository = { getCompletedResults: sinon.stub().resolves([saved('cart', 3), saved('cart', 1), hidden, saved('menu', 2)]) };
    const registry = { functionOwners: () => new Map([['edit', {}]]), offersVoiceReceipt: () => true,
      findToolForFunction: () => ({ id: 'order' }) };
    const service = new DefaultToolInvocationService(repository as never, registry as never, {} as never);
    expect(await service.recoverVoiceReceipts('conversation', [])).to.deep.equal([]);
    expect(await service.recoverVoiceReceipts('conversation', ['run'])).to.deep.equal([
      saved('cart', 3).displayResult.value, saved('menu', 2).displayResult.value
    ]);
    sinon.assert.calledOnceWithExactly(repository.getCompletedResults, 'conversation', ['run'], ['edit']);
  });
  it("requires a registered public receipt on the completed invocation", () => {
    const enabled = sinon.stub().returns(true);
    const registry = { findToolForFunction: () => ({ id: 'cart' }), offersVoiceReceipt: enabled };
    const service = new DefaultToolInvocationService({} as never, registry as never, {} as never);
    const value = { resourceId: 'cart', revision: 1, confirmation: 'Two tacos.' };
    const item = { type: 'tool_invocation' as const, toolInvocationId: 'inv', toolId: 'cart',
      functionName: 'edit', status: 'completed' as const, displayResult: { value } };
    expect(service.readVoiceReceipt(item)).to.deep.equal(value);
    expect(service.readVoiceReceipt({ ...item, status: 'failed' })).to.equal(undefined);
    expect(service.readVoiceReceipt({ ...item, displayResult: { value: { ...value, revision: -1 } } })).to.equal(undefined);
    expect(service.readVoiceReceipt({ ...item, displayResult: { value, redactions: [{ path: '$', reason: 'policy' }] } })).to.equal(undefined);
    enabled.returns(false);
    expect(service.readVoiceReceipt(item)).to.equal(undefined);
  });

  it("stores optional tool display media before persistence", async () => {
    const repository = {
      upsert: sinon.stub().callsFake(async (input) => ({
        ...input,
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
      pruneProviderRefsForTerminalRuns: sinon.stub(),
    };
    const toolRegistry = {
      findToolForFunction: sinon.stub().returns(undefined),
      getArgumentDisplayPolicyForFunction: sinon.stub().returns(undefined),
    };
    const media = {
      storeDisplayMedia: sinon.stub().callsFake(async (display) => ({
        ...display,
        value: [{ type: "image", mediaId: "11111111-1111-4111-8111-111111111111" }],
      })),
    };
    const service = new DefaultToolInvocationService(repository as any, toolRegistry as any, media as any);

    const result = await service.updateProviderToolInvocation({
      runId: "run-1",
      userId: "user-1",
      conversationId: "conversation-1",
      provider: "openai_responses",
      providerToolCallId: "call-1",
      functionName: "local_agent_take_screenshot",
      status: "completed",
      rawResult: [{ type: "input_image", image_url: "data:image/png;base64,aGVsbG8=" }],
    });

    sinon.assert.calledOnce(media.storeDisplayMedia);
    expect(JSON.stringify(repository.upsert.firstCall.args[0])).not.to.contain("data:image/");
    sinon.assert.calledWithMatch(media.storeDisplayMedia, sinon.match.any, {
      runId: "run-1",
      scope: sinon.match(/tool-displays/),
    });
    expect((result.displayResult?.value as any[])[0]).to.deep.equal({
      type: "image",
      mediaId: "11111111-1111-4111-8111-111111111111",
    });
  });
});
