import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { z } from "zod";
import CoreTypes from "../../../../di/types.js";
import type { WebExtractionProvider } from "../../../../../domain/ports/services/WebRetrievalProvider.js";
import { normalizePublicWebUrl, normalizeWebFaviconUrl } from "../../../../../domain/services/web/retrieval/WebCapturePolicy.js";
import { postWebProviderJson, WebProviderError } from "./WebProviderHttp.js";

const scrapeResponse = z.object({ success: z.literal(true), data: z.object({
  markdown: z.string().min(1),
  metadata: z.object({ title: z.string().optional(), sourceURL: z.string().optional(), url: z.string().optional(), favicon: z.unknown().optional() }).optional(),
}) });

/** Optional single-page v2 extraction; never crawl, interact, or run page actions. */
@injectable()
export class FirecrawlWebProvider implements WebExtractionProvider {
  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {}

  async extract(url: string, signal?: AbortSignal) {
    const payload = await postWebProviderJson(
      "https://api.firecrawl.dev/v2/scrape",
      this.config.getOptionalString("integrations.firecrawl.apiKey")?.trim() ?? "",
      { url, formats: ["markdown"], onlyMainContent: true, timeout: 30000, storeInCache: false },
      30_000,
      signal,
    );
    const parsed = scrapeResponse.safeParse(payload);

    if (!parsed.success) throw new WebProviderError("web_provider_invalid_response");

    const reportedUrl = parsed.data.data.metadata?.url ?? parsed.data.data.metadata?.sourceURL;

    if (reportedUrl && normalizePublicWebUrl(reportedUrl) !== url) throw new WebProviderError("web_provider_url_mismatch");

    const faviconUrl = normalizeWebFaviconUrl(parsed.data.data.metadata?.favicon, url);

    return { url, title: parsed.data.data.metadata?.title?.slice(0, 300), content: parsed.data.data.markdown,
      ...(faviconUrl ? { faviconUrl } : {}) };
  }
}
