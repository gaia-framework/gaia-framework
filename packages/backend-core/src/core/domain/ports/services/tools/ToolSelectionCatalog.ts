import type { VoiceResultCoverage } from '../../../models/tools/ToolExecutionContext.js';
import type { ToolInvocationContentItem } from '../../../models/messages/Message.js';
import type { VoiceResourceScope, VoiceToolReceipt } from '../../../models/voice/VoiceToolReceipt.js';
import type { FunctionToolSchema } from '../../../models/tools/schemas/FunctionToolSchema.js';

/** Registered selection identifiers and schemas. The Run enforces execution policy. */
export interface ToolSelectionCatalog {
  voiceResources?(names: readonly string[], scope: VoiceResourceScope): Promise<VoiceToolReceipt[]>;
  readVoiceAnswer?(item: ToolInvocationContentItem): string | undefined;
  voiceAnswerFunctions?(names: readonly string[]): string[];
  voiceReceiptCoverage?(names: readonly string[]): VoiceResultCoverage | undefined;
  providerTools?(names: readonly string[]): Pick<FunctionToolSchema, 'name' | 'description'>[];
  schemas?(names: readonly string[]): FunctionToolSchema[];
  /** Discovery includes explicit-only tools. Use implicit when expanding an omitted selection. */
  names(selection?: 'all' | 'implicit'): ReadonlySet<string>;
  resolveFunctions?(names: readonly string[]): ReadonlySet<string>;
}
