import { OperationCancelledError } from "../../../../../domain/errors/OperationCancelledError.js";
import { WebRetrievalProviderError } from "../../../../../domain/errors/WebRetrievalProviderError.js";

export class WebProviderError extends WebRetrievalProviderError {
  constructor(code: string, retryable = false, fallbackEligible = false) {
    super(code, retryable, fallbackEligible);
    this.name = "WebProviderError";
  }
}

/** Fixed provider endpoints only; response bounds apply after decompression. */
export async function postWebProviderJson(
  endpoint: string,
  apiKey: string,
  body: Readonly<Record<string, unknown>>,
  requestTimeoutMs: number,
  abortSignal?: AbortSignal,
): Promise<unknown> {
  if (!apiKey) throw new WebProviderError("web_provider_not_configured");

  abortSignal?.throwIfAborted();

  const timeout = AbortSignal.timeout(requestTimeoutMs);
  const signal = abortSignal ? AbortSignal.any([abortSignal, timeout]) : timeout;

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal,
    });

    if (!response.ok) {
      await response.body?.cancel();

      throw new WebProviderError(`web_provider_http_${response.status}`, response.status === 429 || response.status >= 500);
    }

    return await readJson(response);
  } catch (error) {
    if (abortSignal?.aborted) throw new OperationCancelledError("Web retrieval cancelled");

    if (timeout.aborted) throw new WebProviderError("web_provider_timeout", true);

    if (error instanceof WebProviderError) throw error;

    throw new WebProviderError("web_provider_invalid_or_unavailable", true);
  }
}

async function readJson(response: Response): Promise<unknown> {
  const maximumBytes = 2_097_152;

  if (!response.body || Number(response.headers.get("content-length")) > maximumBytes) {
    await response.body?.cancel();

    throw new WebProviderError("web_provider_response_too_large");
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) break;

      size += value.byteLength;

      if (size > maximumBytes) {
        await reader.cancel();

        throw new WebProviderError("web_provider_response_too_large");
      }

      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(size);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}
