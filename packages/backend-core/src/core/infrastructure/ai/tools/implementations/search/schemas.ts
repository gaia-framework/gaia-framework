import { defineFunctionToolSchemas } from "../../../../../domain/models/tools/schemas/FunctionToolSchema.js";

export const searchToolSchemas = defineFunctionToolSchemas({
  get_trending_headlines: {
    "name": "get_trending_headlines",
    "description": "Get the trending news for the day",
    "parameters": {}
  },
  get_news_by_location: {
    "name": "get_news_by_location",
    "description": "Get the news / latest articles for a particular location",
    "parameters": {
      "type": "object",
      "properties": {
        "location": {
          "type": "string",
          "description": "The city and state, e.g. San Francisco, CA"
        }
      },
      "required": ["location"],
    }
  },
  get_web_headlines: {
    "name": "get_web_headlines",
    "description": "Get the web headlines or search for something given a search query",
    "parameters": {
      "type": "object",
      "properties": {
        "query": {
          "type": "string",
          "description": "The search query to do a web search for, e.g. Latest RTX4090 deals"
        }
      },
      "required": ["query"],
    }
  },
});
