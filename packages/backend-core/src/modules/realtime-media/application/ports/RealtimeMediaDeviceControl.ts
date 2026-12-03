import type { RealtimeMediaProfile, RealtimeMediaWhipGrant } from "@gaia-framework/connected-device-protocol";

export interface RealtimeMediaDeviceControl {
  start(input: { userId: string; deviceId: string; sessionId: string; revision: number; sourceId: string; profile: RealtimeMediaProfile; leaseExpiresAt: Date; grant: RealtimeMediaWhipGrant; controlSha256: string }): Promise<void>;
  renewLease(input: { userId: string; deviceId: string; sessionId: string; revision: number; leaseExpiresAt: Date; restartPublisher?: boolean }): Promise<void>;
  stop(input: { userId: string; deviceId: string; sessionId: string; revision: number; reason: "user" | "lease_expired" | "maximum_duration" | "provider_failure" | "runtime_shutdown" }): Promise<void>;
}
