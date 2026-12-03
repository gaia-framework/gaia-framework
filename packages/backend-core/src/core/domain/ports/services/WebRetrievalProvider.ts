import type { WebProviderDocument, WebSearchRequest } from "../../models/web/WebCapture.js";

export interface WebSearchProvider {
  search(request: WebSearchRequest, signal?: AbortSignal): Promise<readonly WebProviderDocument[]>;
}

export interface WebExtractionProvider {
  extract(url: string, signal?: AbortSignal): Promise<WebProviderDocument>;
}
