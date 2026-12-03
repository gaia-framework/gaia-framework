import type { Responses } from "openai/resources/responses/responses";
import type { LLMTool } from "../../../../../../domain/models/tools/LLMTool.js";

export type OpenAIResponsesTools = NonNullable<Responses.ResponseCreateParams["tools"]>;

const WEB_SEARCH_PREVIEW = "web_search_preview";
const CODE_INTERPRETER = "code_interpreter";
const COMPUTER_USE_PREVIEW = "computer_use_preview";

export function buildOpenAIResponsesTools(params: {
  readonly customTools: readonly LLMTool[];
  readonly selectedBuiltInToolNames: readonly string[];
  readonly providerModel: string;
  readonly deepResearch: boolean;
}): OpenAIResponsesTools {
  const selectedBuiltInToolNames = new Set(params.selectedBuiltInToolNames);
  if (params.deepResearch) {
    selectedBuiltInToolNames.add(WEB_SEARCH_PREVIEW);
  }

  const builtInTools = [...selectedBuiltInToolNames]
    .map((name) => toOpenAIResponsesBuiltInTool(name, params.providerModel))
    .filter((tool): tool is OpenAIResponsesTools[number] => tool !== null);

  if (params.deepResearch) {
    return builtInTools;
  }

  return [
    ...params.customTools.map(toOpenAIResponsesFunctionTool),
    ...builtInTools,
  ];
}

function toOpenAIResponsesFunctionTool(tool: LLMTool): Responses.FunctionTool {
  const schema = "function" in tool
    ? tool.function
    : {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    };

  return {
    type: "function",
    name: schema.name,
    description: schema.description,
    parameters: schema.parameters ? { ...schema.parameters } : null,
    strict: false,
  };
}

function toOpenAIResponsesBuiltInTool(
  name: string,
  providerModel: string,
): OpenAIResponsesTools[number] | null {
  switch (name) {
    case WEB_SEARCH_PREVIEW:
      return { type: WEB_SEARCH_PREVIEW };
    case CODE_INTERPRETER:
      return {
        type: CODE_INTERPRETER,
        container: { type: "auto" },
      };
    case COMPUTER_USE_PREVIEW:
      return providerModel.includes("computer-use-preview")
        ? {
          type: COMPUTER_USE_PREVIEW,
          display_width: 1280,
          display_height: 800,
          environment: "linux",
        }
        : null;
    default:
      throw new Error(`Unsupported OpenAI Responses built-in tool: ${name}`);
  }
}
