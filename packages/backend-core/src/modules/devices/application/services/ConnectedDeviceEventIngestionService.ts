import crypto from "node:crypto";
import { inject, injectable } from "inversify";
import type { ConnectedDeviceEvent } from "../../domain/entities/ConnectedDevice.js";
import type { ConnectedDeviceEventIngestionResult, ConnectedDeviceRepository } from "../../domain/ports/repositories/ConnectedDeviceRepository.js";
import { DeviceTypes } from "../../infrastructure/di/types.js";

@injectable()
export class ConnectedDeviceEventIngestionService {
  constructor(
    @inject(DeviceTypes.ConnectedDeviceRepository) private readonly repository: ConnectedDeviceRepository,
  ) {}

  ingest(event: ConnectedDeviceEvent): Promise<ConnectedDeviceEventIngestionResult> {
    const sourceEventHash = event.sourceEventId ? hashCanonicalEvent(event) : undefined;
    return this.repository.ingestEventWithEvaluation({ ...event, sourceEventHash });
  }
}

function hashCanonicalEvent(event: ConnectedDeviceEvent): string {
  const canonical = stableSerialize({
    eventType: event.eventType,
    payload: event.payload,
    severity: event.severity,
    occurredAt: event.occurredAt.toISOString(),
    streamKey: event.streamKey,
    deliveryMode: event.deliveryMode,
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

function stableSerialize(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  const record = value as Record<string, unknown>;
  const serializedEntries = Object.keys(record)
    .filter(key => record[key] !== undefined)
    .sort((left, right) => left.localeCompare(right))
    .map(key => serializeRecordEntry(key, record[key]));
  return `{${serializedEntries.join(",")}}`;
}

function serializeRecordEntry(key: string, value: unknown): string {
  return `${JSON.stringify(key)}:${stableSerialize(value)}`;
}

export const ConnectedDeviceEventIngestionInternals = { hashCanonicalEvent, stableSerialize };
