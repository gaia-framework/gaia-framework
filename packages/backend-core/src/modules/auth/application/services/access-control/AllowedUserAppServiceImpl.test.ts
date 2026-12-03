import { expect } from "chai";
import sinon from "sinon";
import { AllowedUserAppServiceImpl } from "./AllowedUserAppServiceImpl.js";
import { AllowedUserRepository } from "../../../domain/ports/repositories/AllowedUserRepository.js";
import { AllowedUserRepositoryImpl } from "../../../infrastructure/persistence/repositories/AllowedUserRepositoryImpl.js";

describe("AllowedUserAppServiceImpl", () => {
  let repoMock: sinon.SinonStubbedInstance<AllowedUserRepository>;
  let service: AllowedUserAppServiceImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    repoMock = sandbox.createStubInstance(AllowedUserRepositoryImpl);
    service = new AllowedUserAppServiceImpl(repoMock);
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("allowEmail", () => {
    it("should allow email if not existing", async () => {
      repoMock.findByEmail.resolves(null);
      repoMock.create.resolves();

      await service.allowEmail("test@example.com", "admin");
      sinon.assert.calledOnceWithExactly(repoMock.create, sinon.match({
        email: "test@example.com",
        addedBy: "admin",
        addedAt: sinon.match.date
      }));
    });

    it("should not allow email if already exists", async () => {
      repoMock.findByEmail.resolves({ id: "a", email: "test@example.com", addedBy: "admin", addedAt: new Date() });

      await service.allowEmail("test@example.com", "admin");
      sinon.assert.notCalled(repoMock.create);
    });
  });

  describe("removeEmail", () => {
    it("should remove allowed email", async () => {
      repoMock.deleteByEmail.resolves();

      await service.removeEmail("test@example.com");
      sinon.assert.calledOnceWithExactly(repoMock.deleteByEmail, "test@example.com");
    });
  });

  describe("isAllowed", () => {
    it("should return true if email is allowed", async () => {
      repoMock.findByEmail.resolves({ id: "a", email: "test@example.com", addedBy: "admin", addedAt: new Date() });

      const result = await service.isAllowed("test@example.com");
      expect(result).to.equal(true);
    });

    it("should return false if email is not allowed", async () => {
      repoMock.findByEmail.resolves(null);

      const result = await service.isAllowed("notallowed@example.com");
      expect(result).to.equal(false);
    });
  });

  describe("listAllowed", () => {
    it("should list all allowed users", async () => {
      const users = [
        { id: "a", email: "a@example.com", addedBy: "admin", addedAt: new Date() },
        { id: "b", email: "b@example.com", addedBy: "admin", addedAt: new Date() }
      ];
      repoMock.findAll.resolves(users);

      const result = await service.listAllowed();
      expect(result).to.equal(users);
      sinon.assert.calledOnce(repoMock.findAll);
    });
  });
});