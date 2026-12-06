import type { RunApprovalJsonValue } from "../../../../../../domain/models/runs/RunApproval.js";

export function toGoogleJsonValue(value: unknown): RunApprovalJsonValue {
  if (value === undefined) return null;
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? null : JSON.parse(serialized) as RunApprovalJsonValue;
  } catch {
    return "[unserializable]";
  }
}
