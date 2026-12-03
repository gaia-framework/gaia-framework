import { defineFunctionToolSchemas } from "../../../../../domain/models/tools/schemas/FunctionToolSchema.js";

export const tavilyToolSchemas = defineFunctionToolSchemas({
  tavily_search: {
    name: "tavily_search",
    description: "Search the web with Tavily",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "The search query, up to 400 characters",
        },
        search_depth: {
          type: "string",
          description: "The search depth to use",
          enum: ["basic", "advanced"],
        },
      },
      required: ["query"],
    },
  },
});
