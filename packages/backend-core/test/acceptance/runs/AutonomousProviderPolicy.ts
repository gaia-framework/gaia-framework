import assert from 'node:assert/strict';
import { CONTEXT_SUMMARY_INSTRUCTIONS } from '../../../build/src/core/infrastructure/ai/llm/context/PortableContextAdapter.js';

export type AutonomousProvider = 'azure' | 'openai' | 'google' | 'anthropic';
export type AutonomousUsageFormat = 'responses' | 'google' | 'anthropic';

export interface AutonomousProviderPolicy {
  readonly provider: AutonomousProvider;
  readonly modelRoute: string;
  readonly keyEnvironment: string;
  readonly origin?: string;
  readonly usageFormat: AutonomousUsageFormat;
  readonly portable: boolean;
  readonly reasoningEffort: 'high' | 'minimal' | 'low';
}

const policies: Readonly<Record<AutonomousProvider, AutonomousProviderPolicy>> = {
  azure: { provider: 'azure', modelRoute: 'azure/gpt-6.1-sol', keyEnvironment: 'AZURE_FOUNDRY_PROJECT_API_KEY',
    usageFormat: 'responses', portable: false, reasoningEffort: 'high' },
  openai: { provider: 'openai', modelRoute: 'openai/gpt-6.1-sol', keyEnvironment: 'OPENAI_API_KEY',
    origin: 'https://api.openai.com', usageFormat: 'responses', portable: false, reasoningEffort: 'high' },
  google: { provider: 'google', modelRoute: 'google/gemini-3.5-flash', keyEnvironment: 'GOOGLE_AI_API_KEY',
    origin: 'https://generativelanguage.googleapis.com', usageFormat: 'google', portable: true, reasoningEffort: 'minimal' },
  anthropic: { provider: 'anthropic', modelRoute: 'anthropic/claude-sonnet-4-6', keyEnvironment: 'ANTHROPIC_API_KEY',
    origin: 'https://api.anthropic.com', usageFormat: 'anthropic', portable: true, reasoningEffort: 'low' },
};

export function autonomousProviderPolicy(name = 'azure'): AutonomousProviderPolicy {
  assert(Object.hasOwn(policies, name), 'Select azure, openai, google or anthropic for autonomous acceptance');

  return { ...policies[name as AutonomousProvider] };
}

export function autonomousVendorOrigin(policy: AutonomousProviderPolicy, endpoint: string): string {
  const vendor = new URL(endpoint);
  assert(vendor.protocol === 'https:' && !vendor.username && !vendor.password && !vendor.search && !vendor.hash);
  assert(policy.provider === 'azure' ? vendor.hostname.endsWith('.services.ai.azure.com') : vendor.origin === policy.origin);

  return vendor.origin;
}

export interface AutonomousVendorRequest {
  readonly kind: 'count' | 'summary' | 'generation';
  readonly maxOutputTokens?: number;
}

export function autonomousRequestDestination(url: URL, localOrigin: string, vendorOrigin: string,
  artifactOrigins: readonly string[]): 'local' | 'artifact' | 'vendor' {
  if (url.origin === localOrigin) return 'local';
  if (artifactOrigins.includes(url.origin)) return 'artifact';
  assert.equal(url.origin, vendorOrigin, 'Only the isolated backend, selected provider and owned artifact endpoint may be contacted');

  return 'vendor';
}

export function autonomousEnvelopeBytes(body: string): { requestBytes: number; fixedEnvelopeBytes: number } {
  const parsed = JSON.parse(body) as Record<string, unknown>;
  const envelope = (parsed.generateContentRequest ?? parsed) as Record<string, unknown>;
  const fixed = { ...envelope };
  delete fixed.input;
  delete fixed.messages;
  delete fixed.contents;

  return { requestBytes: Buffer.byteLength(body, 'utf8'), fixedEnvelopeBytes: Buffer.byteLength(JSON.stringify(fixed), 'utf8') };
}

export function autonomousVendorRequest(policy: AutonomousProviderPolicy, url: URL, body: string): AutonomousVendorRequest {
  const countSuffixes = { responses: '/responses/input_tokens', google: ':countTokens', anthropic: '/messages/count_tokens' };
  if (url.pathname.endsWith(countSuffixes[policy.usageFormat])) return { kind: 'count' };
  if (policy.usageFormat === 'responses' && url.pathname.endsWith('/responses/compact')) return { kind: 'summary' };

  const generationSuffixes = { responses: ['/responses'], google: [':generateContent', ':streamGenerateContent'], anthropic: ['/messages'] };
  assert(generationSuffixes[policy.usageFormat].some(suffix => url.pathname.endsWith(suffix)), 'Unexpected provider operation');
  const parsed = JSON.parse(body) as Record<string, unknown>;
  const summary = policy.portable && summaryInstructions(parsed, policy.usageFormat).includes(CONTEXT_SUMMARY_INSTRUCTIONS.split('\n')[0]);
  const outputTokens = Number(parsed.max_output_tokens ?? parsed.max_tokens
    ?? (parsed.generationConfig as Record<string, unknown> | undefined)?.maxOutputTokens);
  assert(Number.isSafeInteger(outputTokens) && outputTokens > 0 && outputTokens <= (summary ? 65_536 : 4096),
    'Every generation must declare an allowed output ceiling');

  return { kind: summary ? 'summary' : 'generation', maxOutputTokens: outputTokens };
}

function summaryInstructions(body: Record<string, unknown>, format: AutonomousUsageFormat): string {
  if (format === 'google') {
    const instruction = body.systemInstruction as { parts?: { text?: string }[] } | undefined;

    return instruction?.parts?.map(part => part.text ?? '').join('\n') ?? '';
  }

  if (typeof body.system === 'string') return body.system;
  const blocks = Array.isArray(body.system) ? body.system as { text?: string }[] : [];

  return blocks.map(block => block.text ?? '').join('\n');
}
