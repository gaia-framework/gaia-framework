export class OperationCancelledError extends Error {
  constructor(message = "Operation cancelled", options?: { cause?: unknown }) {
    super(message, options);
    this.name = "OperationCancelledError";
  }
}

function getAbortReason(abortSignal?: AbortSignal | null): string | null {
  if (!abortSignal?.aborted) {
    return null;
  }

  return typeof abortSignal.reason === "string"
    ? abortSignal.reason
    : "Operation cancelled";
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

function getErrorCause(error: unknown): unknown {
  if (!error || typeof error !== "object") {
    return undefined;
  }

  return "cause" in error ? (error as { cause?: unknown }).cause : undefined;
}

function getErrorCandidates(error: unknown, limit = 8): Array<{ name: string; message: string }> {
  const candidates: Array<{ name: string; message: string }> = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  let depth = 0;

  while (current && depth < limit && !seen.has(current)) {
    seen.add(current);
    depth += 1;

    if (current instanceof Error) {
      candidates.push({
        name: current.name,
        message: current.message,
      });
      current = getErrorCause(current);
      continue;
    }

    if (typeof current === "object") {
      const name = "name" in current ? String((current as { name?: unknown }).name ?? "") : "";
      const message = "message" in current
        ? String((current as { message?: unknown }).message ?? "")
        : String(current);
      candidates.push({ name, message });
      current = getErrorCause(current);
      continue;
    }

    candidates.push({
      name: "",
      message: String(current),
    });
    break;
  }

  return candidates;
}

function findCancellationCandidate(
  error: unknown,
  abortSignal?: AbortSignal | null,
): { name: string; message: string } | null {
  if (abortSignal?.aborted) {
    return {
      name: "AbortSignal",
      message: getAbortReason(abortSignal) || "Operation cancelled",
    };
  }

  for (const candidate of getErrorCandidates(error)) {
    const normalized = `${candidate.name} ${candidate.message}`.toLowerCase();

    if (
      candidate.name === "AbortError" ||
      candidate.name === "OperationCancelledError" ||
      [
        "request was aborted",
        "run_cancel_requested",
        "chat completion aborted",
        "response streaming aborted",
        "streaming aborted",
        "operation cancelled",
        "operation canceled",
        "aborted due to cancellation",
        "cancelled",
        "canceled",
      ].some((token) => normalized.includes(token))
    ) {
      return candidate;
    }
  }

  return null;
}

export function isOperationCancelledError(
  error: unknown,
  abortSignal?: AbortSignal | null,
): boolean {
  return findCancellationCandidate(error, abortSignal) !== null;
}

export function toOperationCancelledError(
  error: unknown,
  abortSignal?: AbortSignal | null,
  fallbackMessage = "Operation cancelled",
): OperationCancelledError {
  if (error instanceof OperationCancelledError) {
    return error;
  }

  const abortReason = getAbortReason(abortSignal);
  const cancellationCandidate = findCancellationCandidate(error, abortSignal);
  const message =
    abortReason ||
    cancellationCandidate?.message ||
    getErrorMessage(error) ||
    fallbackMessage;

  return new OperationCancelledError(message, {
    cause: error,
  });
}