export type ObjectStorageFailureCategory =
  | "authorization_failed"
  | "object_missing"
  | "service_unavailable"
  | "target_missing"
  | "unknown";

export interface ObjectStorageTargetPreparationResult {
  readonly created: boolean;
}

export interface ObjectStorageLifecycleService {
  checkTarget(): Promise<boolean>;
  ensureTargetExists(): Promise<ObjectStorageTargetPreparationResult>;
}

function getErrorCode(error: unknown): string {
  if (!error || typeof error !== "object") {
    return "";
  }

  const candidate = error as {
    code?: unknown;
    message?: unknown;
    name?: unknown;
    statusCode?: unknown;
  };
  return [
    candidate.code,
    candidate.message,
    candidate.name,
    candidate.statusCode,
  ]
    .filter(value => typeof value === "string" || typeof value === "number")
    .map(String)
    .join(":")
    .toLowerCase();
}

export function classifyObjectStorageError(error: unknown): ObjectStorageFailureCategory {
  const code = getErrorCode(error);

  if (
    code.includes("nosuchbucket")
    || code.includes("containernotfound")
    || code.includes("bucketnotfound")
    || code.includes("bucket does not exist")
    || code.includes("container does not exist")
  ) {
    return "target_missing";
  }

  if (
    code.includes("nosuchkey")
    || code.includes("blobnotfound")
    || code.includes("notfound")
    || code.includes("404")
  ) {
    return "object_missing";
  }

  if (
    code.includes("eacces")
    || code.includes("eperm")
    || code.includes("accessdenied")
    || code.includes("authorization")
    || code.includes("authentication")
    || code.includes("forbidden")
    || code.includes("invalidaccesskeyid")
    || code.includes("signaturedoesnotmatch")
    || code.includes("401")
    || code.includes("403")
  ) {
    return "authorization_failed";
  }

  if (
    code.includes("enospc")
    || code.includes("edquot")
    || code.includes("eio")
    || code.includes("erofs")
    || code.includes("abort")
    || code.includes("connection")
    || code.includes("econn")
    || code.includes("enotfound")
    || code.includes("network")
    || code.includes("serviceunavailable")
    || code.includes("timeout")
    || code.includes("500")
    || code.includes("502")
    || code.includes("503")
    || code.includes("504")
  ) {
    return "service_unavailable";
  }

  return "unknown";
}

export function isMissingObjectStorageObject(error: unknown): boolean {
  return classifyObjectStorageError(error) === "object_missing";
}
