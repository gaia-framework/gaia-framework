import { defineFunctionToolSchemas } from "../../../../../domain/models/tools/schemas/FunctionToolSchema.js";

export const knowledgeGraphToolSchemas = defineFunctionToolSchemas({
  store_user_fact: {
    name: "store_user_fact",
    description: "Store a fact about the user in the knowledge graph",
    parameters: {
      type: "object",
      properties: {
        predicate: {
          type: "string",
          description:
            "The relationship verb, e.g., likes, visited, wants_to_learn"
        },
        object: {
          type: "string",
          description:
            "The single entity or concept being related to the user (e.g., 'R&B', not 'R&B, rap, rock')"
        },
        objectLabel: {
          type: "string",
          description:
            "Proposed *domain* label for the object node (stored alongside the umbrella :Entity label). " +
            "Must start with an uppercase letter and then contain only letters or digits " +
            "(e.g., Person, Food, TVShow).",
          pattern: "^[A-Z][A-Za-z0-9]*$"
        }
      },
      required: ["predicate", "object", "objectLabel"]
    }
  },
  get_user_facts: {
    name: "get_user_facts",
    description: "Retrieve all known facts about the user",
    parameters: {
      type: "object",
      properties: {}
    }
  },
});
