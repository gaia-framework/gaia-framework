import { z } from "zod";

const document = z.object({
  markdown: z.string(),
  metadata: z.record(z.string(), z.unknown()).optional(),
}).loose();

export const scrapeResponse = z.object({ success: z.literal(true), data: document });
export const crawlStartResponse = z.object({ success: z.literal(true), id: z.uuid() });
export const crawlStatusResponse = z.object({
  success: z.literal(true).optional(),
  status: z.enum(["scraping", "completed", "failed", "cancelled", "canceled"]),
  data: z.array(document).max(1000).optional(),
  next: z.string().nullable().optional(),
});

export type FirecrawlDocument = z.infer<typeof document>;
export type FirecrawlCrawlPage = z.infer<typeof crawlStatusResponse>;

export class FirecrawlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FirecrawlError";
  }
}

export function parseFirecrawlResponse<T>(schema: z.ZodType<T>, payload: unknown): T {
  const parsed = schema.safeParse(payload);

  if (!parsed.success) throw new FirecrawlError("Firecrawl returned an invalid response");

  return parsed.data;
}
