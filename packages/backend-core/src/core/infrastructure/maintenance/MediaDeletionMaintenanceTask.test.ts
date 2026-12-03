import { expect } from "chai";
import sinon from "sinon";
import type { ConfigService } from "@gaia-framework/config";
import type { MediaAppService } from "../../application/services/media/MediaAppService.js";
import { MediaDeletionMaintenanceTask } from "./MediaDeletionMaintenanceTask.js";

describe("MediaDeletionMaintenanceTask", () => {
  it("retries bounded pending deletions and forwards cancellation", async () => {
    const getBoolean = sinon.stub();
    getBoolean.withArgs("objectStorage.enabled").returns(true);
    const config = { getBoolean } as unknown as ConfigService;
    const mediaAppService = {
      retryPendingDeletions: sinon.stub().resolves({ attempted: 2, deleted: 1, deferred: 1 }),
    } as unknown as MediaAppService;
    const abortController = new AbortController();
    const task = new MediaDeletionMaintenanceTask(config, mediaAppService);

    expect(task.enabled).to.equal(true);
    expect(await task.run({ now: new Date(), trigger: "interval", abortSignal: abortController.signal }))
      .to.deep.include({ details: { attempted: 2, deleted: 1, deferred: 1 } });
    sinon.assert.calledOnceWithExactly(
      (mediaAppService.retryPendingDeletions as sinon.SinonStub),
      { limit: 100, abortSignal: abortController.signal },
    );
  });
});
