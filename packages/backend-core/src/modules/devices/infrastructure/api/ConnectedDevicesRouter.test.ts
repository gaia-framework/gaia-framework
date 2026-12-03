import { expect } from "chai";
import express from "express";
import request from "supertest";
import sinon from "sinon";
import { ConnectedDevicesRouter } from "./ConnectedDevicesRouter.js";

describe("ConnectedDevicesRouter", () => {
  function createRouter(
    controller: Record<string, unknown>,
    authMiddleware: Record<string, unknown>,
    loggerService: Record<string, unknown>,
    redeemRateLimit?: number,
  ) {
    const configService = {
      getOptionalNumber: sinon.stub().callsFake((key: string) =>
        key === "connectedDevices.enrollment.redeemRateLimit" ? redeemRateLimit : undefined),
    };
    return new ConnectedDevicesRouter(controller as any, authMiddleware as any, loggerService as any, configService as any);
  }

  it("routes device runtime catalog before dynamic device routes", async () => {
    const controller = {
      listDeviceRuntimes: sinon.stub().callsFake((_req, res) => {
        res.json({ runtimes: [{ name: "pi", displayName: "Raspberry Pi / virtual Pi" }] });
      }),
      getDevice: sinon.stub(),
    };
    const authMiddleware = { authenticate: (_req: any, _res: any, next: any) => next() };
    const loggerService = { warn: sinon.stub() };
    const router = createRouter(controller, authMiddleware, loggerService);
    const app = express();
    app.use("/connected-devices", router.router);

    const response = await request(app).get("/connected-devices/device-runtimes");

    expect(response.status).to.equal(200);
    expect(response.body.runtimes).to.deep.equal([
      { name: "pi", displayName: "Raspberry Pi / virtual Pi" },
    ]);
    expect(controller.listDeviceRuntimes.calledOnce).to.equal(true);
    expect(controller.getDevice.called).to.equal(false);
  });

  it("rate limits unauthenticated enrollment redeem attempts", async () => {
    const controller = {
      redeemEnrollment: sinon.stub().callsFake((_req, res) => {
        res.status(404).json({
          error: "Invalid or expired connected device enrollment code",
          code: "connected_device_enrollment_invalid",
          status: 404,
        });
      }),
    };
    const authMiddleware = { authenticate: (_req: any, _res: any, next: any) => next() };
    const loggerService = { warn: sinon.stub() };
    const router = createRouter(controller, authMiddleware, loggerService);
    const app = express();
    app.use(express.json());
    app.use("/connected-devices", router.router);

    for (let i = 0; i < 20; i += 1) {
      const response = await request(app)
        .post("/connected-devices/enrollments/redeem")
        .send({ code: "WRNG-0000" });
      expect(response.status).to.equal(404);
    }

    const limited = await request(app)
      .post("/connected-devices/enrollments/redeem")
      .send({ code: "WRNG-0000" });

    expect(limited.status).to.equal(429);
    expect(limited.body).to.deep.include({
      code: "connected_device_enrollment_rate_limited",
      status: 429,
    });
    expect(loggerService.warn.calledOnce).to.equal(true);
  });

  it("uses the bounded configured enrollment redemption limit", async () => {
    const controller = {
      redeemEnrollment: sinon.stub().callsFake((_req, res) => res.status(404).end()),
    };
    const authMiddleware = { authenticate: (_req: any, _res: any, next: any) => next() };
    const loggerService = { warn: sinon.stub() };
    const router = createRouter(controller, authMiddleware, loggerService, 2);
    const app = express();
    app.use(express.json());
    app.use("/connected-devices", router.router);

    expect((await request(app).post("/connected-devices/enrollments/redeem").send({ code: "WRNG-0000" })).status).to.equal(404);
    expect((await request(app).post("/connected-devices/enrollments/redeem").send({ code: "WRNG-0000" })).status).to.equal(404);
    expect((await request(app).post("/connected-devices/enrollments/redeem").send({ code: "WRNG-0000" })).status).to.equal(429);
  });

  it("routes device events under a device id", async () => {
    const controller = {
      listEvents: sinon.stub().callsFake((_req, res) => {
        res.json({ events: [{ id: "event-1", eventType: "sensor.temperature.reading" }] });
      }),
      getDevice: sinon.stub(),
    };
    const authMiddleware = { authenticate: (_req: any, _res: any, next: any) => next() };
    const loggerService = { warn: sinon.stub() };
    const router = createRouter(controller, authMiddleware, loggerService);
    const app = express();
    app.use("/connected-devices", router.router);

    const response = await request(app).get("/connected-devices/device-1/events");

    expect(response.status).to.equal(200);
    expect(response.body.events).to.deep.equal([
      { id: "event-1", eventType: "sensor.temperature.reading" },
    ]);
    expect(controller.listEvents.calledOnce).to.equal(true);
    expect(controller.getDevice.called).to.equal(false);
  });

  it("routes fleet events before dynamic device routes", async () => {
    const controller = {
      listFleetEvents: sinon.stub().callsFake((_req, res) => {
        res.json({ events: [{ id: "event-1", eventType: "sensor.motion.detected" }] });
      }),
      getDevice: sinon.stub(),
    };
    const authMiddleware = { authenticate: (_req: any, _res: any, next: any) => next() };
    const loggerService = { warn: sinon.stub() };
    const router = createRouter(controller, authMiddleware, loggerService);
    const app = express();
    app.use("/connected-devices", router.router);

    const response = await request(app).get("/connected-devices/events");

    expect(response.status).to.equal(200);
    expect(response.body.events).to.deep.equal([
      { id: "event-1", eventType: "sensor.motion.detected" },
    ]);
    expect(controller.listFleetEvents.calledOnce).to.equal(true);
    expect(controller.getDevice.called).to.equal(false);
  });

  it("routes fleet commands before dynamic device routes", async () => {
    const controller = {
      listCommands: sinon.stub().callsFake((_req, res) => {
        res.json({ commands: [{ id: "audit:audit-1", action: "led_set_state" }] });
      }),
      getDevice: sinon.stub(),
    };
    const authMiddleware = { authenticate: (_req: any, _res: any, next: any) => next() };
    const loggerService = { warn: sinon.stub() };
    const router = createRouter(controller, authMiddleware, loggerService);
    const app = express();
    app.use("/connected-devices", router.router);

    const response = await request(app).get("/connected-devices/commands");

    expect(response.status).to.equal(200);
    expect(response.body.commands).to.deep.equal([
      { id: "audit:audit-1", action: "led_set_state" },
    ]);
    expect(controller.listCommands.calledOnce).to.equal(true);
    expect(controller.getDevice.called).to.equal(false);
  });

  it("routes revoked device forget requests to the delete handler", async () => {
    const controller = {
      deleteDevice: sinon.stub().callsFake((_req, res) => {
        res.status(204).send();
      }),
      getDevice: sinon.stub(),
    };
    const authMiddleware = { authenticate: (_req: any, _res: any, next: any) => next() };
    const loggerService = { warn: sinon.stub() };
    const router = createRouter(controller, authMiddleware, loggerService);
    const app = express();
    app.use("/connected-devices", router.router);

    const response = await request(app).delete("/connected-devices/device-1");

    expect(response.status).to.equal(204);
    expect(controller.deleteDevice.calledOnce).to.equal(true);
    expect(controller.getDevice.called).to.equal(false);
  });
});
