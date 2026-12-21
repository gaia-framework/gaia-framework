import type { VoiceResultCoverage } from '../../../domain/models/tools/ToolExecutionContext.js';
import type { ToolInvocationContentItem } from '../../../domain/models/messages/Message.js';
import { readVoiceToolReceipt, type VoiceResourceScope } from '../../../domain/models/voice/VoiceToolReceipt.js';
import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import CoreTypes from '../../di/types.js';
import { ToolRegistry } from '../../ai/tools/registry/ToolRegistry.js';
import type { ToolSelectionCatalog } from '../../../domain/ports/services/tools/ToolSelectionCatalog.js';
import { providerToolCatalog } from './providerToolCatalog.js';

@injectable()
export class RegisteredToolSelectionCatalog implements ToolSelectionCatalog {
  constructor(
    @inject(CoreTypes.ToolRegistry) private readonly tools: ToolRegistry,
    @inject(CoreTypes.ConfigService) private readonly config?: ConfigService,
  ) {}

  resolveFunctions(names: readonly string[]): ReadonlySet<string> {
    return new Set(this.tools.getSchemasForReferences(names).map(schema => schema.name));
  }

  providerTools(names: readonly string[]) {
    const selected = new Set(names);
    return providerToolCatalog(this.config).flatMap(tool => tool.functions)
      .filter(tool => selected.has(tool.name)).map(({ name, description }) => ({ name, description }));
  }

  schemas(names: readonly string[]) {
    return this.tools.getSchemasForReferences(names);
  }

  async voiceResources(names: readonly string[], scope: VoiceResourceScope) {
    const owners = this.tools.functionOwners();
    const tools = new Set(names.map(name => owners.get(name)));
    const resources = await Promise.all(Array.from(tools, async tool => readVoiceToolReceipt(await tool?.voiceResource?.(scope), 0)));

    return resources.flatMap(resource => resource ? [resource] : []);
  }

  readVoiceAnswer(item: ToolInvocationContentItem) {
    return this.tools.readVoiceAnswer(item);
  }

  voiceAnswerFunctions(names: readonly string[]): string[] {
    const enabled = new Set(names);
    const owners = this.tools.functionOwners();
    return [...new Set(owners.values())].flatMap(tool => (tool.getFunctions?.() ?? [])
      .filter(fn => (fn.voiceReceipt || fn.voiceAnswer) && enabled.has(fn.schema.name) && owners.get(fn.schema.name) === tool)
      .map(fn => fn.schema.name));
  }

  voiceReceiptCoverage(names: readonly string[]): VoiceResultCoverage | undefined {
    const owners = this.tools.functionOwners();
    const coverage = new Map<string, VoiceResultCoverage[string]>();
    for (const name of names) {
      const fn = owners.get(name)?.getFunctions?.().find(candidate => candidate.schema.name === name);
      const receipt = fn?.voiceReceipt;
      if (receipt && typeof receipt === 'object' && typeof receipt.coverage === 'string' && receipt.coverage.trim()) {
        coverage.set(name, receipt.coverage.trim());
      } else if (!receipt && fn?.voiceAnswer && typeof fn.voiceAnswerCoverage === 'string' && fn.voiceAnswerCoverage.trim()) {
        coverage.set(name, { answer: fn.voiceAnswerCoverage.trim() });
      }
    }

    return coverage.size ? Object.fromEntries(coverage) : undefined;
  }

  names(selection: 'all' | 'implicit' = 'all'): ReadonlySet<string> {
    const registered = this.tools.getAllSupportedTools(selection);

    return new Set([
      ...registered.flatMap(tool => [tool.id, ...tool.functions.map(fn => fn.name)]),
      ...providerToolCatalog(this.config).flatMap(tool => tool.functions.map(fn => fn.name))
    ]);
  }
}
