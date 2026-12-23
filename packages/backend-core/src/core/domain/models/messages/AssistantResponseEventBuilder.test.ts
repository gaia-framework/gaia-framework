import { expect } from "chai";
import { AssistantResponseEventBuilder } from "./AssistantResponseEventBuilder.js";
import type { MessageEvent, ReasoningTextDoneEvent } from "./MessageEvent.js";

describe("AssistantResponseEventBuilder", () => {
  it("appends reasoning and tool updates in observed order", () => {
    const builder = new AssistantResponseEventBuilder();
    const toolStarted = {
      type: "tool_invocation" as const,
      toolInvocationId: "tool-1",
      toolId: "calculator",
      functionName: "calculator",
      status: "started" as const,
    };
    const toolCompleted = {
      ...toolStarted,
      status: "completed" as const,
      displayResult: { value: { result: 4 } },
    };

    const firstReasoningEvent = builder.appendReasoningText("I should calculate first.") as ReasoningTextDoneEvent | null;
    expect(firstReasoningEvent).to.deep.include({
      event: "message.reasoning_text.done",
      text: "I should calculate first.",
    });
    expect(firstReasoningEvent?.contentItemId).to.equal("gaia_reasoning_1");
    expect(builder.upsertToolInvocation(toolStarted)).to.deep.include({
      event: "message.tool_invocation.updated",
      toolInvocation: toolStarted,
    });
    const secondReasoningEvent = builder.appendReasoningText("Now I can answer.") as ReasoningTextDoneEvent | null;
    expect(secondReasoningEvent).to.deep.include({
      event: "message.reasoning_text.done",
      text: "Now I can answer.",
    });
    expect(secondReasoningEvent?.contentItemId).to.equal("gaia_reasoning_2");
    expect(builder.upsertToolInvocation(toolCompleted)).to.deep.include({
      event: "message.tool_invocation.updated",
      toolInvocation: toolCompleted,
    });

    expect(builder.getContentPrefix()).to.deep.equal([
      { type: "reasoning_text", contentItemId: firstReasoningEvent?.contentItemId, text: "I should calculate first." },
      toolCompleted,
      { type: "reasoning_text", contentItemId: secondReasoningEvent?.contentItemId, text: "Now I can answer." },
    ]);
  });

  it("continues after sparse reasoning IDs when recovering a response", () => {
    const earlier = { type: 'reasoning_text' as const, text: 'Summary', contentItemId: 'gaia_reasoning_2' };
    const builder = new AssistantResponseEventBuilder([earlier]);
    expect(builder.appendReasoningText('Summary')).to.have.property('contentItemId', 'gaia_reasoning_3');
    expect(builder.getContentPrefix()).to.deep.equal([earlier, { ...earlier, contentItemId: 'gaia_reasoning_3' }]);
  });

  it("does not move or downgrade terminal tool invocation content", () => {
    const toolStarted = {
      type: "tool_invocation" as const,
      toolInvocationId: "tool-1",
      toolId: "lookup",
      functionName: "lookup",
      status: "started" as const,
    };
    const toolCompleted = {
      ...toolStarted,
      status: "completed" as const,
    };
    const builder = new AssistantResponseEventBuilder([
      { type: "reasoning_text", text: "Recovered reasoning." },
      toolCompleted,
    ]);

    expect(builder.upsertToolInvocation(toolStarted)).to.be.null;

    const completedMessage = builder.completeMessage({
      role: "assistant",
      content: [
        toolStarted,
        { type: "reasoning_text", text: "Recovered reasoning." },
        { type: "text", text: "Done." },
      ],
    });

    expect(completedMessage).to.deep.equal({
      event: "message.completed",
      type: "message.completed",
      message: {
        role: "assistant",
        content: [
          { type: "reasoning_text", text: "Recovered reasoning." },
          toolCompleted,
          { type: "text", contentItemId: "gaia_text_1", text: "Done." },
        ],
      },
    });
  });

  it('keeps cancelled invocation identity and rejects stale approval or executed outcome replacement', () => {
    const item = {
      type: 'tool_invocation' as const,
      toolInvocationId: 'call',
      toolId: 'calculator',
      functionName: 'calculator',
      status: 'requires_approval' as const
    };
    const builder = new AssistantResponseEventBuilder([item]);

    expect(builder.upsertToolInvocation({
      ...item,
      status: 'cancelled'
    })).not.to.be.null;
    expect(builder.upsertToolInvocation(item)).to.be.null;
    expect(builder.getContentPrefix()).to.have.length(1);
    expect(builder.getContentPrefix()[0]).to.include({ toolInvocationId: 'call', status: 'cancelled' });

    for (const status of ['executing', 'completed', 'failed', 'rejected', 'denied'] as const) {
      const active = new AssistantResponseEventBuilder([{
        ...item,
        status
      }]);

      expect(active.upsertToolInvocation({
        ...item,
        status: 'cancelled'
      })).to.be.null;
      expect(active.getContentPrefix()[0]).to.include({ status });
    }
  });

  it("assigns stable ids to completed text items without renumbering existing ids", () => {
    const builder = new AssistantResponseEventBuilder();

    const completedMessage = builder.completeMessage({
      role: "assistant",
      content: [
        { type: "text", contentItemId: "provider_text_1", text: "First." },
        { type: "text", text: "Second." },
      ],
    });

    expect((completedMessage as MessageEvent).message?.content).to.deep.equal([
      { type: "text", contentItemId: "provider_text_1", text: "First." },
      { type: "text", contentItemId: "gaia_text_2", text: "Second." },
    ]);
  });

  it("allocates final text after recovered pre-approval content", () => {
    const builder = new AssistantResponseEventBuilder([{
      type: "intermediate_text",
      contentItemId: "gaia_text_1",
      text: "I will run the approved tool now.",
    }]);

    const completedMessage = builder.completeMessage({
      role: "assistant",
      content: [{ type: "text", text: "The approved tool completed." }],
    });

    expect((completedMessage as MessageEvent).message?.content).to.deep.equal([
      {
        type: "intermediate_text",
        contentItemId: "gaia_text_1",
        text: "I will run the approved tool now.",
      },
      { type: "text", contentItemId: "gaia_text_2", text: "The approved tool completed." },
    ]);
  });
});
