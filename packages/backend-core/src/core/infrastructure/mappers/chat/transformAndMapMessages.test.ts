import { expect } from "chai";
import sinon from "sinon";
import { LLMInputContentItem, Message } from "../../../domain/models/messages/Message.js";
import { ChatMessageMapper } from "./ChatMessageMapper.js";
import { transformAndMapMessages } from "./transformAndMapMessages.js";
import { ChatMessageTransformer } from "../../transformers/ChatMessageTransformer.js";

describe("transformAndMapMessages", () => {
  const firstMessage: Message<LLMInputContentItem> = {
    id: "1",
    role: "user",
    content: [{ type: "text", text: "First" }],
  };
  const secondMessage: Message<LLMInputContentItem> = {
    id: "2",
    role: "assistant",
    content: [{ type: "text", text: "Second" }],
  };

  it("transforms concurrently, maps once, and preserves input order", async () => {
    const firstResult = deferred<Message<LLMInputContentItem>>();
    const secondResult = deferred<Message<LLMInputContentItem>>();
    const transformer: ChatMessageTransformer = {
      transformChatMessage: sinon.stub()
        .onFirstCall().returns(firstResult.promise)
        .onSecondCall().returns(secondResult.promise),
    };
    const mapper: ChatMessageMapper<string> = {
      convertFromMessage: sinon.stub().callsFake(message => message.id ?? ""),
      convertToMessage: sinon.stub(),
    };
    const input = [firstMessage, secondMessage];

    const resultPromise = transformAndMapMessages(input, transformer, mapper);
    secondResult.resolve(secondMessage);
    firstResult.resolve(firstMessage);

    expect(await resultPromise).to.deep.equal(["1", "2"]);
    sinon.assert.callCount(transformer.transformChatMessage as sinon.SinonStub, 2);
    sinon.assert.callCount(mapper.convertFromMessage as sinon.SinonStub, 2);
    expect(input).to.deep.equal([firstMessage, secondMessage]);
  });

  it("propagates transformer failures without mapping", async () => {
    const failure = new Error("media conversion failed");
    const transformer: ChatMessageTransformer = {
      transformChatMessage: sinon.stub().rejects(failure),
    };
    const mapper: ChatMessageMapper<string> = {
      convertFromMessage: sinon.stub(),
      convertToMessage: sinon.stub(),
    };

    await expect(transformAndMapMessages([firstMessage], transformer, mapper)).to.be.rejectedWith(failure);
    sinon.assert.notCalled(mapper.convertFromMessage as sinon.SinonStub);
  });

  it("propagates mapper failures", async () => {
    const failure = new Error("mapping failed");
    const transformer: ChatMessageTransformer = {
      transformChatMessage: sinon.stub().resolves(firstMessage),
    };
    const mapper: ChatMessageMapper<string> = {
      convertFromMessage: sinon.stub().throws(failure),
      convertToMessage: sinon.stub(),
    };

    await expect(transformAndMapMessages([firstMessage], transformer, mapper)).to.be.rejectedWith(failure);
  });
});

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(resolver => {
    resolve = resolver;
  });
  return { promise, resolve };
}
