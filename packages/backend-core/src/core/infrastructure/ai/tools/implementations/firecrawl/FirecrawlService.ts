import { injectable, inject } from "inversify";
import { setTimeout as delay } from "node:timers/promises";
import { ConfigService } from "@gaia-framework/config";
import CoreTypes from "../../../../di/types.js";
import { normalizePublicWebUrl } from "../../../../../domain/services/web/retrieval/WebCapturePolicy.js";
import { firecrawlCrawlArguments, firecrawlScrapeArguments } from "./schemas.js";
import {
  crawlStartResponse, crawlStatusResponse, FirecrawlError, parseFirecrawlResponse, scrapeResponse,
  type FirecrawlCrawlPage, type FirecrawlDocument,
} from "./FirecrawlContracts.js";

const API_URL = "https://api.firecrawl.dev/v2/";
const REQUEST_TIMEOUT_MS = 30_000;
const CRAWL_TIMEOUT_MS = 600_000;
const POLL_INTERVAL_MS = 5_000;
const CANCEL_TIMEOUT_MS = 5_000;

interface ScrapeInput { url: string; abortSignal?: AbortSignal | null }
interface CrawlInput extends ScrapeInput { limit?: number }
interface RequestOptions {
  method: "GET" | "POST" | "DELETE";
  body?: object;
  abortSignal?: AbortSignal | null;
  timeoutMs?: number;
  observePayload?: (payload: unknown) => void;
}

class FirecrawlTimeoutError extends FirecrawlError {
  constructor(operation: "request" | "crawl") {
    super(`Firecrawl ${operation} timed out`);
    this.name = "TimeoutError";
  }
}

@injectable()
export class FirecrawlService {
  constructor(@inject(CoreTypes.ConfigService) private readonly configService: ConfigService) {}

  async scrapeUrl(params: ScrapeInput): Promise<string> {
    const input = firecrawlScrapeArguments.parse({ url: params.url });
    const payload = await this.requestJson("scrape", {
      method: "POST", abortSignal: params.abortSignal,
      body: { url: normalizePublicWebUrl(input.url), formats: ["markdown"], onlyMainContent: true },
    });
    const response = parseFirecrawlResponse(scrapeResponse, payload);

    return JSON.stringify(response.data.markdown);
  }

  async crawlUrl(params: CrawlInput): Promise<string> {
    const input = firecrawlCrawlArguments.parse({ url: params.url, limit: params.limit });
    const url = normalizePublicWebUrl(input.url);
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(new FirecrawlTimeoutError("crawl")), CRAWL_TIMEOUT_MS);

    timer.unref?.();

    const signal = combineSignals(params.abortSignal, deadline.signal);
    let jobId: string | undefined;

    try {
      await this.requestJson("crawl", {
        method: "POST", abortSignal: signal,
        body: { url, limit: input.limit, scrapeOptions: { formats: ["markdown"], onlyMainContent: true } },
        observePayload: payload => { jobId = parseFirecrawlResponse(crawlStartResponse, payload).id; },
      });

      if (!jobId) throw new FirecrawlError("Firecrawl returned an invalid response");

      signal.throwIfAborted();

      const page = await this.pollCrawlJobUntilDone(jobId, signal);
      const documents = await this.collectCrawlPages(jobId, page, input.limit, signal);

      signal.throwIfAborted();

      return JSON.stringify(documents);
    } catch (error) {
      const failure: unknown = signal.aborted ? signal.reason : error;

      if (jobId) await this.cancelCrawlJob(jobId);

      throw failure;
    } finally {
      clearTimeout(timer);
    }
  }

  private async pollCrawlJobUntilDone(jobId: string, signal: AbortSignal): Promise<FirecrawlCrawlPage> {
    while (true) {
      const page = await this.readCrawlPage(`crawl/${jobId}`, signal);

      if (page.status === "completed") return page;

      if (page.status !== "scraping") throw new Error(`Firecrawl crawl ${page.status}`);

      await delay(POLL_INTERVAL_MS, undefined, { signal });
    }
  }

  private async collectCrawlPages(jobId: string, first: FirecrawlCrawlPage, limit: number, signal: AbortSignal): Promise<FirecrawlDocument[]> {
    const documents: FirecrawlDocument[] = [];
    let page = first;
    let skip = 0;

    while (true) {
      if (page.status !== "completed" || !page.data) throw new Error("Firecrawl returned an invalid response");

      if (documents.length + page.data.length > limit) throw new Error("Firecrawl crawl exceeded the requested limit");

      documents.push(...page.data);

      if (!page.next) return documents;

      const next = nextCrawlPage(page.next, jobId, skip);

      skip = next.skip;
      page = await this.readCrawlPage(next.path, signal);
    }
  }

  private async readCrawlPage(path: string, signal: AbortSignal): Promise<FirecrawlCrawlPage> {
    return parseFirecrawlResponse(crawlStatusResponse, await this.requestJson(path, { method: "GET", abortSignal: signal }));
  }

  private async cancelCrawlJob(jobId: string): Promise<void> {
    // A failed local workflow must not leave its paid remote crawl running.
    // Cleanup has an independent bound and preserves the original failure.
    await this.requestJson(`crawl/${jobId}`, { method: "DELETE", timeoutMs: CANCEL_TIMEOUT_MS }).catch(() => undefined);
  }

  private async requestJson(path: string, options: RequestOptions): Promise<unknown> {
    const key = this.configService.getString("integrations.firecrawl.apiKey").trim();

    if (!key) throw new Error("Firecrawl is not configured");

    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(new FirecrawlTimeoutError("request")), options.timeoutMs ?? REQUEST_TIMEOUT_MS);

    timer.unref?.();

    const signal = combineSignals(options.abortSignal, deadline.signal);
    let response: Response | undefined;
    let completed = false;

    try {
      signal.throwIfAborted();

      response = await fetch(new URL(path, API_URL), {
        method: options.method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: options.body === undefined ? undefined : JSON.stringify(options.body), signal, redirect: "error",
      });

      if (!response.ok) throw new FirecrawlError(`Firecrawl request failed (HTTP ${response.status})`);

      const payload: unknown = await response.json().catch(() => { throw new FirecrawlError("Firecrawl returned an invalid response"); });
      // Record a confirmed crawl id before honoring cancellation during decode.
      options.observePayload?.(payload);
      signal.throwIfAborted();
      completed = true;

      return payload;
    } catch (error) {
      signal.throwIfAborted();

      if (error instanceof FirecrawlError) throw error;

      throw new FirecrawlError("Firecrawl request failed");
    } finally {
      clearTimeout(timer);

      if (!completed) {
        deadline.abort();
        // Release unread error bodies without waiting on provider cancellation.
        // Cleanup must preserve the original sanitized failure and its deadline.
        try { void response?.body?.cancel().catch(() => {}); }
        catch { /* A custom response may throw synchronously while cancelling. */ }
      }
    }
  }
}

function combineSignals(caller: AbortSignal | null | undefined, deadline: AbortSignal): AbortSignal {
  return caller ? AbortSignal.any([caller, deadline]) : deadline;
}

function nextCrawlPage(value: string, jobId: string, previousSkip: number): { path: string; skip: number } {
  const url = new URL(value, API_URL);
  const expected = new URL(`crawl/${jobId}`, API_URL);

  if (url.origin !== expected.origin || url.pathname !== expected.pathname || url.username || url.password || url.hash) {
    throw new Error("Firecrawl returned an invalid pagination URL");
  }

  const entries = [...url.searchParams];
  const cursor = url.searchParams.get("skip") ?? "";
  const skip = Number(cursor);

  if (entries.length !== 1 || entries[0][0] !== "skip" || !/^\d+$/.test(cursor) || !Number.isSafeInteger(skip) || skip <= previousSkip) {
    throw new Error("Firecrawl returned an invalid pagination cursor");
  }

  return { path: `crawl/${jobId}?skip=${skip}`, skip };
}
