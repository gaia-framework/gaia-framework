import { expect, use } from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import { KnexDatabaseClient } from "./KnexDatabaseClient.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { WinstonLoggerService } from "../../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import { createConfigService } from "../../../../config/config.js";

use(chaiAsPromised);

describe("KnexDatabaseClient", () => {
  let sandbox: sinon.SinonSandbox;
  let loggerServiceStub: sinon.SinonStubbedInstance<LoggerService>;
  let applyKnexMigrationModeStub: sinon.SinonStub;
  let destroyStub: sinon.SinonStub;
  let rawStub: sinon.SinonStub;
  let knexClientStub: any;
  let knexDatabaseClient: KnexDatabaseClient;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    loggerServiceStub = sandbox.createStubInstance<LoggerService>(WinstonLoggerService);
    applyKnexMigrationModeStub = sandbox.stub().resolves();
    destroyStub = sandbox.stub().resolves();
    rawStub = sandbox.stub().resolves();
    knexClientStub = { destroy: destroyStub, raw: rawStub };
    knexDatabaseClient = new KnexDatabaseClient(
      loggerServiceStub,
      knexClientStub,
      createConfigService({
        database: {
          type: "sqlite",
          migrations: { mode: "auto" },
        },
      }),
      applyKnexMigrationModeStub,
    );
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("connect", () => {
    it("should wait for database, log, and run migrations", async () => {
      await knexDatabaseClient.connect();
      expect(loggerServiceStub.info.firstCall.args[0]).to.equal("Waiting for database to be ready...");
      expect(rawStub.calledOnceWithExactly('SELECT 1')).to.equal(true);
      expect(loggerServiceStub.info.calledWith("Database is reachable.")).to.equal(true);
      expect(loggerServiceStub.info.calledWith("Connecting to Knex database.", { migrationMode: "auto" })).to.equal(true);
      expect(applyKnexMigrationModeStub.calledOnceWithExactly(
        loggerServiceStub,
        knexClientStub,
        "auto",
        undefined,
      )).to.equal(true);
      expect(loggerServiceStub.info.lastCall.args[0]).to.equal("Knex database connected.");
    });

    it("should retry if database is not ready and eventually succeed", async () => {
      rawStub.onFirstCall().rejects(new Error("not ready"));
      rawStub.onSecondCall().resolves();
      const clock = sandbox.useFakeTimers();
      const connectPromise = knexDatabaseClient.connect();
      await clock.tickAsync(2000); // Simulate delayMs
      await connectPromise;
      expect(rawStub.callCount).to.equal(2);
      expect(loggerServiceStub.warn.calledWithMatch(sinon.match(/Database not ready/))).to.equal(true);
      expect(loggerServiceStub.info.calledWith("Database is reachable.")).to.equal(true);
    });

    it("should throw if database is never ready", async () => {
      rawStub.rejects(new Error("never ready"));
      const clock = sandbox.useFakeTimers();
      const connectPromise = knexDatabaseClient.connect();
      await clock.tickAsync(20000); // 10 retries * 2000ms
      await expect(connectPromise).to.be.rejectedWith("Database not reachable after multiple attempts.");
      expect(rawStub.callCount).to.equal(10);
      expect(loggerServiceStub.warn.callCount).to.equal(10);
    });
  });

  describe("disconnect", () => {
    it("should destroy knex client and log", async () => {
      await knexDatabaseClient.disconnect();
      expect(destroyStub.calledOnce).to.equal(true);
      expect(loggerServiceStub.info.calledWith("Knex database disconnected.")).to.equal(true);
    });
  });
});
