import express from "express";
import { inject, injectable, optional } from "inversify";
import multer from "multer";
import { ConfigService } from "@gaia-framework/config";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { AuthMiddleware } from "../../../../core/infrastructure/api/v1/middleware/AuthMiddleware.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { DeviceTypes } from "../di/types.js";
import { ConnectedDevicesController } from "./ConnectedDevicesController.js";
import { createGaiaRateLimiter } from "../../../../infrastructure/server/rateLimiting/createGaiaRateLimiter.js";
import { SharedTypes } from "../../../../shared/di/types.js";
import type { RateLimitStoreFactory } from "../../../../shared/http/RateLimitStoreFactory.js";

@injectable()
export class ConnectedDevicesRouter {
  public router = express.Router();

  constructor(
    @inject(DeviceTypes.ConnectedDevicesController) private readonly controller: ConnectedDevicesController,
    @inject(CoreTypes.AuthMiddleware) private readonly authMiddleware: AuthMiddleware,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(SharedTypes.RateLimitStoreFactory) @optional()
    private readonly rateLimitStoreFactory?: RateLimitStoreFactory,
  ) {
    this.router.post("/enrollments/redeem", this.createRedeemRateLimiter(), (req, res) => this.controller.redeemEnrollment(req, res));
    this.router.post("/credentials/rotate", (req, res) => this.controller.rotateDeviceCredentialWithDeviceKey(req, res));
    this.router.post("/credentials/activate-mqtt", (req, res) => this.controller.activateMqttCredential(req, res));
    this.router.post("/media", this.createMediaUploadRateLimiter(), (req, res) => this.handleMediaUpload(req, res));
    this.router.post("/embedded/sessions", this.createEmbeddedRateLimiter(), (req, res) => this.controller.createEmbeddedSession(req, res));
    this.router.post("/embedded/check-ins", this.createEmbeddedRateLimiter(), (req, res) => this.controller.checkInEmbeddedDevice(req, res));
    this.router.use(this.authMiddleware.authenticate);
    this.router.get("/", (req, res) => this.controller.listDevices(req, res));
    this.router.post("/enrollments", (req, res) => this.controller.createEnrollment(req, res));
    this.router.get("/enrollments", (req, res) => this.controller.listEnrollments(req, res));
    this.router.post("/enrollments/:enrollmentId/revoke", (req, res) => this.controller.revokeEnrollment(req, res));
    this.router.get("/device-runtimes", (req, res) => this.controller.listDeviceRuntimes(req, res));
    this.router.get("/event-rules", (req, res) => this.controller.listEventRules(req, res));
    this.router.post("/event-rules", (req, res) => this.controller.createEventRule(req, res));
    this.router.patch("/event-rules/:ruleId", (req, res) => this.controller.updateEventRule(req, res));
    this.router.delete("/event-rules/:ruleId", (req, res) => this.controller.deleteEventRule(req, res));
    this.router.get("/events", (req, res) => this.controller.listFleetEvents(req, res));
    this.router.get("/commands", (req, res) => this.controller.listCommands(req, res));
    this.router.get("/:deviceId", (req, res) => this.controller.getDevice(req, res));
    this.router.patch("/:deviceId", (req, res) => this.controller.updateDevice(req, res));
    this.router.delete("/:deviceId", (req, res) => this.controller.deleteDevice(req, res));
    this.router.post("/:deviceId/disconnect", (req, res) => this.controller.disconnectDevice(req, res));
    this.router.post("/:deviceId/revoke", (req, res) => this.controller.revokeDevice(req, res));
    this.router.post("/:deviceId/credentials/rotate", (req, res) => this.controller.rotateDeviceCredential(req, res));
    this.router.get("/:deviceId/connections", (req, res) => this.controller.listConnections(req, res));
    this.router.get("/:deviceId/audit", (req, res) => this.controller.listAudit(req, res));
    this.router.get("/:deviceId/events", (req, res) => this.controller.listEvents(req, res));
    this.router.get("/:deviceId/commands", (req, res) => this.controller.listDeviceCommands(req, res));
  }

  private createRedeemRateLimiter() {
    return createGaiaRateLimiter({
      namespace: "connected-device-enrollment-redeem",
      failurePolicy: "closed",
      windowMs: 5 * 60 * 1000,
      limit: Math.max(1, Math.min(
        this.configService.getOptionalNumber("connectedDevices.enrollment.redeemRateLimit") ?? 20,
        1_000,
      )),
      standardHeaders: true,
      legacyHeaders: false,
      handler: (req, res) => {
        this.loggerService.warn("Connected device enrollment redeem rate limit hit", {
          ip: req.ip,
          path: req.path,
        });
        res.status(429).json({
          error: "Too many connected device enrollment attempts. Please wait before trying again.",
          code: "connected_device_enrollment_rate_limited",
          status: 429,
        });
      },
    }, this.rateLimitStoreFactory);
  }

  private createMediaUploadRateLimiter() {
    return createGaiaRateLimiter({
      namespace: "connected-device-media-upload",
      failurePolicy: "closed",
      windowMs: 60 * 1000,
      limit: Math.max(1, this.configService.getOptionalNumber("connectedDevices.media.maxUploadsPerMinute") ?? 10),
      standardHeaders: true,
      legacyHeaders: false,
      handler: (req, res) => {
        this.loggerService.warn("Connected device media upload rate limit hit", {
          ip: req.ip,
          path: req.path,
        });
        res.status(429).json({
          error: "Too many connected device media uploads. Please wait before trying again.",
          code: "connected_device_media_rate_limited",
          status: 429,
        });
      },
    }, this.rateLimitStoreFactory);
  }

  private createEmbeddedRateLimiter() {
    return createGaiaRateLimiter({
      namespace: "connected-device-embedded",
      failurePolicy: "closed",
      windowMs: 60 * 1000,
      limit: Math.max(1, this.configService.getOptionalNumber("connectedDevices.embedded.maxCheckInsPerMinute") ?? 120),
      standardHeaders: true,
      legacyHeaders: false,
      handler: (req, res) => {
        this.loggerService.warn("Connected device embedded HTTP rate limit hit", {
          ip: req.ip,
          path: req.path,
        });
        res.status(429).json({
          error: "Too many connected device embedded HTTP requests. Please wait before trying again.",
          code: "connected_device_embedded_rate_limited",
          status: 429,
        });
      },
    }, this.rateLimitStoreFactory);
  }

  private handleMediaUpload(req: express.Request, res: express.Response): void {
    const upload = multer({
      storage: multer.memoryStorage(),
      limits: {
        files: 1,
        fileSize: Math.max(1, this.configService.getOptionalNumber("connectedDevices.media.maxImageBytes") ?? 5 * 1024 * 1024),
      },
    }).single("file");

    upload(req, res, error => {
      if (error) {
        const status = error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
        res.status(status).json({
          error: status === 413 ? "Connected device media upload is too large" : "Invalid connected device media upload",
          code: status === 413 ? "connected_device_media_too_large" : "connected_device_media_invalid",
          status,
        });
        return;
      }
      void this.controller.uploadDeviceMedia(req, res);
    });
  }
}
