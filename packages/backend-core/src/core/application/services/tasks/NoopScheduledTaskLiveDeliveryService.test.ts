import { expect } from "chai";
import { NoopScheduledTaskLiveDeliveryService } from "./NoopScheduledTaskLiveDeliveryService.js";

describe("NoopScheduledTaskLiveDeliveryService", () => {
  it("returns a skipped live-delivery result when no adapter is registered", async () => {
    const service = new NoopScheduledTaskLiveDeliveryService();

    const result = await service.deliver({
      deliveryAttemptId: "attempt-1",
      deliveryAttemptNumber: 1,
      taskDefinitionId: "task-1",
      userId: "user-1",
      conversationId: "conv-1",
      message: {
        id: "message-1",
        role: "assistant",
        content: [{ type: "text", text: "Reminder" }],
        timestamp: new Date("2026-03-25T12:00:00.000Z"),
        conversationId: "conv-1",
      },
      preferredChannels: ["websocket"],
    });

    expect(result).to.deep.equal({
      delivered: false,
      outcome: "skipped",
      skippedReason: "No live delivery adapter is registered",
    });
  });
});
