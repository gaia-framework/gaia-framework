import { isCodeChatTool } from './codeChatTools';
import { interactiveFunction, isPresentationName } from './toolPresentation';

export interface RunToolReference {
  name?: string | null;
}

export function personalChatTools(names: string[] | undefined, supportsTools?: boolean, imagesOnly?: boolean) {
  if (imagesOnly) return [];
  return supportsTools ? names : names?.filter(name => name !== interactiveFunction);
}

export interface RunToolAssistant {
  tools?: ReadonlyArray<RunToolReference | null> | null;
}

export function enabledSettingToolNames(
  enabledTools?: Record<string, boolean> | null,
): string[] {
  return Object.entries(enabledTools ?? {})
    // Older previews saved presentation in the shared Settings object. Only
    // scoped, verified preferences may add it to personal chat now.
    .filter(([name, enabled]) => enabled && !isPresentationName(name) &&
      (name === 'prepare_code_task' || !isCodeChatTool(name)))
    .map(([name]) => name);
}

export function hasExplicitToolAllowlist(assistant?: RunToolAssistant | null): boolean {
  return assistant?.tools != null;
}

export function assistantToolNames(assistant?: RunToolAssistant | null): string[] {
  const tools = assistant?.tools;
  if (tools == null) {
    return [];
  }

  return tools
    .map(tool => tool?.name?.trim())
    .filter((name): name is string => !!name && !isPresentationName(name) && !isCodeChatTool(name));
}

export function resolveRunToolNames(
  assistant?: RunToolAssistant | null,
  enabledTools?: Record<string, boolean> | null,
  assistantId?: string | null,
): string[] | undefined {
  if (assistant) {
    return hasExplicitToolAllowlist(assistant) ? assistantToolNames(assistant) : undefined;
  }

  if (assistantId) {
    return undefined;
  }

  return enabledSettingToolNames(enabledTools);
}

export function allowsResolvedTool(toolNames: string[] | undefined, toolName: string): boolean {
  return toolNames === undefined || toolNames.includes(toolName);
}
