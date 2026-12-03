import { expect } from "chai";
import express from "express";
import request from "supertest";
import sinon from "sinon";
import { createErrorHandler } from "../../../src/core/infrastructure/api/v1/middleware/errorMiddleware.js";
import { WinstonLoggerService } from "../../../src/core/infrastructure/services/logging/WinstonLoggerService.js";
import { createGaiaRateLimiter } from "../../../src/infrastructure/server/rateLimiting/createGaiaRateLimiter.js";

describe("HTTP parsing and client rate-limit boundaries", () => {
  it("preserves nested form values and repeated arrays while ignoring prototype keys", async () => {
    const app = express();
    app.use(express.urlencoded({ extended: true }));
    app.post("/", (req, res) => res.json(req.body));

    const response = await request(app)
      .post("/")
      .type("form")
      .send("task[name]=fixture&items[]=one&items[]=two&__proto__[polluted]=true");

    expect(response.status).to.equal(200);
    expect(response.body).to.deep.equal({ task: { name: "fixture" }, items: ["one", "two"] });
    expect(Object.prototype).not.to.have.property("polluted");
  });

  it("rejects excessive form parameters and malformed JSON without reaching the handler", async () => {
    const app = express();
    let handled = 0;
    app.use(express.json(), express.urlencoded({ extended: true, parameterLimit: 2 }));
    app.post("/", (_req, res) => {
      handled += 1;
      res.sendStatus(200);
    });
    const logger = sinon.createStubInstance(WinstonLoggerService);
    app.use(createErrorHandler(logger));

    const overflow = await request(app).post("/").type("form").send("a=1&b=2&c=3");
    const malformed = await request(app).post("/").type("json").send('{"incomplete":');

    expect(overflow.status).to.equal(413);
    expect(malformed.status).to.equal(400);
    expect(handled).to.equal(0);
    expect(logger.warn.callCount).to.equal(2);
    expect(logger.error.notCalled).to.equal(true);
    expect(JSON.stringify(malformed.body)).not.to.include("incomplete");
  });

  it("returns 413 for an oversized JSON body without logging or returning its contents", async () => {
    const app = express();
    const logger = sinon.createStubInstance(WinstonLoggerService);
    app.use(express.json({ limit: 16 }));
    app.post("/", (_req, res) => res.sendStatus(200));
    app.use(createErrorHandler(logger));

    const response = await request(app).post("/").send({ sensitive: "private fixture body" });

    expect(response.status).to.equal(413);
    expect(response.body).to.deep.equal({ error: "Request body is too large" });
    expect(logger.error.notCalled).to.equal(true);
    expect(logger.warn.firstCall.args.join(" ")).not.to.include("private fixture body");
  });

  it("groups IPv6 clients by subnet while keeping another subnet and IPv4 independent", async () => {
    const app = express();
    app.set("trust proxy", "loopback");
    app.use(createGaiaRateLimiter({
      namespace: "http-protocol-fixture",
      failurePolicy: "closed",
      windowMs: 60_000,
      limit: 2,
      ipv6Subnet: 56,
    }));
    app.get("/", (_req, res) => res.sendStatus(200));

    const first = await request(app).get("/").set("X-Forwarded-For", "2001:db8:1::1");
    const second = await request(app).get("/").set("X-Forwarded-For", "2001:db8:1::2");
    const limited = await request(app).get("/").set("X-Forwarded-For", "2001:db8:1::3");
    const separate = await request(app).get("/").set("X-Forwarded-For", "2001:db8:2::1");
    const ipv4 = await request(app).get("/").set("X-Forwarded-For", "192.0.2.1");

    expect([first.status, second.status, limited.status, separate.status, ipv4.status])
      .to.deep.equal([200, 200, 429, 200, 200]);
  });
});
