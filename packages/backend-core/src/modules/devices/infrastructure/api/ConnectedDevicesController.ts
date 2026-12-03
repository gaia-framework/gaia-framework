import { inject, injectable } from "inversify";
import { Request, Response } from "express";
import {
  UpdateDeviceSchema,
  ListAuditQuerySchema,
  ListEventsQuerySchema,
  ListCommandsQuerySchema,
  ListDeviceCommandsQuerySchema,
  ListEventRulesQuerySchema,
  ListEnrollmentsQuerySchema,
  CreateEnrollmentSchema,
  RedeemEnrollmentSchema,
  RotateCredentialSchema,
  ActivateMqttCredentialSchema,
  CreateEventRuleSchema,
  UpdateEventRuleSchema,
  EmbeddedSessionSchema,
  EmbeddedCheckInSchema,
} from './requests/ConnectedDeviceRequestSchemas.js';
import { ConnectedDeviceAppService } from "../../application/services/ConnectedDeviceAppService.js";
import { DeviceTypes } from "../di/types.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { LocalAgentToolService } from "../../../../core/infrastructure/ai/tools/implementations/localagent/LocalAgentToolService.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import { SharedTypes } from "../../../../shared/di/types.js";
import { ConnectedDeviceRuntimeCatalogService } from "../../../../shared/application/services/devices/ConnectedDeviceRuntimeCatalogService.js";
import { ConfigService } from "@gaia-framework/config";
import { ConnectedDeviceEvent, ConnectedDeviceEventWatcher } from "../../domain/entities/ConnectedDevice.js";

@injectable()
export class ConnectedDevicesController {
  constructor(
    @inject(DeviceTypes.ConnectedDeviceAppService) private readonly appService: ConnectedDeviceAppService,
    @inject(CoreTypes.LocalAgentToolService) private readonly localAgentToolService: LocalAgentToolService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(SharedTypes.ConnectedDeviceRuntimeCatalogService)
    private readonly deviceRuntimeCatalogService: ConnectedDeviceRuntimeCatalogService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) {}

  async listDevices(req: Request, res: Response) {
    const userId = this.requireUserId(req, res);
    if (!userId) return;

    res.json({ devices: (await this.appService.listDevices(userId)).map(device => this.toPublicDevice(device)) });
  }

  async createEnrollment(req: Request, res: Response) {
    const userId = this.requireUserId(req, res);
    if (!userId) return;

    const parsed = CreateEnrollmentSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    try {
      const result = await this.appService.createEnrollment(userId, parsed.data);
      res.status(201).json({
        enrollment: this.toPublicEnrollment(result.enrollment),
        userCode: result.userCode,
      });
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  async listEnrollments(req: Request, res: Response) {
    const userId = this.requireUserId(req, res);
    if (!userId) return;

    const parsed = ListEnrollmentsQuerySchema.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    try {
      res.json({
        enrollments: (await this.appService.listEnrollments(userId, parsed.data)).map(enrollment => this.toPublicEnrollment(enrollment)),
      });
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  async revokeEnrollment(req: Request, res: Response) {
    const userId = this.requireUserId(req, res);
    if (!userId) return;

    try {
      res.json({ enrollment: this.toPublicEnrollment(await this.appService.revokeEnrollment(userId, String(req.params.enrollmentId ?? ""))) });
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  async listDeviceRuntimes(req: Request, res: Response) {
    const userId = this.requireUserId(req, res);
    if (!userId) return;

    const mqttProvider = this.safeMqttProvider();
    res.json({
      runtimes: this.deviceRuntimeCatalogService.listRuntimes().map(runtime => ({
        ...runtime,
        ...(runtime.supportedTransports?.includes("mqtt") ? { mqttProvider } : {}),
      })),
    });
  }

  async listEventRules(req: Request, res: Response) {
    const userId = this.requireUserId(req, res);
    if (!userId) return;

    const parsed = ListEventRulesQuerySchema.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    try {
      res.json({ rules: (await this.appService.listEventRules(userId, parsed.data)).map(rule => this.toPublicEventRule(rule)) });
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  async createEventRule(req: Request, res: Response) {
    const userId = this.requireUserId(req, res);
    if (!userId) return;

    const parsed = CreateEventRuleSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    try {
      res.status(201).json({ rule: this.toPublicEventRule(await this.appService.createEventRule(userId, parsed.data as any)) });
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  async updateEventRule(req: Request, res: Response) {
    const userId = this.requireUserId(req, res);
    if (!userId) return;

    const parsed = UpdateEventRuleSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    try {
      res.json({ rule: this.toPublicEventRule(await this.appService.updateEventRule(userId, String(req.params.ruleId ?? ""), parsed.data as any)) });
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  async deleteEventRule(req: Request, res: Response) {
    const userId = this.requireUserId(req, res);
    if (!userId) return;

    try {
      await this.appService.deleteEventRule(userId, String(req.params.ruleId ?? ""));
      res.status(204).send();
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  async redeemEnrollment(req: Request, res: Response) {
    const parsed = RedeemEnrollmentSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    try {
      const result = await this.appService.redeemEnrollment(parsed.data);
      res.status(201).json({
        device: this.toPublicDevice(result.device),
        credential: {
          id: result.credential.id,
          deviceId: result.credential.deviceId,
          method: result.credential.method,
          keyPrefix: result.credential.keyPrefix,
          scopes: result.credential.scopes,
          expiresAt: result.credential.expiresAt,
          createdAt: result.credential.createdAt,
        },
        deviceId: result.device.id,
        keyPrefix: result.credential.keyPrefix,
        deviceKey: result.deviceKey,
        mqtt: this.toPublicMqttCredential(result.mqtt),
      });
    } catch (error: unknown) {
      if (error instanceof AppError && error.statusCode === 404) {
        res.status(404).json({
          error: "Invalid or expired connected device enrollment code",
          code: "connected_device_enrollment_invalid",
          status: 404,
        });
        return;
      }

      this.sendError(res, error);
    }
  }

  async rotateDeviceCredentialWithDeviceKey(req: Request, res: Response) {
    const deviceKey = this.getDeviceKeyToken(req);
    if (!deviceKey) {
      res.status(401).json({ error: "Connected device credential is required", code: "connected_device_credential_required", status: 401 });
      return;
    }

    const parsed = RotateCredentialSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Credential rotation request is invalid", code: "connected_device_credential_rotation_invalid", status: 400 });
      return;
    }
    try {
      const result = await this.appService.rotateDeviceCredentialWithDeviceKey(deviceKey, parsed.data.mqttCertificateProof);
      res.status(201).json(this.toCredentialRotationResponse(result));
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  async activateMqttCredential(req: Request, res: Response) {
    const deviceKey = this.getDeviceKeyToken(req);
    if (!deviceKey) {
      res.status(401).json({ error: "Connected device credential is required", code: "connected_device_credential_required", status: 401 });
      return;
    }
    const parsed = ActivateMqttCredentialSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "MQTT credential activation request is invalid", code: "mqtt_credential_activation_invalid", status: 400 });
      return;
    }
    try {
      await this.appService.activateMqttCredential(deviceKey, parsed.data.sessionId);
      res.status(204).send();
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  async uploadDeviceMedia(req: Request, res: Response) {
    const deviceKey = this.getDeviceKeyToken(req);
    if (!deviceKey) {
      res.status(401).json({ error: "Connected device credential is required", code: "connected_device_credential_required", status: 401 });
      return;
    }

    const file = req.file;
    if (!file) {
      res.status(400).json({ error: "Image file is required", code: "connected_device_media_file_required", status: 400 });
      return;
    }

    try {
      const result = await this.appService.uploadDeviceMediaWithDeviceKey(deviceKey, {
        buffer: file.buffer,
        mimeType: file.mimetype,
        fileSize: file.size,
        source: this.optionalBodyString(req.body?.source, 80),
        eventType: this.optionalBodyString(req.body?.eventType, 160),
        reason: this.optionalBodyString(req.body?.reason, 200),
        metadata: this.parseMetadata(req.body?.metadata),
      });
      res.status(201).json({
        mediaId: result.mediaId,
        media: result.media,
        mimeType: result.mimeType,
        fileSize: result.fileSize,
      });
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  async createEmbeddedSession(req: Request, res: Response) {
    const deviceKey = this.getDeviceKeyToken(req);
    if (!deviceKey) {
      res.status(401).json({ error: "Connected device credential is required", code: "connected_device_credential_required", status: 401 });
      return;
    }

    const parsed = EmbeddedSessionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    try {
      res.status(201).json(await this.appService.createEmbeddedDeviceSessionWithDeviceKey(deviceKey, parsed.data as any));
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  async checkInEmbeddedDevice(req: Request, res: Response) {
    const deviceKey = this.getDeviceKeyToken(req);
    if (!deviceKey) {
      res.status(401).json({ error: "Connected device credential is required", code: "connected_device_credential_required", status: 401 });
      return;
    }

    const parsed = EmbeddedCheckInSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    try {
      res.json(await this.appService.checkInEmbeddedDeviceWithDeviceKey(deviceKey, parsed.data));
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  async getDevice(req: Request, res: Response) {
    const userId = this.requireUserId(req, res);
    if (!userId) return;

    try {
      res.json(this.toPublicDevice(await this.appService.getDevice(userId, this.getDeviceId(req))));
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  async updateDevice(req: Request, res: Response) {
    const userId = this.requireUserId(req, res);
    if (!userId) return;

    const parsed = UpdateDeviceSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    try {
      res.json(this.toPublicDevice(await this.appService.updateDevice(userId, this.getDeviceId(req), parsed.data)));
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  async deleteDevice(req: Request, res: Response) {
    const userId = this.requireUserId(req, res);
    if (!userId) return;

    try {
      await this.appService.deleteDevice(userId, this.getDeviceId(req));
      res.status(204).send();
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  async disconnectDevice(req: Request, res: Response) {
    const userId = this.requireUserId(req, res);
    if (!userId) return;

    try {
      const result = await this.appService.disconnectDevice(userId, this.getDeviceId(req));
      for (const sessionId of result.activeSessionIds) {
        await this.localAgentToolService.disconnectSession(userId, sessionId).catch(error => {
          this.loggerService.warn(`Unable to disconnect local-agent session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`);
        });
      }
      res.json(this.toPublicDevice(result.device));
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  async revokeDevice(req: Request, res: Response) {
    const userId = this.requireUserId(req, res);
    if (!userId) return;

    try {
      const result = await this.appService.revokeDevice(userId, this.getDeviceId(req));
      for (const sessionId of result.activeSessionIds) {
        await this.localAgentToolService.deleteSession(userId, sessionId).catch(error => {
          this.loggerService.warn(`Unable to delete local-agent session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`);
        });
      }
      res.json(this.toPublicDevice(result.device));
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  async rotateDeviceCredential(req: Request, res: Response) {
    const userId = this.requireUserId(req, res);
    if (!userId) return;

    try {
      const result = await this.appService.rotateDeviceCredential(userId, this.getDeviceId(req));
      res.status(201).json(this.toCredentialRotationResponse(result));
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  async listConnections(req: Request, res: Response) {
    const userId = this.requireUserId(req, res);
    if (!userId) return;

    try {
      res.json({ connections: (await this.appService.listConnections(userId, this.getDeviceId(req))).map(connection => this.omitUserId(connection)) });
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  async listAudit(req: Request, res: Response) {
    const userId = this.requireUserId(req, res);
    if (!userId) return;

    const parsed = ListAuditQuerySchema.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    try {
      res.json({ audit: (await this.appService.listAudit(userId, this.getDeviceId(req), parsed.data)).map(audit => this.omitUserId(audit)) });
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  async listCommands(req: Request, res: Response) {
    const userId = this.requireUserId(req, res);
    if (!userId) return;

    const parsed = ListCommandsQuerySchema.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    try {
      res.json({ commands: await this.appService.listCommandHistory(userId, parsed.data) });
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  async listDeviceCommands(req: Request, res: Response) {
    const userId = this.requireUserId(req, res);
    if (!userId) return;

    const parsed = ListDeviceCommandsQuerySchema.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    try {
      res.json({ commands: await this.appService.listCommandHistory(userId, { ...parsed.data, deviceId: this.getDeviceId(req) }) });
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  private requireUserId(req: Request, res: Response): string | undefined {
    const userId = (req as any).userId as string | undefined;
    if (!userId) {
      res.status(401).json({ error: "Unauthorized: Missing userId" });
      return undefined;
    }
    return userId;
  }

  private getDeviceId(req: Request): string {
    return String(req.params.deviceId ?? "");
  }

  private getBearerToken(req: Request): string | undefined {
    const header = req.header("authorization") ?? req.header("Authorization");
    if (!header?.startsWith("Bearer ")) {
      return undefined;
    }
    return header.slice("Bearer ".length).trim() || undefined;
  }

  private getDeviceKeyToken(req: Request): string | undefined {
    const header = req.header("authorization") ?? req.header("Authorization");
    if (!header) {
      return undefined;
    }
    if (header.startsWith("Device ")) {
      return header.slice("Device ".length).trim() || undefined;
    }
    if (header.startsWith("Bearer ")) {
      return header.slice("Bearer ".length).trim() || undefined;
    }
    return undefined;
  }

  private toPublicDevice<T extends { userId?: string; transport?: string; latestConnection?: { userId?: string } }>(device: T): Omit<T, "userId"> {
    const { userId: _userId, latestConnection, ...view } = device;
    return {
      ...view,
      ...(device.transport === "mqtt" ? { mqttProvider: this.safeMqttProvider() } : {}),
      ...(latestConnection ? { latestConnection: this.omitUserId(latestConnection) } : {}),
    } as Omit<T, "userId">;
  }

  private safeMqttProvider(): "generic" | "azure_event_grid" {
    return this.configService.getString("connectedDevices.mqtt.provider") === "azure_event_grid"
      ? "azure_event_grid"
      : "generic";
  }

  private omitUserId<T extends { userId?: string }>(value: T): Omit<T, "userId"> {
    const { userId: _userId, ...view } = value;
    return view;
  }

  private toPublicEvent(event: ConnectedDeviceEvent): Omit<ConnectedDeviceEvent, "userId" | "sourceEventHash"> {
    const { userId: _userId, sourceEventHash: _sourceEventHash, ...view } = event;
    return view;
  }

  private toPublicEventRule(watcher: ConnectedDeviceEventWatcher) {
    return {
      id: watcher.id,
      name: watcher.name,
      enabled: watcher.enabled,
      deviceId: watcher.rule.deviceId,
      eventType: watcher.rule.eventType,
      condition: watcher.rule.condition,
      cooldownSeconds: watcher.rule.cooldownSeconds,
      failureBackoffSeconds: watcher.rule.failureBackoffSeconds,
      hourlyAttemptLimit: watcher.rule.hourlyAttemptLimit,
      effects: watcher.rule.effects,
      originConversationId: watcher.rule.originConversationId,
      targetConversationId: watcher.targetConversationId,
      lastAttemptedAt: watcher.lastAttemptedAt,
      lastTriggeredAt: watcher.lastTriggeredAt,
      lastErrorAt: watcher.lastErrorAt,
      lastMatchedEventId: watcher.lastMatchedEventId,
      attemptCount: watcher.attemptCount,
      triggerCount: watcher.triggerCount,
      lastError: watcher.lastError,
      createdAt: watcher.createdAt,
      updatedAt: watcher.updatedAt,
    };
  }

  async listEvents(req: Request, res: Response) {
    const userId = this.requireUserId(req, res);
    if (!userId) return;

    const parsed = ListEventsQuerySchema.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    try {
      res.json({ events: (await this.appService.listEvents(userId, this.getDeviceId(req), parsed.data)).map(event => this.toPublicEvent(event)) });
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  private toCredentialRotationResponse(result: Awaited<ReturnType<ConnectedDeviceAppService["rotateDeviceCredential"]>>) {
    return {
      credential: {
        id: result.credential.id,
        deviceId: result.credential.deviceId,
        method: result.credential.method,
        keyPrefix: result.credential.keyPrefix,
        scopes: result.credential.scopes,
        expiresAt: result.credential.expiresAt,
        rotatedAt: result.credential.rotatedAt,
        createdAt: result.credential.createdAt,
      },
      deviceId: result.credential.deviceId,
      keyPrefix: result.credential.keyPrefix,
      deviceKey: result.deviceKey,
      mqtt: this.toPublicMqttCredential(result.mqtt),
    };
  }

  private toPublicMqttCredential(credential: Awaited<ReturnType<ConnectedDeviceAppService["rotateDeviceCredential"]>>["mqtt"]) {
    if (!credential) return undefined;
    const { brokerCredentialId: _brokerCredentialId, brokerResourceId: _brokerResourceId, ...safe } = credential;
    return safe;
  }

  private toPublicEnrollment(enrollment: any) {
    const {
      userId: _userId,
      userCodeHash: _userCodeHash,
      userCodeLookupHash: _userCodeLookupHash,
      redeemAttemptCount: _redeemAttemptCount,
      lastRedeemAttemptAt: _lastRedeemAttemptAt,
      lockedAt: _lockedAt,
      ...view
    } = enrollment;
    return view;
  }

  private optionalBodyString(value: unknown, maxLength: number): string | undefined {
    return typeof value === "string" && value.trim() ? value.trim().slice(0, maxLength) : undefined;
  }

  private parseMetadata(value: unknown): Record<string, unknown> | undefined {
    if (!value) return undefined;
    if (typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
    if (typeof value !== "string") return undefined;
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
    } catch {
      return undefined;
    }
  }

  async listFleetEvents(req: Request, res: Response) {
    const userId = this.requireUserId(req, res);
    if (!userId) return;

    const parsed = ListEventsQuerySchema.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    try {
      if (parsed.data.deviceId) {
        const { deviceId, ...options } = parsed.data;
        const events = await this.appService.listEvents(userId, deviceId, options);
        res.json({ events: events.map(event => this.toPublicEvent(event)) });
        return;
      }
      const events = await this.appService.listUserEvents(userId, parsed.data);
      res.json({ events: events.map(event => this.toPublicEvent(event)) });
    } catch (error: unknown) {
      this.sendError(res, error);
    }
  }

  private sendError(res: Response, error: unknown): void {
    if (error instanceof AppError) {
      res.status(error.statusCode).json(error.toJSON());
      return;
    }

    this.loggerService.error(`Connected devices controller error: ${error instanceof Error ? error.message : String(error)}`);
    res.status(500).json({ error: "Internal server error" });
  }
}
