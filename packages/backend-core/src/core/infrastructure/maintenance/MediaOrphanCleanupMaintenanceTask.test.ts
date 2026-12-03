import { expect } from "chai";
import sinon from "sinon";
import type { ConfigService } from "@gaia-framework/config";
import type { MediaAppService } from "../../application/services/media/MediaAppService.js";
import { MediaOrphanCleanupMaintenanceTask } from "./MediaOrphanCleanupMaintenanceTask.js";

describe("MediaOrphanCleanupMaintenanceTask", () => {
  it("uses bounded configured cleanup settings and forwards cancellation", async () => {
    const getBoolean = sinon.stub().withArgs("objectStorage.enabled").returns(true);
    const getOptionalBoolean = sinon.stub().withArgs(
      "maintenance.tasks.media.orphanCleanup.enabled",
    ).returns(true);
    const getOptionalNumber = sinon.stub();
    getOptionalNumber.withArgs("maintenance.tasks.media.orphanCleanup.gracePeriodMs").returns(120_000);
    getOptionalNumber.withArgs("maintenance.tasks.media.orphanCleanup.batchSize").returns(25);
    getOptionalNumber.withArgs("maintenance.tasks.media.orphanCleanup.maxBatchesPerRun").returns(3);
    const config = { getBoolean, getOptionalBoolean, getOptionalNumber } as unknown as ConfigService;
    const cleanupOrphanMedia = sinon.stub().resolves({ claimed: 2, deleted: 1, deferred: 1 });
    const mediaAppService = { cleanupOrphanMedia } as unknown as MediaAppService;
    const abortController = new AbortController();
    const clock = sinon.useFakeTimers(new Date("2026-08-10T12:00:00.000Z"));
    try {
      const task = new MediaOrphanCleanupMaintenanceTask(config, mediaAppService);

      expect(task.enabled).to.equal(true);
      expect(await task.run({
        now: new Date(),
        trigger: "interval",
        abortSignal: abortController.signal,
      })).to.deep.include({ details: { claimed: 2, deleted: 1, deferred: 1 } });
      sinon.assert.calledOnceWithExactly(cleanupOrphanMedia, {
        olderThan: new Date("2026-08-10T11:58:00.000Z"),
        batchSize: 25,
        maxBatches: 3,
        abortSignal: abortController.signal,
      });
    } finally {
      clock.restore();
    }
  });

  it("is disabled when object storage or orphan cleanup is disabled", () => {
    const getBoolean = sinon.stub().returns(false);
    const getOptionalBoolean = sinon.stub().returns(true);
    const config = { getBoolean, getOptionalBoolean } as unknown as ConfigService;
    const task = new MediaOrphanCleanupMaintenanceTask(config, {} as MediaAppService);

    expect(task.enabled).to.equal(false);
  });
});
