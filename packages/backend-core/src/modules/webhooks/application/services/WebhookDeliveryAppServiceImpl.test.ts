import { expect } from "chai";
import sinon from "sinon";
import { WebhookDeliveryRepository } from "../../domain/ports/repositories/WebhookDeliveryRepository.js";
import { WebhookDelivery } from "../../domain/models/WebhookDelivery.js";
import { WebhookDeliveryAppServiceImpl } from "./WebhookDeliveryAppServiceImpl.js";

describe("WebhookDeliveryAppServiceImpl", () => {
  let repo: sinon.SinonStubbedInstance<WebhookDeliveryRepository>;
  let service: WebhookDeliveryAppServiceImpl;

  const fakeDelivery: WebhookDelivery = {
    id: "id1",
    provider: "github",
    externalId: "ext-1",
    event: "push",
    status: "received",
    receivedAt: new Date(),
    attempts: 0,
    payload: { foo: "bar" }
  };

  beforeEach(() => {
    repo = {
      upsertDelivery: sinon.stub(),
      getById: sinon.stub(),
      getByProviderAndExternalId: sinon.stub(),
      markQueued: sinon.stub(),
    } as any;
    service = new WebhookDeliveryAppServiceImpl(repo);
  });

  it("should upsert a delivery", async () => {
    (repo.upsertDelivery as sinon.SinonStub).resolves(fakeDelivery);
    const result = await service.upsertDelivery(fakeDelivery);
    expect(result).to.equal(fakeDelivery);
    sinon.assert.calledWith(repo.upsertDelivery, fakeDelivery);
  });

  it("should get a delivery by id", async () => {
    (repo.getById as sinon.SinonStub).resolves(fakeDelivery);
    const result = await service.getById("id1");
    expect(result).to.equal(fakeDelivery);
    sinon.assert.calledWith(repo.getById, "id1");
  });

  it("should get a delivery by provider and externalId", async () => {
    (repo.getByProviderAndExternalId as sinon.SinonStub).resolves(fakeDelivery);
    const result = await service.getByProviderAndExternalId("github", "ext-1");
    expect(result).to.equal(fakeDelivery);
    sinon.assert.calledWith(repo.getByProviderAndExternalId, "github", "ext-1");
  });

  it("should queue through the authority-aware repository transition", async () => {
    (repo.markQueued as sinon.SinonStub).resolves(true);
    const input = {
      runId: "run-1",
      deliveryId: "delivery-1",
      jobId: "job-1",
      now: new Date(),
    };

    expect(await service.markQueued(input)).to.equal(true);
    sinon.assert.calledOnceWithExactly(repo.markQueued as sinon.SinonStub, input);
  });
});
