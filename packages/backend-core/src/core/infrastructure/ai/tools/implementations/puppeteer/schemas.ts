import { defineFunctionToolSchemas } from "../../../../../domain/models/tools/schemas/FunctionToolSchema.js";

export const puppeteerToolSchemas = defineFunctionToolSchemas({
  open_url: {
    "name": "open_url",
    "description": "Open a public HTTP or HTTPS URL in a browser and return the page title.",
    "parameters": {
      "type": "object",
      "properties": {
        "url": {
          "type": "string",
          "description": "The URL to open, e.g., https://example.com"
        }
      },
      "required": ["url"]
    }
  },
  take_page_screenshot: {
    "name": "take_page_screenshot",
    "description": "Save a screenshot of a public webpage and return its image media ID.",
    "parameters": {
      "type": "object",
      "properties": {
        "url": {
          "type": "string",
          "description": "The URL of the webpage to take a screenshot of, e.g., https://example.com"
        }
      },
      "required": ["url"]
    }
  },
  scrape_content: {
    "name": "scrape_content",
    "description": "Scrape the content of a webpage and return it as text.",
    "parameters": {
      "type": "object",
      "properties": {
        "url": {
          "type": "string",
          "description": "The URL of the webpage to scrape, e.g., https://example.com"
        }
      },
      "required": ["url"]
    }
  },
  close_browser: {
    "name": "close_browser",
    "description": "Release idle browser resources. Each tool call already closes its own browser session.",
    "parameters": {}
  },
  click_navigable_element_by_text: {
    "name": "click_navigable_element_by_text",
    "description": "Find and click a navigable element (button, link, etc.) on a webpage based on its text content.",
    "parameters": {
      "type": "object",
      "properties": {
        "url": {
          "type": "string",
          "description": "The URL of the webpage to navigate to."
        },
        "text": {
          "type": "string",
          "description": "The text content of the element to click (e.g., a button, link, or any clickable element)."
        }
      },
      "required": ["url", "text"],
    }
  },
  generate_pdf: {
    "name": "generate_pdf",
    "description": "Generates a PDF from a public webpage and saves it to the user's media library.",
    "parameters": {
      "type": "object",
      "properties": {
        "url": {
          "type": "string",
          "description": "The URL of the webpage to convert to PDF."
        }
      },
      "required": ["url"],
    }
  },
  crawl_and_scrape_page: {
    "name": "crawl_and_scrape_page",
    "description": "Crawls a webpage and its linked pages up to a certain depth, scraping headings, paragraphs, images, meta tags, links, and the full body content from them.",
    "parameters": {
      "type": "object",
      "properties": {
        "url": {
          "type": "string",
          "description": "The starting URL of the webpage to crawl and scrape."
        },
        "depth": {
          "type": "number",
          "description": "The maximum depth to crawl, controlling how many levels of links to follow."
        }
      },
      "required": ["url", "depth"],
    }
  },
  perform_google_search: {
    "name": "perform_google_search",
    "description": "Performs a Google search using the provided query and returns the titles of the search results.",
    "parameters": {
      "type": "object",
      "properties": {
        "query": {
          "type": "string",
          "description": "The search query to perform on Google."
        }
      },
      "required": ["query"],
    }
  },
});
