import { defineFunctionToolSchemas } from "../../../../../domain/models/tools/schemas/FunctionToolSchema.js";
import { z } from "zod";

const url = z.string().trim().min(1).max(2048);
export const firecrawlScrapeArguments = z.object({ url }).strict();
export const firecrawlCrawlArguments = z.object({ url, limit: z.number().int().min(1).max(1000).default(1000) }).strict();

export const firecrawlToolSchemas = defineFunctionToolSchemas({
  scrape_url: {
    "name": "scrape_url",
    "description": "Scrape the contents of a url",
    "parameters": {
      "type": "object",
      "properties": {
        "url": {
          "type": "string",
          "description": "The url to scrape, e.g."
        }
      },
      "required": ["url"],
    }
  },
  crawl_url: {
    "name": "crawl_url",
    "description": "Crawl public web pages and return their Markdown documents. Set limit to bound the pages crawled.",
    "parameters": {
      "type": "object",
      "properties": {
        "url": {
          "type": "string",
          "description": "The public HTTP or HTTPS URL to crawl"
        },
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 1000,
          "default": 1000,
          "description": "Maximum number of pages to crawl, from 1 to 1000; defaults to 1000 for compatibility."
        }
      },
      "required": ["url"],
    }
  },
});
