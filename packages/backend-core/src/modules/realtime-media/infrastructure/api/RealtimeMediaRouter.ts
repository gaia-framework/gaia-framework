import express from "express";
import { inject, injectable } from "inversify";
import { AuthMiddleware } from "../../../../core/infrastructure/api/v1/middleware/AuthMiddleware.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { RealtimeMediaTypes } from "../di/types.js";
import { RealtimeMediaController } from "./RealtimeMediaController.js";

@injectable()
export class RealtimeMediaRouter {
  readonly router = express.Router();

  constructor(
    @inject(RealtimeMediaTypes.Controller) controller: RealtimeMediaController,
    @inject(CoreTypes.AuthMiddleware) auth: AuthMiddleware,
  ) {
    this.router.post("/livekit/webhook", controller.webhook);
    this.router.use(auth.authenticate);
    this.router.get("/capabilities", controller.capabilities);
    this.router.post("/sessions", controller.createSession);
    this.router.get("/sessions", controller.listSessions);
    this.router.get("/sessions/:id", controller.getSession);
    this.router.post("/sessions/:id/stop", controller.stopSession);
    this.router.post("/sessions/:id/viewer-grants", controller.viewerGrant);
    this.router.post("/sessions/:id/recordings", controller.startRecording);
    this.router.get("/sessions/:id/recordings", controller.listRecordings);
    this.router.post("/sessions/:id/snapshots", controller.snapshot);
    this.router.post("/recordings/:id/stop", controller.stopRecording);
    this.router.get("/recordings/:id", controller.getRecording);
    this.router.post("/sessions/:id/analyses", controller.analyze);
    this.router.get("/sessions/:id/analyses", controller.listAnalyses);
    this.router.get("/analyses/:id", controller.getAnalysis);
  }
}
