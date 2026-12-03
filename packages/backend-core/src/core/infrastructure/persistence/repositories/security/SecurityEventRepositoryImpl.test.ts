import { expect } from "chai";
import sinon from "sinon";
import { SecurityEventRepositoryImpl } from "./SecurityEventRepositoryImpl.js";
import { SecurityEventDao } from "../../dao/SecurityEventDao.js";
import { KnexSecurityEventDao } from "../../dao/knex/KnexSecurityEventDao.js";

describe("SecurityEventRepositoryImpl", () => {
  let daoMock: sinon.SinonStubbedInstance<SecurityEventDao>;
  let repository: SecurityEventRepositoryImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    daoMock = sandbox.createStubInstance(KnexSecurityEventDao);
    repository = new SecurityEventRepositoryImpl(daoMock);
  });

  afterEach(() => {
    sandbox.restore();
  });

  it("creates a security event through the dao", async () => {
    const event = {
      userId: "user-1",
      eventType: "self_service_verification_succeeded",
      severity: "info" as const,
      outcome: "success" as const,
      ip: "1.2.3.4",
      userAgent: "UA",
      metadata: { provider: "msentra" },
    };
    const created = {
      id: "event-1",
      createdAt: new Date(),
      ...event,
    };
    daoMock.create.resolves(created);

    const result = await repository.create(event);
    expect(result).to.equal(created);
    sinon.assert.calledOnceWithExactly(daoMock.create, event);
  });

  it("counts recent security events through the dao", async () => {
    const filters = {
      userId: "user-1",
      types: ["account_recovery_failed"],
      since: new Date("2026-03-30T00:00:00.000Z"),
      outcome: "failure" as const,
    };
    daoMock.countRecent.resolves(3);

    const result = await repository.countRecent(filters);
    expect(result).to.equal(3);
    sinon.assert.calledOnceWithExactly(daoMock.countRecent, filters);
  });
});