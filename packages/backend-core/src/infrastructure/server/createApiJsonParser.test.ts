import { expect } from "chai";
import express, { type Request } from "express";
import request from "supertest";
import { createApiJsonParser } from "./createApiJsonParser.js";

describe("API JSON webhook byte preservation", () => {
  function app(apiBasePath = "/custom/api") {
    const application = express();
    application.use(createApiJsonParser(apiBasePath));
    application.use((req: Request & { rawBody?: Buffer }, res) => res.json({
      rawBody: req.rawBody?.toString("utf8") ?? null,
      body: req.body,
    }));
    return application;
  }

  const rawBody = '{ "event" : "egress_ended", "label": "camera" }\n';
  for (const contentType of ["application/webhook+json", "application/json; charset=utf-8"]) {
    it(`preserves exact webhook bytes for ${contentType}`, async () => {
      const response = await request(app())
        .post("/custom/api/realtime-media/livekit/webhook?source=livekit")
        .set("Content-Type", contentType).send(rawBody).expect(200);
      expect(response.body.rawBody).to.equal(rawBody);
      expect(response.body.body).to.deep.equal(JSON.parse(rawBody));
    });
  }

  it("matches the router's case-insensitive and trailing-slash behavior", async () => {
    const response = await request(app())
      .post("/CUSTOM/API/realtime-media/livekit/webhook/")
      .set("Content-Type", "application/json").send(rawBody).expect(200);
    expect(response.body.rawBody).to.equal(rawBody);
  });

  it("does not duplicate raw bodies for unrelated JSON endpoints", async () => {
    const response = await request(app()).post("/custom/api/conversations")
      .set("Content-Type", "application/json").send(rawBody).expect(200);
    expect(response.body.rawBody).to.be.null;
    expect(response.body.body).to.deep.equal(JSON.parse(rawBody));
  });

  for (const apiBasePath of ["/custom/api/", "/custom/api///", "/", ""]) {
    it(`normalizes the configured webhook base path ${JSON.stringify(apiBasePath)}`, async () => {
      const base = apiBasePath.startsWith("/custom") ? "/custom/api" : "";
      const response = await request(app(apiBasePath))
        .post(`${base}/realtime-media/livekit/webhook`)
        .set("Content-Type", "application/json").send(rawBody).expect(200);
      expect(response.body.rawBody).to.equal(rawBody);
    });
  }
});
