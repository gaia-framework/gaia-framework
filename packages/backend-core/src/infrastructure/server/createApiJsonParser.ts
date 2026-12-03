import { trimTrailingSlashes } from "../../shared/utils/trimSlashes.js";
import express, { type Request, type RequestHandler } from "express";

export function createApiJsonParser(apiBasePath: string): RequestHandler {
  const livekitWebhookPath = `${trimTrailingSlashes(apiBasePath)}/realtime-media/livekit/webhook`.toLowerCase();
  return express.json({
    limit: "25mb",
    type: ["application/json", "application/*+json"],
    verify: (request, _response, body) => {
      const req = request as Request & { rawBody?: Buffer };
      const path = req.path.toLowerCase().replace(/\/$/, "");
      const isLivekitWebhook = req.method === "POST" && path === livekitWebhookPath;
      if (isLivekitWebhook || req.headers["content-type"]?.toLowerCase().startsWith("application/webhook+json")) {
        req.rawBody = Buffer.from(body);
      }
    },
  });
}
