import { injectable } from "inversify";
import type { RealtimeMediaStagingStore } from "../../application/ports/RealtimeMediaStagingStore.js";

@injectable()
export class DisabledRealtimeMediaStagingStore implements RealtimeMediaStagingStore {
  async downloadToFile(): Promise<number> {
    throw new Error("realtime_media_disabled");
  }

  async delete(): Promise<void> {
    throw new Error("realtime_media_disabled");
  }
}
