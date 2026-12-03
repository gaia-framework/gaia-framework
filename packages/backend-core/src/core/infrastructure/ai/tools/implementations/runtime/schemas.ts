import { defineFunctionToolSchemas } from "../../../../../domain/models/tools/schemas/FunctionToolSchema.js";

export const runtimeExecutorToolSchemas = defineFunctionToolSchemas({
  execute_runtime: {
    "name": "execute_runtime",
    "description": "Run one self-contained calculation or file-generation script in a fresh environment. For work that uses files already on a Computer, use its workspace tools.",
    "parameters": {
      "type": "object",
      "properties": {
        "runtimeType": {
          "type": "string",
          "enum": ["node", "python", "ubuntu"],
          "description": "The isolated runtime used to execute the script"
        },
        "input": {
          "type": "string",
          "description": "One bounded script. Write intentional downloadable outputs under /mnt/data."
        }
      },
      "required": ["runtimeType", "input"],
    }
  },
});
