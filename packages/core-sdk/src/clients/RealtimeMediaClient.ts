import { createApiClientError } from "./AuthClient.js";
import type { RequestOptions } from "../types/index.js";
import type { Transport } from "../transport/index.js";

export type RealtimeMediaSessionState = "requested" | "provisioning" | "starting" | "live" | "reconnecting" | "stopping" | "stopped" | "failed" | "expired";
export type RealtimeMediaRecordingState = "requested" | "starting" | "recording" | "finalizing" | "ready" | "failed" | "canceled" | "expired";

export interface RealtimeMediaProfile { id: string; kind: "video" | "audio"; codec: "h264" | "opus"; width?: number; height?: number; framesPerSecond?: number; bitrateBps?: number; sampleRate?: number; channels?: number }
export interface RealtimeMediaSourceDescriptor { sourceId: string; label?: string; kinds: Array<"video" | "audio">; profiles: RealtimeMediaProfile[]; publisherModes: Array<"whip">; interactive?: boolean }
export interface RealtimeMediaSession { id: string; userId: string; deviceId: string; sourceId: string; profileId: string; transport: "local_agent_websocket" | "mqtt"; state: RealtimeMediaSessionState; revision: number; provider: "livekit"; leaseExpiresAt: string; maximumEndsAt: string; failureCode?: string | null; createdAt: string; updatedAt: string }
export interface RealtimeMediaRecording { id: string; userId: string; sessionId: string; state: RealtimeMediaRecordingState; revision: number; mediaId?: string | null; interrupted: boolean; expiresAt: string; failureCode?: string | null; createdAt: string; updatedAt: string }
export interface RealtimeMediaAnalysis { id: string; userId: string; sessionId: string; state: "queued" | "sampling" | "running" | "completed" | "failed" | "canceled"; prompt: string; frameCount: number; retainEvidence: boolean; conversationId?: string | null; runId?: string | null; failureCode?: string | null; createdAt: string; updatedAt: string }
export interface RealtimeMediaViewerGrant { websocketUrl: string; token: string; expiresAt: string }
export interface RealtimeMediaCapabilities { enabled: boolean; ready: boolean; provider: "livekit"; visionEnabled: boolean; reason?: string }

export class RealtimeMediaClient {
  constructor(private readonly transport: Transport) {}

  capabilities(options?: RequestOptions) { return this.request<RealtimeMediaCapabilities>("/realtime-media/capabilities", { method: "GET" }, options); }
  createSession(input: { deviceId: string; sourceId: string; profileId: string; idempotencyKey: string; maximumSeconds?: number }, options?: RequestOptions) { return this.request<RealtimeMediaSession>("/realtime-media/sessions", json("POST", input), options); }
  listSessions(limit = 50, options?: RequestOptions) { return this.request<{ sessions: RealtimeMediaSession[] }>(`/realtime-media/sessions?limit=${Math.max(1, Math.min(limit, 100))}`, { method: "GET" }, options).then(result => result.sessions); }
  getSession(id: string, options?: RequestOptions) { return this.request<RealtimeMediaSession>(`/realtime-media/sessions/${encodeURIComponent(id)}`, { method: "GET" }, options); }
  stopSession(id: string, options?: RequestOptions) { return this.request<RealtimeMediaSession>(`/realtime-media/sessions/${encodeURIComponent(id)}/stop`, { method: "POST" }, options); }
  createViewerGrant(id: string, options?: RequestOptions) { return this.request<RealtimeMediaViewerGrant>(`/realtime-media/sessions/${encodeURIComponent(id)}/viewer-grants`, { method: "POST" }, options); }
  startRecording(id: string, inputOrOptions?: { durationSeconds?: number } | RequestOptions, options?: RequestOptions) {
    const hasDuration = inputOrOptions != null && Object.hasOwn(inputOrOptions, "durationSeconds");
    const input = hasDuration ? inputOrOptions as { durationSeconds?: number } : undefined;
    const requestOptions = hasDuration ? options : inputOrOptions as RequestOptions | undefined;
    return this.request<RealtimeMediaRecording>(
      `/realtime-media/sessions/${encodeURIComponent(id)}/recordings`,
      input ? json("POST", input) : { method: "POST" },
      requestOptions,
    );
  }
  listRecordings(id: string, limit = 50, options?: RequestOptions) { return this.request<{ recordings: RealtimeMediaRecording[] }>(`/realtime-media/sessions/${encodeURIComponent(id)}/recordings?limit=${Math.max(1, Math.min(limit, 100))}`, { method: "GET" }, options).then(result => result.recordings); }
  getRecording(id: string, options?: RequestOptions) { return this.request<RealtimeMediaRecording>(`/realtime-media/recordings/${encodeURIComponent(id)}`, { method: "GET" }, options); }
  stopRecording(id: string, options?: RequestOptions) { return this.request<RealtimeMediaRecording>(`/realtime-media/recordings/${encodeURIComponent(id)}/stop`, { method: "POST" }, options); }
  captureSnapshot(id: string, options?: RequestOptions) { return this.request<{ mediaId: string; mimeType: string; fileSize: number; width: number; height: number }>(`/realtime-media/sessions/${encodeURIComponent(id)}/snapshots`, { method: "POST" }, options); }
  analyze(id: string, input: { prompt: string; frameCount?: number; retainEvidence?: boolean }, options?: RequestOptions) { return this.request<RealtimeMediaAnalysis>(`/realtime-media/sessions/${encodeURIComponent(id)}/analyses`, json("POST", input), options); }
  listAnalyses(id: string, limit = 50, options?: RequestOptions) { return this.request<{ analyses: RealtimeMediaAnalysis[] }>(`/realtime-media/sessions/${encodeURIComponent(id)}/analyses?limit=${Math.max(1, Math.min(limit, 100))}`, { method: "GET" }, options).then(result => result.analyses); }
  getAnalysis(id: string, options?: RequestOptions) { return this.request<RealtimeMediaAnalysis>(`/realtime-media/analyses/${encodeURIComponent(id)}`, { method: "GET" }, options); }

  private async request<T>(path: string, init: RequestInit, options?: RequestOptions): Promise<T> {
    const response = await this.transport.request(path, { ...init, headers: { ...init.headers, ...options?.headers }, signal: options?.signal }, options?.token);
    if (!response.ok) throw await createApiClientError(response, `Realtime media request failed: ${response.status}`);
    return response.json() as Promise<T>;
  }
}

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}
