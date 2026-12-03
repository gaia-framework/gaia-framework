import { expect } from "chai";
import sinon from "sinon";
import { SecurityEventServiceImpl } from "./SecurityEventServiceImpl.js";
import { SecurityEventRepository } from "../../../domain/ports/repositories/security/SecurityEventRepository.js";
import { SecurityEventService } from "../../../domain/ports/services/security/SecurityEventService.js";
import { SecurityEventRepositoryImpl } from "../../persistence/repositories/security/SecurityEventRepositoryImpl.js";
import { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';
import { TelemetryMetricsService } from '../telemetry/TelemetryMetricsService.js';

describe("SecurityEventServiceImpl", () => {
  let repository: sinon.SinonStubbedInstance<SecurityEventRepository>;
  let metricsService: sinon.SinonStubbedInstance<MetricsService>;
  let service: SecurityEventService;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    repository = sandbox.createStubInstance(SecurityEventRepositoryImpl);
    metricsService = sandbox.createStubInstance(TelemetryMetricsService as any);
    service = new SecurityEventServiceImpl(repository, metricsService);
  });

  afterEach(() => {
    sandbox.restore();
  });

  it("records a security event through the repository", async () => {
    const event = {
      userId: "user-1",
      eventType: "account_recovery_failed",
      severity: "warning" as const,
      outcome: "failure" as const,
      ip: "1.2.3.4",
      userAgent: "UA",
      metadata: { reason: "inactive_token" },
    };
    const created = {
      id: "event-1",
      createdAt: new Date(),
      ...event,
    };
    repository.create.resolves(created);

    const result = await service.record(event);
    expect(result).to.equal(created);
    sinon.assert.calledOnceWithExactly(repository.create, event);
    sinon.assert.called(metricsService.incrementCounter);
  });

  it("counts recent security events through the repository", async () => {
    const filters = {
      userId: "user-1",
      types: ["account_recovery_failed"],
      since: new Date("2026-03-30T00:00:00.000Z"),
      outcome: "failure" as const,
    };
    repository.countRecent.resolves(4);

    const result = await service.countRecent(filters);
    expect(result).to.equal(4);
    sinon.assert.calledOnceWithExactly(repository.countRecent, filters);
  });
});