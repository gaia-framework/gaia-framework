import { expect } from "chai";
import sinon from "sinon";
import { ExecutionRunAppServiceImpl } from "./ExecutionRunAppServiceImpl.js";
import { ExecutionRunRepository } from "../../domain/ports/repositories/ExecutionRunRepository.js";
import { ExecutionRun } from "../../domain/models/ExecutionRun.js";

describe("ExecutionRunAppServiceImpl", () => {
  let repo: sinon.SinonStubbedInstance<ExecutionRunRepository>;
  let service: ExecutionRunAppServiceImpl;

  const fakeRun: ExecutionRun = {
    id: "run-1",
    type: "webhook.process",
    status: "queued",
    triggerKind: "webhook_delivery",
    triggerId: "delivery-1",
    queueProvider: "bullmq",
    queueName: "webhook-jobs",
    queueJobId: "job-1",
    attempts: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    startedAt: new Date(),
    finishedAt: undefined,
    lastError: undefined,
    metadata: { foo: "bar" }
  };

  beforeEach(() => {
    repo = {
      createRun: sinon.stub(),
      updateRunStatus: sinon.stub(),
      getRunById: sinon.stub(),
      getRunsByTrigger: sinon.stub()
    } as unknown as sinon.SinonStubbedInstance<ExecutionRunRepository>;
    service = new ExecutionRunAppServiceImpl(repo);
  });

  describe("createRun", () => {
    it("should call repo.createRun and return the result", async () => {
      (repo.createRun as sinon.SinonStub).resolves(fakeRun);
      const result = await service.createRun({ type: "webhook.process" });
      expect(result).to.equal(fakeRun);
      sinon.assert.calledWith(repo.createRun, { type: "webhook.process" });
    });
  });

  describe("updateRunStatus", () => {
    it("should call repo.updateRunStatus with id, status, and fields", async () => {
      (repo.updateRunStatus as sinon.SinonStub).resolves();
      await service.updateRunStatus("run-1", "succeeded", { lastError: undefined });
      sinon.assert.calledWith(repo.updateRunStatus, "run-1", "succeeded", { lastError: undefined });
    });

    it("should call repo.updateRunStatus with id and status if fields not provided", async () => {
      (repo.updateRunStatus as sinon.SinonStub).resolves();
      await service.updateRunStatus("run-1", "failed");
      sinon.assert.calledWith(repo.updateRunStatus, "run-1", "failed", undefined);
    });
  });

  describe("getRunById", () => {
    it("should call repo.getRunById and return the result", async () => {
      (repo.getRunById as sinon.SinonStub).resolves(fakeRun);
      const result = await service.getRunById("run-1");
      expect(result).to.equal(fakeRun);
      sinon.assert.calledWith(repo.getRunById, "run-1");
    });

    it("should return null if run not found", async () => {
      (repo.getRunById as sinon.SinonStub).resolves(null);
      const result = await service.getRunById("run-404");
      expect(result).to.be.null;
      sinon.assert.calledWith(repo.getRunById, "run-404");
    });
  });

  describe("getRunsByTrigger", () => {
    it("should call repo.getRunsByTrigger and return the result", async () => {
      (repo.getRunsByTrigger as sinon.SinonStub).resolves([fakeRun]);
      const result = await service.getRunsByTrigger("webhook_delivery", "delivery-1");
      expect(result).to.deep.equal([fakeRun]);
      sinon.assert.calledWith(repo.getRunsByTrigger, "webhook_delivery", "delivery-1");
    });

    it("should return empty array if no runs found", async () => {
      (repo.getRunsByTrigger as sinon.SinonStub).resolves([]);
      const result = await service.getRunsByTrigger("webhook_delivery", "delivery-404");
      expect(result).to.deep.equal([]);
      sinon.assert.calledWith(repo.getRunsByTrigger, "webhook_delivery", "delivery-404");
    });
  });
});