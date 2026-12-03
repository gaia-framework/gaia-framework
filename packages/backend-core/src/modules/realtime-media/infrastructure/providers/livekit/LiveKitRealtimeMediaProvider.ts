import { randomUUID } from "node:crypto";
import { inject, injectable } from "inversify";
import {
  AccessToken,
  AzureBlobUpload,
  EncodedFileOutput,
  EncodedFileType,
  EncodingOptions,
  EgressStatus,
  IngressInput,
  ImageCodec,
  ImageFileSuffix,
  ImageOutput,
  LiveKitAPI,
  S3Upload,
  ServerError,
  WebhookConfig,
  WebhookReceiver,
} from "livekit-server-sdk";
import { ConfigService } from "@gaia-framework/config";
import type { LoggerService } from "../../../../../core/domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import type {
  RealtimeMediaCaptureFrameInput,
  RealtimeMediaDeleteSessionInput,
  RealtimeMediaProvider,
  RealtimeMediaProvisionedSession,
  RealtimeMediaProvisionSessionInput,
  RealtimeMediaReconcileSessionInput,
  RealtimeMediaStartRecordingInput,
  RealtimeMediaViewerGrant,
  RealtimeMediaViewerGrantInput,
} from "../../../application/ports/RealtimeMediaProvider.js";

@injectable()
export class LiveKitRealtimeMediaProvider implements RealtimeMediaProvider {
  private readonly api: LiveKitAPI;
  private readonly webhookReceiver: WebhookReceiver;
  private readonly apiKey: string;
  private readonly apiSecret: string;
  private readonly websocketUrl: string;

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
  ) {
    this.apiKey = config.getString("realtimeMedia.apiKey");
    this.apiSecret = config.getString("realtimeMedia.apiSecret");
    this.websocketUrl = config.getString("realtimeMedia.websocketUrl");
    this.api = new LiveKitAPI({
      host: config.getString("realtimeMedia.apiUrl"),
      apiKey: this.apiKey,
      secret: this.apiSecret,
      requestTimeout: config.getOptionalNumber("realtimeMedia.providerRequestTimeoutSeconds") ?? 5,
    });
    this.webhookReceiver = new WebhookReceiver(this.apiKey, this.apiSecret);
  }

  async readiness(): Promise<{ ready: boolean; reason?: string }> {
    try {
      await this.api.room.listRooms([]);
      return { ready: true };
    } catch {
      return { ready: false, reason: "provider_unavailable" };
    }
  }

  async provisionSession(input: RealtimeMediaProvisionSessionInput): Promise<RealtimeMediaProvisionedSession> {
    const roomId = `gaia_${randomUUID().replaceAll("-", "")}`;
    const publisherParticipantId = `publisher_${randomUUID().replaceAll("-", "")}`;
    await this.api.room.createRoom({
      name: roomId,
      emptyTimeout: 60,
      departureTimeout: 30,
      maxParticipants: Math.max(2, this.config.getOptionalNumber("realtimeMedia.maximumViewersPerSession") ?? 8) + 1,
      metadata: JSON.stringify({ sessionId: input.sessionId }),
    });
    try {
      const ingress = await this.api.ingress.createIngress(IngressInput.WHIP_INPUT, {
        name: `gaia-session-${input.sessionId}`,
        roomName: roomId,
        participantIdentity: publisherParticipantId,
        participantMetadata: JSON.stringify({ sessionId: input.sessionId, sourceId: input.sourceId }),
        enableTranscoding: false,
      });
      if (!ingress.ingressId || !ingress.url || !ingress.streamKey) {
        throw new Error("LiveKit returned incomplete WHIP settings");
      }
      return {
        roomId,
        ingressId: ingress.ingressId,
        publisherParticipantId,
        whipUrl: `${ingress.url.replace(/\/$/, "")}/${encodeURIComponent(ingress.streamKey)}`,
        whipToken: ingress.streamKey,
        grantExpiresAt: input.expiresAt,
      };
    } catch (error) {
      await this.api.room.deleteRoom(roomId).catch(() => undefined);
      this.logger.warn("Realtime media provider could not provision publisher ingress", { category: "provider_failure" });
      throw error;
    }
  }

  async deleteSession(input: RealtimeMediaDeleteSessionInput): Promise<void> {
    await this.api.room.deleteRoom(input.roomId).catch(() => undefined);
    await this.waitForIngressPublisherToStop(input.ingressId);
    await this.api.ingress.deleteIngress(input.ingressId).catch(() => undefined);
  }

  async createViewerGrant(input: RealtimeMediaViewerGrantInput): Promise<RealtimeMediaViewerGrant> {
    const expiresAt = new Date(Date.now() + input.ttlSeconds * 1_000);
    const token = new AccessToken(this.apiKey, this.apiSecret, {
      identity: `viewer_${randomUUID().replaceAll("-", "")}`,
      ttl: input.ttlSeconds,
      metadata: JSON.stringify({ sessionId: input.sessionId }),
    });
    token.addGrant({
      roomJoin: true,
      room: input.roomId,
      canPublish: false,
      canPublishData: false,
      canSubscribe: true,
      hidden: false,
      recorder: false,
      roomAdmin: false,
      roomCreate: false,
      roomList: false,
      roomRecord: false,
    });
    return { websocketUrl: this.websocketUrl, token: await token.toJwt(), expiresAt };
  }

  async startRecording(input: RealtimeMediaStartRecordingInput): Promise<{ egressId: string }> {
    const file = new EncodedFileOutput({
      fileType: EncodedFileType.MP4,
      filepath: input.objectKey,
      output: this.createUploadOutput(),
      disableManifest: true,
    });
    const encodingOptions = createRecordingEncodingOptions(input);
    const info = await this.api.egress.startParticipantEgress(
      input.roomId,
      input.participantId,
      { file },
      {
        webhooks: [this.createWebhookConfig()],
        ...(encodingOptions ? { encodingOptions } : {}),
      },
    );
    if (!info.egressId) throw new Error("LiveKit returned no egress ID");
    return { egressId: info.egressId };
  }

  async stopRecording(egressId: string): Promise<{ status: "stop_requested" | "not_found" | "complete" | "failed" | "aborted" | "limit_reached" }> {
    try {
      await this.api.egress.stopEgress(egressId);
      return { status: "stop_requested" };
    } catch (error) {
      if (error instanceof ServerError && error.status === 404) return { status: "not_found" };
      if (!(error instanceof ServerError) || error.status !== 412) throw error;
      const matching = (await this.api.egress.listEgress({ egressId })).find(info => info.egressId === egressId);
      if (!matching || !isTerminalLiveKitEgressStatus(matching.status)) throw error;
      const status = normalizeLiveKitEgressStatus(matching.status);
      if (!status || status === "other") throw error;
      return { status };
    }
  }

  async stopEgress(egressId: string): Promise<void> {
    try {
      await this.api.egress.stopEgress(egressId);
    } catch (error) {
      if (error instanceof ServerError && error.status === 404) return;
      if (!(error instanceof ServerError) || error.status !== 412) throw error;
    }
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const matching = (await this.api.egress.listEgress({ egressId }))
        .find(info => info.egressId === egressId);
      if (!matching || isTerminalLiveKitEgressStatus(matching.status)) return;
      await delay(250);
    }
    throw new Error("realtime_media_provider_stop_timeout");
  }

  async captureFrame(input: RealtimeMediaCaptureFrameInput): Promise<{ egressId: string; objectKey: string }> {
    const objectKey = createRealtimeFrameObjectKey(input.captureId);
    const prefix = objectKey.slice(0, -".jpeg".length);
    const frameDimensions = scaleFrameDimensions(input.sourceWidth, input.sourceHeight);
    const images = new ImageOutput({
      captureInterval: 1,
      ...frameDimensions,
      filenamePrefix: prefix,
      filenameSuffix: ImageFileSuffix.IMAGE_SUFFIX_NONE_OVERWRITE,
      imageCodec: ImageCodec.IC_JPEG,
      disableManifest: true,
      output: this.createUploadOutput(),
    });
    const encodingOptions = createFrameEncodingOptions(frameDimensions);
    const info = await this.api.egress.startParticipantEgress(
      input.roomId,
      input.participantId,
      { images },
      {
        webhooks: [this.createWebhookConfig()],
        ...(encodingOptions ? { encodingOptions } : {}),
      },
    );
    if (!info.egressId) throw new Error("LiveKit returned no frame-sampling egress ID");
    await this.waitForFrameEgressToBecomeActive(info.egressId);
    await this.wait(FRAME_EGRESS_DECODER_WARMUP_MS);
    await this.stopEgress(info.egressId);
    return { egressId: info.egressId, objectKey };
  }

  private async waitForFrameEgressToBecomeActive(egressId: string): Promise<void> {
    const deadline = Date.now() + FRAME_EGRESS_START_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const matching = (await this.api.egress.listEgress({ egressId }))
        .find(info => info.egressId === egressId);
      if (matching?.status === EgressStatus.EGRESS_ACTIVE) return;
      if (matching && matching.status !== EgressStatus.EGRESS_STARTING) {
        throw new Error("realtime_media_frame_egress_ended_before_active");
      }
      await this.wait(EGRESS_STATUS_POLL_INTERVAL_MS);
    }
    throw new Error("realtime_media_frame_egress_start_timeout");
  }

  private async wait(milliseconds: number): Promise<void> {
    await delay(milliseconds);
  }

  async reconcileSession(input: RealtimeMediaReconcileSessionInput): Promise<{ publisherConnected: boolean }> {
    try {
      const [participant, ingresses] = await Promise.all([
        this.api.room.getParticipant(input.roomId, input.participantId),
        this.api.ingress.listIngress({ ingressId: input.ingressId }),
      ]);
      return { publisherConnected: isLiveKitPublisherReady(participant, ingresses[0]) };
    } catch (error) {
      if (error instanceof ServerError && error.status === 404) {
        return { publisherConnected: false };
      }
      throw error;
    }
  }

  async verifyWebhook(rawBody: string, authorization?: string) {
    const event = await this.webhookReceiver.receive(rawBody, authorization);
    if (!event.id || !event.event) throw new Error("LiveKit webhook is missing identity");
    return {
      id: event.id,
      type: event.event,
      occurredAt: new Date(Number(event.createdAt ?? 0) * 1_000 || Date.now()),
      ingressId: event.ingressInfo?.ingressId || undefined,
      egressId: event.egressInfo?.egressId || undefined,
      roomId: event.room?.name || event.egressInfo?.roomName || undefined,
      participantId: event.participant?.identity || undefined,
      status: normalizeLiveKitEgressStatus(event.egressInfo?.status),
    };
  }

  private createUploadOutput(): EncodedFileOutput["output"] {
    const provider = this.config.getString("realtimeMedia.stagingProvider");
    if (provider === "azure") {
      return {
        case: "azure",
        value: new AzureBlobUpload({
          accountName: this.config.getString("realtimeMedia.staging.accountName"),
          accountKey: this.config.getString("realtimeMedia.staging.accountKey"),
          containerName: this.config.getString("realtimeMedia.staging.bucketOrContainer"),
        }),
      };
    }
    return {
      case: "s3",
      value: new S3Upload({
        accessKey: this.config.getString("realtimeMedia.staging.accessKey"),
        secret: this.config.getString("realtimeMedia.staging.secretKey"),
        bucket: this.config.getString("realtimeMedia.staging.bucketOrContainer"),
        region: this.config.getString("realtimeMedia.staging.region"),
        endpoint: this.config.getString("realtimeMedia.staging.endpoint"),
        forcePathStyle: this.config.getOptionalBoolean("realtimeMedia.staging.forcePathStyle") ?? false,
      }),
    };
  }

  private createWebhookConfig(): WebhookConfig {
    return new WebhookConfig({
      url: this.config.getString("realtimeMedia.webhookPublicUrl"),
      signingKey: this.apiKey,
    });
  }

  private async waitForIngressPublisherToStop(ingressId: string): Promise<void> {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      try {
        const ingress = (await this.api.ingress.listIngress({ ingressId }))[0];
        if (!ingress || isTerminalLiveKitIngressStatus(ingress.state?.status)) return;
      } catch (error) {
        if (error instanceof ServerError && error.status === 404) return;
        break;
      }
      await delay(100);
    }
  }
}

const LIVEKIT_INGRESS_PUBLISHING_STATUS = 2;

export function isTerminalLiveKitIngressStatus(status: number | undefined): boolean {
  return status === 0 || status === 3 || status === 4;
}

export function isLiveKitPublisherReady(
  participant: { tracks?: Array<{ muted?: boolean }> } | null | undefined,
  ingress: { state?: { status?: number } } | null | undefined,
): boolean {
  return ingress?.state?.status === LIVEKIT_INGRESS_PUBLISHING_STATUS
    && participant?.tracks?.some(track => track.muted !== true) === true;
}

export function normalizeLiveKitEgressStatus(status: number | undefined): "complete" | "failed" | "aborted" | "limit_reached" | "other" | undefined {
  if (status == null) return undefined;
  if (status === 3) return "complete";
  if (status === 4) return "failed";
  if (status === 5) return "aborted";
  if (status === 6) return "limit_reached";
  return "other";
}

export function isTerminalLiveKitEgressStatus(status: number): boolean {
  return status >= 3 && status <= 6;
}

export function createRealtimeFrameObjectKey(captureId: string): string {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(captureId)) throw new Error("realtime_media_capture_id_invalid");
  return `realtime/captures/${captureId}.jpeg`;
}

export function scaleFrameDimensions(
  sourceWidth: number | undefined,
  sourceHeight: number | undefined,
  maximumDimension = 1_024,
): { width: number; height: number } | Record<string, never> {
  if (
    sourceWidth === undefined
    || sourceHeight === undefined
    || !Number.isFinite(sourceWidth)
    || !Number.isFinite(sourceHeight)
    || sourceWidth <= 0
    || sourceHeight <= 0
  ) {
    return {};
  }
  const scale = Math.min(1, maximumDimension / Math.max(sourceWidth, sourceHeight));
  return {
    width: Math.max(2, Math.floor((sourceWidth * scale) / 2) * 2),
    height: Math.max(2, Math.floor((sourceHeight * scale) / 2) * 2),
  };
}

function createFrameEncodingOptions(dimensions: ReturnType<typeof scaleFrameDimensions>): EncodingOptions | undefined {
  const { width, height } = dimensions;
  return typeof width === "number" && typeof height === "number"
    ? new EncodingOptions({ width, height })
    : undefined;
}

export function createRecordingEncodingOptions(input: Pick<RealtimeMediaStartRecordingInput,
  "sourceWidth" | "sourceHeight" | "framesPerSecond" | "bitrateBps"
>): EncodingOptions | undefined {
  const { sourceWidth, sourceHeight, framesPerSecond, bitrateBps } = input;
  if (
    typeof sourceWidth !== "number" || !Number.isInteger(sourceWidth)
    || typeof sourceHeight !== "number" || !Number.isInteger(sourceHeight)
    || typeof framesPerSecond !== "number" || !Number.isInteger(framesPerSecond)
    || typeof bitrateBps !== "number" || !Number.isInteger(bitrateBps)
    || sourceWidth <= 0 || sourceHeight <= 0
    || framesPerSecond < 1 || framesPerSecond > 60
    || bitrateBps < 64_000
  ) {
    return undefined;
  }
  return new EncodingOptions({
    width: sourceWidth,
    height: sourceHeight,
    framerate: framesPerSecond,
    videoBitrate: Math.round(bitrateBps / 1_000),
    keyFrameInterval: 1,
  });
}

const EGRESS_STATUS_POLL_INTERVAL_MS = 250;
const FRAME_EGRESS_START_TIMEOUT_MS = 10_000;
const FRAME_EGRESS_DECODER_WARMUP_MS = 3_000;

function delay(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}
