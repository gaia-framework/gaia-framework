import type { LLMProvider, LLMResponseOptions } from '../../ports/ai/llm/LLMProvider.js';
import type { ToolExecutionContext } from '../../models/tools/ToolExecutionContext.js';
import { RunRecoveryRequiredError } from '../../errors/RunRecoveryRequiredError.js';

// Identity is assigned at registration. External providers never choose whether their Runs are checkpointed.
const registrations = new WeakMap<LLMProvider, { codecVersion: number; coordinatedTools: boolean }>();

export function registerExternalRunProvider(provider: LLMProvider, toolCodecVersion?: number): LLMProvider {
  registrations.set(provider, { codecVersion: toolCodecVersion ?? 1, coordinatedTools: toolCodecVersion !== undefined });
  return provider;
}

export function externalProviderUsesToolCoordinator(provider: LLMProvider): boolean | undefined {
  return registrations.get(provider)?.coordinatedTools;
}

export async function getRoutableProviderModels(provider: LLMProvider) {
  const models = await provider.getModels();
  const registration = registrations.get(provider);
  if (!registration) return models;

  const valid = await Promise.allSettled(models.map(async model =>
    !model.disabled && model.id.startsWith(provider.id + '/') && await provider.isValidModel(model.id)));
  const routable = models.filter((_model, index) => valid[index].status === 'fulfilled' && valid[index].value);
  return registration.coordinatedTools ? routable : routable.map(model => ({
    ...model,
    supportsTools: false,
    ...(model.supportedHostedTools && { supportedHostedTools: [] }),
  }));
}

function externalRunBinding(provider: LLMProvider, model: string) {
  const codecVersion = registrations.get(provider)?.codecVersion;
  return codecVersion === undefined ? undefined : { provider: `external:${provider.id}` as const, model, codecVersion };
}

const attempts = new WeakMap<NonNullable<ToolExecutionContext['executionSession']>, { pending?: string; rounds: number }>();

export async function prepareProviderRunTurn(provider: LLMProvider, options: LLMResponseOptions): Promise<void> {
  const context = options.toolExecutionContext;
  if (!context?.execution?.durable) return;

  const session = context.executionSession;
  const checkpoint = options.approvalResumeCheckpoint;
  if (!options.runId || session?.authority?.runId !== options.runId ||
    (checkpoint && checkpoint.runId !== options.runId)) {
    throw new RunRecoveryRequiredError();
  }

  // Built-in clients prepare their typed input through this session at each model call.
  const binding = externalRunBinding(provider, options.model);
  if (!binding) return;
  if (checkpoint && checkpoint.provider !== binding.provider) throw new RunRecoveryRequiredError();

  options.messages = await session.prepareExternalTurn(binding, options.messages, !!checkpoint);
  attempts.set(session, { pending: checkpoint?.id, rounds: session.toolRoundBudget.consumed });
}

export function assertExternalTurnResumed(context?: ToolExecutionContext): void {
  if (context?.executionSession && attempts.get(context.executionSession)?.pending) throw new RunRecoveryRequiredError();
}

export function beginExternalToolBatch(context: ToolExecutionContext): void {
  assertExternalTurnResumed(context);
  const attempt = context.executionSession && attempts.get(context.executionSession);
  const budget = context.executionSession?.toolRoundBudget;
  if (!attempt || !budget) return;

  // Older adapters already charge the batch before calling the coordinator.
  if (budget.consumed === attempt.rounds) budget.consume();
  attempt.rounds = budget.consumed;
}

export function assertExternalResume(context: ToolExecutionContext, checkpointId: string): void {
  const attempt = context.executionSession && attempts.get(context.executionSession);
  if (attempt && attempt.pending !== checkpointId) throw new RunRecoveryRequiredError();
}

export function completeExternalResume(context: ToolExecutionContext): void {
  const attempt = context.executionSession && attempts.get(context.executionSession);
  if (attempt) attempt.pending = undefined;
}
