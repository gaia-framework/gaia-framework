import { expect } from "chai";
import { LLMInputContentItem, Message } from "../../../../../../domain/models/messages/Message.js";
import { prepareOpenAIResponsesInput } from "./OpenAIResponsesInput.js";

describe("prepareOpenAIResponsesInput", () => {
  const userMessage: Message<LLMInputContentItem> = {
    role: 'user',
    content: [{ type: 'text', text: 'Hello' }],
  };

  it("uses explicit instructions and removes system messages", () => {
    const messages: Message<LLMInputContentItem>[] = [
      { role: 'system', content: [{ type: 'text', text: 'Stored guidance' }] },
      userMessage,
    ];

    const result = prepareOpenAIResponsesInput(messages, 'Explicit guidance');

    expect(result).to.deep.equal({
      messages: [userMessage],
      instructions: 'Explicit guidance',
    });
    expect(messages).to.have.length(2);
  });

  it("combines canonical system text in original order", () => {
    const result = prepareOpenAIResponsesInput([
      { role: 'system', content: [{ type: 'text', text: 'First' }, { type: 'reasoning_text', text: 'Hidden' }] },
      userMessage,
      { role: 'system', content: [{ type: 'text', text: 'Second' }] },
    ]);

    expect(result.messages).to.deep.equal([userMessage]);
    expect(result.instructions).to.equal('First\n\nSecond');
  });

  it("leaves instructions absent when no guidance exists", () => {
    expect(prepareOpenAIResponsesInput([userMessage])).to.deep.equal({
      messages: [userMessage],
      instructions: undefined,
    });
  });
});
