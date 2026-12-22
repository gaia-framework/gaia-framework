import type { ToolInvocationContentItem } from '../../../../domain/models/messages/Message.js';
import type { ContextScopeResolver } from '../../../../domain/ports/services/ContextScopeResolver.js';
import type { ContextScope } from '../../../../domain/models/projects/ContextScope.js';
import { isIdentityFunction, isMemoryToolReference } from '../../../../domain/services/memory/FreshChatPolicy.js';
import { inject, injectable, multiInject } from 'inversify';
import { Tool } from '../base/Tool.js';
import type { ToolAvailabilityRequest } from '../base/Tool.js';
import { createAvailabilityRequest } from '../base/ToolAvailabilityRequest.js';
import { FunctionToolSchema } from '../../../../domain/models/tools/schemas/FunctionToolSchema.js';
import CoreTypes from '../../../di/types.js';
import { SupportedTool } from '../../../../domain/models/tools/SupportedTool.js';
import { ConfigService } from '@gaia-framework/config';
import { ToolApprovalPolicy } from '../../../../domain/services/runs/RunApprovalService.js';
import { ToolArgumentDisplayPolicy } from '../../../../domain/models/tools/ToolArgumentDisplay.js';
import type { ToolResultDisplayProjector } from '../base/ToolSpec.js';

// Check both function and group names after assistant selections are expanded.
// An unavailable GAIA tool must also stay out of provider-native fallback.
function allowedInChat(scope: ContextScope | undefined, name: string, owner?: Tool): boolean {
  if (!scope?.fresh) return true;
  return !isMemoryToolReference(name) && (!owner || !isMemoryToolReference(owner.id));
}

/**
 * The ToolRegistry class is responsible for managing and retrieving tools and their schemas.
 * It provides methods to find tools based on function names, retrieve all available schemas,
 * get schemas for specific tools, and get tools or schemas based on function names.
 */
@injectable()
export class ToolRegistry {
  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @multiInject(CoreTypes.ToolSymbol) private tools: Tool[],
    @inject(CoreTypes.ContextScopeResolver) private readonly scopes?: ContextScopeResolver,
  ) { }

  /** Per-resolution snapshot. Enabled overrides and registration can change between turns. */
  public functionOwners(): Map<string, Tool> {
    const owners = new Map<string, Tool>();
    for (const tool of this.tools) {
      if (!this.isToolEnabled(tool)) continue;
      for (const name of Object.keys(tool.getFunctionMappings()))
        if (!owners.has(name)) owners.set(name, tool);
    }
    return owners;
  }

  public refreshTools(tools: Tool[]): void {
    this.tools = tools;
  }

  public async resolveForUser(
    userId: string,
    references?: readonly { name: string }[] | null,
    conversationId?: string,
    contextScope?: ContextScope,
  ): Promise<{ name: string }[]> {
    // Realtime can open without a saved conversation. Use the same inherited
    // account policy as instruction composition, unless the caller captured one.
    const scope = conversationId
      ? await this.scopes!.resolve(userId, conversationId, contextScope)
      : contextScope ?? await this.scopes?.resolve(userId);
    const request = createAvailabilityRequest(userId, conversationId, scope);
    const schemas = references == null
      ? this.getAllSchemas()
      : this.getSchemasForReferences(references.map(reference => reference.name));

    const owners = this.functionOwners();
    const available = await Promise.all(schemas.map(async schema => {
      const owner = owners.get(schema.name);
      if (!owner || !allowedInChat(scope, schema.name, owner)) return;
      if (scope?.mode === 'project-only' && ['store_user_fact', 'get_user_facts'].includes(schema.name)) return;
      if (owner.isAvailableForUser && !await owner.isAvailableForUser(schema.name, userId, request)) return;

      return { name: schema.name };
    }));

    // Provider adapters own native-tool validation. Preserve their selections without
    // letting a disabled or unauthorized GAIA function take that path.
    const registeredReferences = new Set(this.tools.flatMap(tool => [
      tool.id,
      ...tool.getSchemas().map(schema => schema.name),
      ...Object.keys(tool.getFunctionMappings()),
    ]));
    const providerReferences = references?.filter(reference =>
      !registeredReferences.has(reference.name) && !isIdentityFunction(reference.name)
      && allowedInChat(scope, reference.name)) ?? [];

    return [
      ...available.filter((reference): reference is { name: string } => reference !== undefined),
      ...providerReferences.map(reference => ({ name: reference.name })),
    ];
  }

  public async isAvailableForUser(
    functionName: string,
    userId: string,
    request?: ToolAvailabilityRequest
  ): Promise<boolean> {
    const tool = this.findToolForFunction(functionName);
    if (!tool || !allowedInChat(request?.contextScope, functionName, tool)) return false;

    return tool.isAvailableForUser ? tool.isAvailableForUser(functionName, userId, request) : true;
  }

  public async prepareArguments(functionName: string, args: unknown, userId: string, scope?: ContextScope, runId?: string): Promise<unknown> {
    const tool = this.findToolForFunction(functionName);

    return tool?.prepareArguments ? tool.prepareArguments(functionName, args, userId, scope, runId) : args;
  }

  private isToolEnabled(tool: Tool): boolean {
    const override = tool.getEnabledOverride?.();

    if (override !== undefined) {
      return override;
    }

    const defaultEnabled =
      this.configService.getOptional<boolean>("tools.defaults.enabled") ?? true;

    const capabilitiesEnabled = this.configService.getOptional<boolean>(
      `tools.capabilities.${tool.id}.enabled`
    );

    if (capabilitiesEnabled !== undefined) {
      return capabilitiesEnabled;
    }

    return defaultEnabled;
  }

  /**
   * Finds the tool that can handle the given function name.
   * @param functionName - The name of the function to be executed.
   */
  public findToolForFunction(functionName: string): Tool | undefined {
    return this.tools.find(tool =>
      this.isToolEnabled(tool) &&
      Object.keys(tool.getFunctionMappings()).includes(functionName)
    );
  }

  public requiresDurableRunForFunction(functionName: string): boolean {
    return this.findToolForFunction(functionName)?.requiresDurableRun === true;
  }

  /** Default schemas offered when the caller omits its selection. */
  public getAllSchemas(): FunctionToolSchema[] {
    return this.tools
      .filter(tool => !tool.requiresExplicitSelection && this.isToolEnabled(tool)
        && tool.id !== 'subagents' && tool.id !== 'subagent_progress')
      .flatMap(tool => tool.getSchemas());
  }

  /**
   * Get schemas for specific tools by tool name.
   * @param toolNames - Array of tool names to retrieve schemas for.
   * @returns {FunctionToolSchema[]} - The schemas for the specified tools.
   */
  public getSchemasForTools(toolNames: string[]): FunctionToolSchema[] {
    return this.tools
      .filter(tool => toolNames.includes(tool.constructor.name))
      .filter(tool => this.isToolEnabled(tool))
      .flatMap(tool => tool.getSchemas());
  }

  /**
   * Get tools based on function names (e.g., 'get_weather').
   * @param functionNames - Array of function names to retrieve tools for.
   * @returns {Tool[]} - The tools that can handle the specified functions.
   */
  public getToolsForFunctionNames(functionNames: string[]): Tool[] {
    return this.tools.filter(tool =>
      this.isToolEnabled(tool) &&
      functionNames.some(fn => Object.keys(tool.getFunctionMappings()).includes(fn))
    );
  }

  /**
   * Get schemas based on function names (e.g., 'get_weather').
   * @param functionNames - Array of function names to retrieve schemas for.
   * @returns {FunctionToolSchema[]} - The schemas for the specified functions.
   */
  public getSchemasForFunctionNames(functionNames: string[]): FunctionToolSchema[] {
    const requestedFunctionNames = new Set(functionNames);

    return this.tools
      .filter(tool => this.isToolEnabled(tool))
      .flatMap(tool => {
        const supportedFunctionNames = new Set(Object.keys(tool.getFunctionMappings()));

        return tool.getSchemas().filter(schema =>
          requestedFunctionNames.has(schema.name) &&
          supportedFunctionNames.has(schema.name)
        );
      });
  }

  /**
   * Resolves public tool references, which may select an entire registered tool
   * by id or one of its individual function names.
   */
  public getSchemasForReferences(referenceNames: readonly string[]): FunctionToolSchema[] {
    const requestedNames = new Set(referenceNames);

    return this.tools
      .filter(tool => this.isToolEnabled(tool))
      .flatMap(tool => {
        const supportedFunctionNames = new Set(Object.keys(tool.getFunctionMappings()));
        const schemas = tool.getSchemas().filter(schema => supportedFunctionNames.has(schema.name));

        return requestedNames.has(tool.id)
          ? schemas
          : schemas.filter(schema => requestedNames.has(schema.name));
      });
  }

  public getApprovalPolicyForFunction(functionName: string): ToolApprovalPolicy | undefined {
    const tool = this.findToolForFunction(functionName);
    return tool?.getApprovalPolicy?.()[functionName];
  }

  public getArgumentDisplayPolicyForFunction(functionName: string): ToolArgumentDisplayPolicy | undefined {
    const tool = this.findToolForFunction(functionName);
    return tool?.getArgumentDisplayPolicy?.()[functionName];
  }

  readVoiceAnswer(item: ToolInvocationContentItem): string | undefined {
    return this.voiceProjection(item, 'voiceAnswer');
  }

  readVoiceEvidence(item: ToolInvocationContentItem): string | undefined {
    return this.voiceProjection(item, 'voiceEvidence');
  }

  private voiceProjection(item: ToolInvocationContentItem, field: 'voiceAnswer' | 'voiceEvidence') {
    if (item.status !== 'completed' || !item.displayResult || item.displayResult.redactions?.length
      || item.displayResult.collapsed?.length) return undefined;

    const owner = this.findToolForFunction(item.functionName);
    if (!owner || owner.id !== item.toolId) return undefined;
    try {
      const project = owner.getFunctions?.().find(fn => fn.schema.name === item.functionName)?.[field];
      const answer = project?.(item.displayResult.value)?.trim();
      return answer && answer.length <= 320 ? answer : undefined;
    } catch {
      return undefined;
    }
  }

  public voiceAnswerFor(name: string) {
    return this.findToolForFunction(name)?.getFunctions?.().find(fn => fn.schema.name === name)?.voiceAnswer;
  }

  public offersVoiceReceipt(name: string, owner = this.findToolForFunction(name)): boolean {
    return owner?.getFunctions?.().some(fn => fn.schema.name === name && fn.voiceReceipt) === true;
  }

  public getResultDisplayProjectorForFunction(functionName: string): ToolResultDisplayProjector | undefined {
    // Historical results still require their display policy after execution is disabled.
    return this.tools.map(tool => tool.getResultDisplayProjectors?.()[functionName])
      .find(projector => projector !== undefined);
  }

  public getAllSupportedTools(selection: 'all' | 'implicit' = 'all'): SupportedTool[] {
    return this.tools
      .filter(tool => (selection === 'all' || !tool.requiresExplicitSelection) && this.isToolEnabled(tool))
      .map(tool => ({
        id: tool.id,
        description: tool.description,
        provider: 'gaia-framework',
        functions: tool.getSchemas(),
      }));
  }
}
