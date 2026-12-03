/** Produces a bounded PDF excerpt without mutating or executing the original document. */
export interface MediaPageService {
  selectPdfPages(dataUrl: string, pages: readonly number[], signal: AbortSignal): Promise<string>;
}
