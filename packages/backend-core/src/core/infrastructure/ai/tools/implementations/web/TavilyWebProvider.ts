import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { z } from "zod";
import CoreTypes from "../../../../di/types.js";
import type { WebExtractionProvider, WebSearchProvider } from "../../../../../domain/ports/services/WebRetrievalProvider.js";
import type { WebProviderDocument, WebSearchRequest } from "../../../../../domain/models/web/WebCapture.js";
import { normalizePublicWebUrl, normalizeWebFaviconUrl } from "../../../../../domain/services/web/retrieval/WebCapturePolicy.js";
import { postWebProviderJson, WebProviderError } from "./WebProviderHttp.js";

const searchResponse = z.object({ results: z.array(z.object({
  url: z.string(), title: z.string().optional(), content: z.string(),
  published_date: z.string().max(100).nullable().optional(),
  favicon: z.unknown().optional(),
})).max(100) });
const extractResponse = z.object({
  results: z.array(z.object({ url: z.string(), raw_content: z.string(), favicon: z.unknown().optional() })).max(20),
  failed_results: z.array(z.object({ url: z.string(), error: z.string().optional() })).optional(),
});

@injectable()
export class TavilyWebProvider implements WebSearchProvider, WebExtractionProvider {
  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {}

  hasCredentials(): boolean {
    return Boolean(this.config.getOptionalString("integrations.tavily.apiKey")?.trim());
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<readonly WebProviderDocument[]> {
    const response = await this.post("search", {
      query: request.query,
      search_depth: request.searchDepth,
      max_results: request.maxResults,
      topic: request.topic,
      include_domains: request.includeDomains,
      exclude_domains: request.excludeDomains,
      start_date: request.startDate,
      end_date: request.endDate,
      language: request.language,
      filter_by_language: request.filterByLanguage,
      filter_by_published_date: request.filterByPublishedDate,
      include_published_date: true,
      include_answer: false,
      include_raw_content: false,
      include_images: false,
      include_favicon: true,
      auto_parameters: false,
      include_usage: true,
    }, signal);
    const parsed = searchResponse.safeParse(response);

    if (!parsed.success) throw new WebProviderError("web_provider_invalid_response");

    return parsed.data.results.slice(0, request.maxResults).flatMap(result => {
      try {
        const characters = Array.from(result.content);
        const faviconUrl = normalizeWebFaviconUrl(result.favicon, result.url);

        return [{
          url: normalizePublicWebUrl(result.url),
          title: result.title ? Array.from(result.title).slice(0, 300).join("") : undefined,
          ...(faviconUrl ? { faviconUrl } : {}),
          ...(result.published_date?.trim() ? { providerReportedDate: result.published_date } : {}),
          content: characters.slice(0, 4000).join(""),
          ...(characters.length > 4000 ? { contentTruncated: true } : {}),
        }];
      } catch {
        return [];
      }
    });
  }

  async extract(url: string, signal?: AbortSignal): Promise<WebProviderDocument> {
    const response = await this.post("extract", {
      urls: [url], extract_depth: "basic", format: "markdown", include_images: false, include_usage: true,
    }, signal);
    const parsed = extractResponse.safeParse(response);

    if (!parsed.success) throw new WebProviderError("web_provider_invalid_response");

    const result = parsed.data.results.find(item => {
      try { return normalizePublicWebUrl(item.url) === url; } catch { return false; }
    });

    if (!result && parsed.data.results.length > 0) throw new WebProviderError("web_provider_url_mismatch");

    if (!result?.raw_content.trim()) {
      const reportedFailure = parsed.data.failed_results?.some(item => {
        try { return normalizePublicWebUrl(item.url) === url; } catch { return false; }
      });

      throw new WebProviderError(reportedFailure || result ? "web_extraction_failed" : "web_provider_invalid_response", false, reportedFailure || Boolean(result));
    }

    const faviconUrl = normalizeWebFaviconUrl(result.favicon, url);

    return { url, content: result.raw_content, ...(faviconUrl ? { faviconUrl } : {}) };
  }

  private post(endpoint: "search" | "extract", body: Readonly<Record<string, unknown>>, signal?: AbortSignal) {
    return postWebProviderJson(
      `https://api.tavily.com/${endpoint}`,
      this.config.getOptionalString("integrations.tavily.apiKey")?.trim() ?? "",
      body,
      this.config.getOptionalNumber("integrations.tavily.requestTimeoutMs") ?? 30_000,
      signal,
    );
  }
}
