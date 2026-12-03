import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { WinstonLoggerService } from "../../services/logging/WinstonLoggerService.js";
import { InMemoryRunProcessingLeaseService } from "./InMemoryRunProcessingLeaseService.js";
import assert from 'node:assert/strict';
import { RunExecutionLeaseLostError } from '../../../domain/errors/RunExecutionLeaseLostError.js';

describe("InMemoryRunProcessingLeaseService", () => {
  let sandbox: sinon.SinonSandbox;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let loggerService: sinon.SinonStubbedInstance<WinstonLoggerService>;
  let service: InMemoryRunProcessingLeaseService;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    configService = sandbox.createStubInstance(ConfigService);
    loggerService = sandbox.createStubInstance(WinstonLoggerService);
    configService.getOptionalNumber.withArgs("queues.registry.runs.leaseDurationMs").returns(1_000);
    service = new InMemoryRunProcessingLeaseService(configService, loggerService);
  });

  afterEach(() => {
    sandbox.restore();
  });

  it("allows only one active owner at a time", async () => {
    expect(await service.tryAcquire("run-1", "owner-1")).to.equal(true);
    expect(await service.tryAcquire("run-1", "owner-2")).to.equal(false);
  });

  it("allows takeover after expiry and rejects late renewals", async () => {
    const clock = sandbox.useFakeTimers({ now: new Date("2026-03-23T00:00:00Z") });

    expect(await service.tryAcquire("run-1", "owner-1")).to.equal(true);

    await clock.tickAsync(1_001);

    expect(await service.renew("run-1", "owner-1")).to.equal(false);
    expect(await service.tryAcquire("run-1", "owner-2")).to.equal(true);
  });

  it("releases only for the current owner", async () => {
    await service.tryAcquire("run-1", "owner-1");

    await service.release("run-1", "owner-2");
    expect(await service.tryAcquire("run-1", "owner-3")).to.equal(false);

    await service.release("run-1", "owner-1");
    expect(await service.tryAcquire("run-1", "owner-3")).to.equal(true);
  });

  it('explicitly grants local mutation authority only while ownership is current and unexpired', async () => {
    const clock = sandbox.useFakeTimers();
    await assert.rejects(service.getMutationAuthority('run-1', 'owner-1'), RunExecutionLeaseLostError);
    await service.tryAcquire('run-1', 'owner-1');
    expect(await service.getMutationAuthority('run-1', 'owner-1')).to.be.undefined;
    await assert.rejects(service.getMutationAuthority('run-1', 'owner-2'), RunExecutionLeaseLostError);
    await clock.tickAsync(1001);
    await assert.rejects(service.getMutationAuthority('run-1', 'owner-1'), RunExecutionLeaseLostError);
    await service.tryAcquire('run-1', 'owner-2');
    await assert.rejects(service.getMutationAuthority('run-1', 'owner-1'), RunExecutionLeaseLostError);
  });
});
