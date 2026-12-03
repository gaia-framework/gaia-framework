import { expect } from "chai";
import { InMemoryRunLiveEventBuffer } from "./InMemoryRunLiveEventBuffer.js";

describe("InMemoryRunLiveEventBuffer", () => {
  it("keeps live events isolated per run and removes persisted entries", async () => {
    const buffer = new InMemoryRunLiveEventBuffer();

    await buffer.add({
      id: "event-1",
      runId: "run-1",
      sequence: 1,
      type: "message.delta",
      payload: { delta: "hello" },
      createdAt: new Date("2026-04-13T12:00:00.000Z"),
    } as any);
    await buffer.add({
      id: "event-2",
      runId: "run-2",
      sequence: 1,
      type: "message.delta",
      payload: { delta: "world" },
      createdAt: new Date("2026-04-13T12:00:01.000Z"),
    } as any);

    expect((await buffer.list("run-1")).map((event) => event.id)).to.deep.equal(["event-1"]);
    expect((await buffer.list("run-2")).map((event) => event.id)).to.deep.equal(["event-2"]);

    await buffer.acknowledgePersisted("run-1", 1);

    expect(await buffer.list("run-1")).to.deep.equal([]);
    expect((await buffer.list("run-2")).map((event) => event.id)).to.deep.equal(["event-2"]);
  });
});