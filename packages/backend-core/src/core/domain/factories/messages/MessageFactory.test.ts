import { expect } from "chai";
import sinon from "sinon";
import { MessageFactory } from "./MessageFactory.js";
import { Message, TextContentItem } from "../../models/messages/Message.js";

describe("MessageFactory", () => {
  let uuidStub: sinon.SinonStub;

  beforeEach(() => {
    uuidStub = sinon.stub();
    uuidStub.returns("test-uuid");

    (MessageFactory as any).uuidv4 = uuidStub;
  });

  afterEach(() => {
    sinon.restore();
  });

  it("should use provided id and timestamp if present", () => {
    const now = new Date();
    const message: Message = {
      id: "existing-id",
      role: "user",
      content: [{ type: "text", text: "hello" } as TextContentItem],
      timestamp: now,
      conversationId: "conv1"
    };
    const result = MessageFactory.create(message);

    expect(result.id).to.equal("existing-id");
    expect(result.timestamp).to.equal(now);
    expect(result.role).to.equal("user");
    expect(result.content[0]).to.have.property("text", "hello");
    expect(result.conversationId).to.equal("conv1");
  });

  it("should generate id and timestamp if missing", () => {
    const message: Message = {
      role: "assistant",
      content: [{ type: "text", text: "hi" } as TextContentItem],
      conversationId: "conv2"
    };
    const result = MessageFactory.create(message);

    expect(result.id).to.be.a("string");
    expect(result.timestamp).to.be.instanceOf(Date);
    expect(result.role).to.equal("assistant");
    expect(result.content[0]).to.have.property("text", "hi");
    expect(result.conversationId).to.equal("conv2");
  });

  it("should preserve null conversationId", () => {
    const message: Message = {
      role: "system",
      content: [{ type: "text", text: "system msg" } as TextContentItem],
      conversationId: null
    };
    const result = MessageFactory.create(message);

    expect(result.conversationId).to.be.null;
  });

  it("should handle empty content array", () => {
    const message: Message = {
      role: "user",
      content: [],
    };
    const result = MessageFactory.create(message);

    expect(result.content).to.deep.equal([]);
  });

  it('preserves voice provenance through normal message creation', () => {
    const voice = {
      sessionId: 'session',
      taskId: 'task',
      kind: 'task_result' as const,
      contextRevision: 4
    };

    expect(MessageFactory.create({ role: 'assistant', content: [], voice }).voice).to.deep.equal(voice);
  });
});
