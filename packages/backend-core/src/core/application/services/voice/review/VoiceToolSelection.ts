import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { isMemoryToolReference } from '../../../../domain/services/memory/FreshChatPolicy.js';
import type { ToolAvailabilityService } from '../../../../domain/ports/services/tools/ToolAvailabilityService.js';
import type { Assistant } from '../../../../domain/models/assistants/Assistant.js';
import type { Conversation } from '../../../../domain/models/conversation/Conversation.js';
import { isSubagentTool, coordinationTools } from '../../../../domain/models/subagents/DelegationSettings.js';
import { SubagentPolicyResolver } from '../../../policies/subagents/SubagentPolicyResolver.js';
import { inject, injectable, optional } from 'inversify';
import CoreTypes from '../../../../infrastructure/di/types.js';
import type { ToolSelectionCatalog } from '../../../../domain/ports/services/tools/ToolSelectionCatalog.js';
import { inheritedToolSelection } from '../../../../domain/services/tools/InheritedToolSelection.js';
import type { ToolReference } from '../../../../domain/models/tools/ToolReference.js';
import { waitForSharedPromise } from '../../../../../shared/runtime/waitForSharedPromise.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';

@injectable()
export class VoiceToolSelection {
  constructor(@inject(CoreTypes.ToolSelectionCatalog) private readonly catalog: ToolSelectionCatalog,
    @inject(CoreTypes.SubagentPolicyResolver) @optional() private readonly subagents?: SubagentPolicyResolver,
    @inject(CoreTypes.ToolAvailabilityService) @optional() private readonly availability?: ToolAvailabilityService) { }

  resolve(tools?: ToolReference[] | null): ToolReference[] | undefined {
    if (tools == null)
      return undefined;

    const names = tools.map(tool => tool.name);
    const available = this.catalog.names();

    if (new Set(names).size !== names.length
      || names.some(name => !available.has(name))) {
      throw new AppError(422, 'Choose available tools without duplicate selections.', { code: 'voice_tools_invalid' });
    }

    names.sort(compareOrdinalStrings);
    return names.map(name => ({ name }));
  }

  async hostedCatalog(
    userId: string,
    conversationId: string,
    tools: ToolReference[] | null | undefined,
    supportsSubagents: boolean,
    conversation: Conversation,
    assistant: Assistant | null | undefined,
    signal: AbortSignal,
    supportsTeams = false,
  ) {
    if (!this.availability || !this.catalog.schemas)
      throw new Error('Hosted voice delegation requires a scoped tool catalog');

    const allowChildren = supportsSubagents && this.subagents?.isEnabled(conversation, assistant);
    const inherited = conversation.tools ?? assistant?.tools;
    const selectedTools = tools ?? (inherited && inheritedToolSelection(inherited, this.catalog));
    let requested = selectedTools?.filter(tool => !isSubagentTool(tool.name));
    if (allowChildren) {
      const selected = requested ?? [...this.catalog.names('implicit')].filter(name => !isSubagentTool(name)).map(name => ({ name }));
      requested = [...selected, ...coordinationTools(supportsTeams && (conversation.delegation ?? assistant?.delegation)?.mode === 'team').map(name => ({ name }))];
    }

    const allowed = await this.availability.resolveForUser(userId, requested, conversationId);
    const names = allowed.map(tool => tool.name).filter(name => (allowChildren || !isSubagentTool(name)) && (!conversation.fresh || !isMemoryToolReference(name)));
    const registered = this.catalog.schemas(names).filter(fn => !conversation.fresh || !isMemoryToolReference(fn.name));
    const known = new Set(registered.map(fn => fn.name));
    const providerTools = this.catalog.providerTools?.(names.filter(name => !known.has(name))) ?? [];
    const resources = await this.readOptionalResources(names, userId, conversationId, signal);

    signal.throwIfAborted();
    return { functions: [...registered, ...providerTools], resources };
  }

  private async readOptionalResources(
    names: string[],
    userId: string,
    conversationId: string,
    callSignal: AbortSignal
  ) {
    callSignal.throwIfAborted();
    if (!this.catalog.voiceResources) return [];

    const signal = AbortSignal.any([callSignal, AbortSignal.timeout(1_000)]);
    try {
      return await waitForSharedPromise(this.catalog.voiceResources(names, { userId, conversationId, signal }), signal);
    } catch {
      // A missing revision leaves the Run's normal resource lookup and write checks in place.
      callSignal.throwIfAborted();
      return [];
    }
  }

  assertRecovery(previous: ToolReference[] | undefined, requested: ToolReference[] | undefined): void {
    // Omission restores the immutable selection from GAIA; changing tools starts a new logical call.
    if (requested === undefined)
      return;

    const saved = previous?.map(tool => tool.name).sort(compareOrdinalStrings);
    const requestedNames = requested.map(tool => tool.name).sort(compareOrdinalStrings);

    if (JSON.stringify(saved) !== JSON.stringify(requestedNames)) {
      throw new AppError(409, 'Tool selection cannot change during call recovery.', { code: 'voice_tools_changed' });
    }
  }
}
