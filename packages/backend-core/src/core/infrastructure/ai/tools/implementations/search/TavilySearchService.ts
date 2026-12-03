import { inject, injectable } from "inversify";
import { z } from "zod";
import { ConfigService } from "@gaia-framework/config";
import { OperationCancelledError } from "../../../../../domain/errors/OperationCancelledError.js";
import type { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../di/types.js";
import { ToolExecutionFailure } from "../../executors/ToolExecutionFailure.js";

const TAVILY_SEARCH_URL = "https://api.tavily.com/search";
const MAX_RESPONSE_BYTES = 1_048_576;
const MAX_RESULTS = 5;
const MAX_TITLE_LENGTH = 300;
const MAX_URL_LENGTH = 2_048;
const MAX_SNIPPET_LENGTH = 2_000;

const TavilyProviderResponseSchema = z.object({
  query: z.string().optional(),
  results: z.array(z.object({
    title: z.string(),
    url: z.string(),
    content: z.string(),
    score: z.number().finite(),
  })).max(100),
}).passthrough();

export type TavilySearchDepth = "basic" | "advanced";

export interface TavilySearchResult {
  query: string;
  results: Array<{
    title: string;
    url: string;
    snippet: string;
    score: number;
  }>;
}

export type TavilyFailureCategory =
  | "configuration"
  | "rejection"
  | "authentication"
  | "rate_limit"
  | "provider_unavailable"
  | "transport"
  | "timeout"
  | "invalid_response";

export class TavilySearchError extends ToolExecutionFailure {
  constructor(
    code: string,
    public readonly category: TavilyFailureCategory,
    retryable: boolean,
    options?: { cause?: unknown },
  ) {
    super(code, retryable, "unknown", userMessageForCategory(category), options);
    this.name = "TavilySearchError";
  }
}

@injectable()
export class TavilySearchService {
  private readonly apiKey: string;
  private readonly requestTimeoutMs: number;

  constructor(
    @inject(CoreTypes.ConfigService) configService: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
  ) {
    this.apiKey = configService.getOptionalString("integrations.tavily.apiKey")?.trim() ?? "";
    this.requestTimeoutMs = configService.getOptionalNumber("integrations.tavily.requestTimeoutMs") ?? 30_000;
  }

  hasCredentials(): boolean {
    return this.apiKey.length > 0;
  }

  async search(params: {
    query: string;
    searchDepth?: TavilySearchDepth;
    abortSignal?: AbortSignal | null;
  }): Promise<TavilySearchResult> {
    if (!this.hasCredentials()) {
      throw this.failure("tavily_not_configured", "configuration", false);
    }

    const timeoutController = new AbortController();
    const timeout = setTimeout(() => timeoutController.abort("tavily_request_timeout"), this.requestTimeoutMs);
    timeout.unref?.();
    const signal = params.abortSignal
      ? AbortSignal.any([params.abortSignal, timeoutController.signal])
      : timeoutController.signal;

    try {
      const response = await globalThis.fetch(TAVILY_SEARCH_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          query: params.query,
          search_depth: params.searchDepth ?? "basic",
          max_results: MAX_RESULTS,
          include_answer: false,
          include_images: false,
          include_raw_content: false,
        }),
        signal,
      });

      if (!response.ok) {
        throw this.classifyHttpFailure(response.status);
      }

      return await this.parseResponse(response, params.query);
    } catch (error) {
      if (params.abortSignal?.aborted) {
        throw new OperationCancelledError("Tavily search cancelled", { cause: error });
      }
      if (timeoutController.signal.aborted) {
        throw this.failure("tavily_timeout", "timeout", true, error);
      }
      if (error instanceof TavilySearchError) {
        throw error;
      }
      throw this.failure("tavily_transport_error", "transport", true, error);
    } finally {
      clearTimeout(timeout);
    }
  }

  private async parseResponse(response: Response, requestedQuery: string): Promise<TavilySearchResult> {
    try {
      const payload = TavilyProviderResponseSchema.parse(await readBoundedJson(response));
      return {
        query: truncate(payload.query?.trim() || requestedQuery, 400),
        results: payload.results.slice(0, MAX_RESULTS).map(result => ({
          title: truncate(result.title.trim(), MAX_TITLE_LENGTH),
          url: normalizeResultUrl(result.url),
          snippet: truncate(result.content.trim(), MAX_SNIPPET_LENGTH),
          score: result.score,
        })),
      };
    } catch (error) {
      if (error instanceof TavilySearchError) {
        throw error;
      }
      throw this.failure("tavily_invalid_response", "invalid_response", true, error);
    }
  }

  private classifyHttpFailure(status: number): TavilySearchError {
    if (status === 401 || status === 403) {
      return this.failure("tavily_authentication_failed", "authentication", false);
    }
    if (status === 429) {
      return this.failure("tavily_rate_limited", "rate_limit", true);
    }
    if (status >= 500) {
      return this.failure("tavily_unavailable", "provider_unavailable", true);
    }
    return this.failure("tavily_request_rejected", "rejection", false);
  }

  private failure(
    code: string,
    category: TavilyFailureCategory,
    retryable: boolean,
    cause?: unknown,
  ): TavilySearchError {
    this.loggerService.warn("Tavily search failed", { code, category, retryable });
    return new TavilySearchError(code, category, retryable, { cause });
  }
}

function normalizeResultUrl(value: string): string {
  if (value.length > MAX_URL_LENGTH) {
    throw new TavilySearchError("tavily_invalid_response", "invalid_response", true);
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch (error) {
    throw new TavilySearchError("tavily_invalid_response", "invalid_response", true, { cause: error });
  }

  if (
    (url.protocol !== "http:" && url.protocol !== "https:")
    || url.username.length > 0
    || url.password.length > 0
  ) {
    throw new TavilySearchError("tavily_invalid_response", "invalid_response", true);
  }
  return url.toString();
}

function truncate(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : value.slice(0, maxLength);
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
    throw new TavilySearchError("tavily_invalid_response", "invalid_response", true);
  }

  if (!response.body) {
    throw new TavilySearchError("tavily_invalid_response", "invalid_response", true);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      byteLength += value.byteLength;
      if (byteLength > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new TavilySearchError("tavily_invalid_response", "invalid_response", true);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

function userMessageForCategory(category: TavilyFailureCategory): string {
  switch (category) {
    case "configuration":
      return "Tavily search is not configured.";
    case "authentication":
      return "Tavily search authentication failed.";
    case "rate_limit":
      return "Tavily search is temporarily rate limited.";
    case "timeout":
      return "Tavily search timed out.";
    case "rejection":
      return "Tavily rejected the search request.";
    case "invalid_response":
      return "Tavily returned an invalid response.";
    default:
      return "Tavily search is temporarily unavailable.";
  }
}
