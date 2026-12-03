import { expect } from "chai";
import sinon from "sinon";
import { TaskScheduleService } from "./TaskScheduleService.js";
import { ConfigService } from "@gaia-framework/config";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";

describe("TaskScheduleService", () => {
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let loggerService: sinon.SinonStubbedInstance<WinstonLoggerService>;
  let service: TaskScheduleService;

  beforeEach(() => {
    configService = sinon.createStubInstance(ConfigService);
    loggerService = sinon.createStubInstance(WinstonLoggerService);

    service = new TaskScheduleService(configService, loggerService);
  });

  afterEach(() => {
    sinon.restore();
  });

  it("rejects one-time dueAt values that are materially in the past", () => {
    expect(() => service.validateSchedule({
      dueAt: new Date("2026-03-25T18:12:00.000Z"),
      timezone: "America/New_York",
    }, new Date("2026-03-25T18:12:51.000Z"))).to.throw("dueAt must be in the future");
  });

  it("allows slight past-due drift within the grace window", () => {
    service.validateSchedule({
      dueAt: new Date("2026-03-25T18:12:45.000Z"),
      timezone: "UTC",
    }, new Date("2026-03-25T18:12:51.000Z"));

    sinon.assert.calledOnce(loggerService.warn as sinon.SinonStub);
  });

  it("treats dueAt as an absolute instant rather than reinterpreting it with timezone", () => {
    const nextTriggerAt = service.computeInitialNextTriggerAt({
      dueAt: new Date("2026-03-25T07:17:00.000Z"),
      timezone: "America/New_York",
    }, new Date("2026-03-25T07:16:00.000Z"));

    expect(nextTriggerAt.toISOString()).to.equal("2026-03-25T07:17:00.000Z");
  });
});