import assert from 'node:assert/strict';
import type { RunContextSettings } from '../../../src/core/domain/ports/ai/llm/RunContextAdapter.js';
import { retentionPadding } from './ContextRetentionScenario.ts';
import type { AutonomousProvider } from './AutonomousProviderPolicy.ts';

export type AutonomousContextProfileName = 'small-stress' | 'portable-small-stress' | 'portable-history-stress' | 'model-window';

export interface AutonomousContextProfile {
  readonly name: AutonomousContextProfileName;
  readonly context: RunContextSettings;
  readonly continuationContext: RunContextSettings;
  readonly operatorWindowTokens: number;
  readonly reservedOutputTokens: number;
  readonly minimumCodingCompactions: number;
  readonly targetCodingCompactions?: number;
  readonly countingMethod: 'provider-input-tokens' | 'full-envelope-byte-estimate';
}

export function autonomousContextProfile(
  provider: AutonomousProvider,
  mode: RunContextSettings['mode'],
  name: string = provider === 'google' || provider === 'anthropic' ? 'portable-small-stress' : 'small-stress',
): AutonomousContextProfile {
  assert(name === 'small-stress' || name === 'portable-small-stress' || name === 'portable-history-stress' || name === 'model-window',
    'Select small-stress, portable-small-stress, portable-history-stress or model-window context profile');
  if (name === 'model-window') return modelWindowProfile(provider, mode);

  if (provider === 'google' || provider === 'anthropic') {
    if (name === 'portable-history-stress') return portableHistoryStressProfile(mode);
    assert.equal(name, 'portable-small-stress', 'Portable providers use their explicitly named stress profile');
    return portableStressProfile(mode);
  }

  assert.equal(name, 'small-stress', 'The portable stress profile requires Google or Anthropic');
  return responsesStressProfile(provider, mode);
}

function portableHistoryStressProfile(mode: RunContextSettings['mode']): AutonomousContextProfile {
  const profile = portableStressProfile(mode);
  const continuationContext = { mode, contextWindowTokens: 65_536, triggerRatio: 0.55, targetRatio: 0.53 };

  return { ...profile, name: 'portable-history-stress', continuationContext,
    operatorWindowTokens: continuationContext.contextWindowTokens };
}

function modelWindowProfile(provider: AutonomousProvider, mode: RunContextSettings['mode']): AutonomousContextProfile {
  const windows = { openai: 1_050_000, azure: 926_096, google: 1_048_576, anthropic: 1_000_000 };
  const window = windows[provider];
  const context = { mode, contextWindowTokens: window, triggerRatio: 0.75, targetRatio: 0.5 };

  return { name: 'model-window', context, continuationContext: context, operatorWindowTokens: window,
    reservedOutputTokens: 4096, minimumCodingCompactions: 0,
    countingMethod: provider === 'azure' ? 'full-envelope-byte-estimate' : 'provider-input-tokens' };
}

function portableStressProfile(mode: RunContextSettings['mode']): AutonomousContextProfile {
  const context = { mode, contextWindowTokens: 32_768, triggerRatio: 0.78, targetRatio: 0.60 };

  return { name: 'portable-small-stress', context, continuationContext: context, operatorWindowTokens: context.contextWindowTokens,
    reservedOutputTokens: 4096, minimumCodingCompactions: 0, targetCodingCompactions: mode === 'auto' ? 3 : 0,
    countingMethod: 'provider-input-tokens' };
}

function responsesStressProfile(provider: 'openai' | 'azure', mode: RunContextSettings['mode']): AutonomousContextProfile {
  const context = { mode, contextWindowTokens: provider === 'azure' ? 131_072 : 18_432,
    triggerRatio: provider === 'azure' ? 0.5 : 0.65, targetRatio: provider === 'azure' ? 0.35 : 0.45 };
  const continuationContext = provider === 'openai' ? { ...context, contextWindowTokens: 32_768 } : context;
  return { name: 'small-stress', context, continuationContext, operatorWindowTokens: continuationContext.contextWindowTokens,
    reservedOutputTokens: 4096, minimumCodingCompactions: mode === 'auto' ? 3 : 0,
    countingMethod: provider === 'azure' ? 'full-envelope-byte-estimate' : 'provider-input-tokens' };
}

/** Synthetic archived tool reports, with no current task instructions or credentials. */
export function archivedToolReportHistory(pageCount: number, cycle = 0): { role: 'assistant'; content: string }[] {
  assert(Number.isSafeInteger(pageCount) && pageCount >= 0 && pageCount <= 2000, 'Archived history page count must be 0 through 2000');
  assert(Number.isSafeInteger(cycle) && cycle >= 0, 'Archived history cycle must be a nonnegative integer');
  return retentionPadding(cycle, pageCount).map(page => ({ role: 'assistant', content: page.text }));
}
