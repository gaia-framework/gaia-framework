import { defineFunctionToolSchemas } from "../../../../../domain/models/tools/schemas/FunctionToolSchema.js";

export const knowledgeBaseToolSchemas = defineFunctionToolSchemas({
  search_kb: {
    name: "search_kb",
    description: "Query the knowledge base with a question",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "The query to ask the knowledge base, e.g., What is the capital of France?"
        }
      },
      required: ["query"]
    }
  },
});
