import { expect } from "chai";
import { isValidRealtimeMediaStagingKey } from "./ProviderRealtimeMediaStagingStore.js";

describe("ProviderRealtimeMediaStagingStore", () => {
  it("accepts the bounded LiveKit recording and JPEG staging keys", () => {
    expect(isValidRealtimeMediaStagingKey("realtime/recordings/recording-1.mp4")).to.equal(true);
    expect(isValidRealtimeMediaStagingKey("realtime/captures/capture-1.jpg")).to.equal(true);
    expect(isValidRealtimeMediaStagingKey("realtime/captures/capture-1.jpeg")).to.equal(true);
  });

  it("rejects traversal and unsupported extensions", () => {
    expect(isValidRealtimeMediaStagingKey("realtime/../secret.mp4")).to.equal(false);
    expect(isValidRealtimeMediaStagingKey("realtime/captures/capture-1.png")).to.equal(false);
  });
});
