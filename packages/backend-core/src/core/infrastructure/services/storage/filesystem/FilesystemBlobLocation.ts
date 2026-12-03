import { isAbsolute } from 'node:path';

// Pure canonical location validation shared by the normal storage and recovery owners.
export function validateFilesystemBucket(bucket: string): string {
  const value = bucket.trim();

  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(value)) {
    throw new Error("Invalid filesystem storage bucket name");
  }

  return value;
}

export function validateFilesystemKey(key: string): string {
  const value = key.trim().replace(/\/{2,}/g, "/");

  if (!value || value.includes("\\") || value.includes("\0") || isAbsolute(value)) {
    throw new Error("Invalid filesystem object key");
  }

  const segments = value.split("/");

  if (segments.some(segment => !segment || segment === "." || segment === "..")) {
    throw new Error("Invalid filesystem object key");
  }

  return segments.join("/");
}
