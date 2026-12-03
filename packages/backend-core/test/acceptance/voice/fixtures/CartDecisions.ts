import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { FunctionToolSchema } from '../../../../src/core/domain/models/tools/schemas/FunctionToolSchema.js';
import type { Message } from '../../../../src/core/domain/models/messages/Message.js';
import type { LLMProviderRegistry } from '../../../../src/core/domain/ports/ai/llm/LLMProviderRegistry.js';
import type { ToolRegistry } from '../../../../src/core/infrastructure/ai/tools/registry/ToolRegistry.js';
import { SpecTool } from '../../../../src/core/infrastructure/ai/tools/base/SpecTool.js';
import { decideFirstVoiceTool } from '../../../../src/core/application/services/voice/runs/VoiceFirstToolDecision.js';
import { driveThroughCart } from './DriveThroughCart.ts';

export async function readCartBenchmarkCatalog(catalogPath?: string): Promise<FunctionToolSchema[]> {
  const catalog: unknown = catalogPath ? JSON.parse(await readFile(catalogPath, 'utf8')) : [];
  assert(Array.isArray(catalog) && catalog.every(schema => schema && typeof schema.name === 'string'
    && typeof schema.description === 'string'), 'Expected a JSON array of authorized function schemas');
  assert.equal(new Set(catalog.map(schema => schema.name)).size, catalog.length, 'Duplicate function name in benchmark catalog');

  return catalog;
}

export async function installCartBenchmarkCatalog(registry: ToolRegistry, path: string): Promise<string[]> {
  const cart = registry.findToolForFunction('edit_taco_cart');
  assert(cart);
  const schemas = await readCartBenchmarkCatalog(path);
  const cartNames = new Set(cart.getSchemas().map(schema => schema.name));
  assert(schemas.every(schema => !cartNames.has(schema.name)), 'Catalog overlaps with the cart fixture');

  const weather = process.env.GAIA_DELEGATION_COMPARISON && process.env.OPENWEATHER_TOOL_ENABLED === 'true'
    ? registry.findToolForFunction('get_current_weather') : undefined;
  if (process.env.OPENWEATHER_TOOL_ENABLED === 'true' && process.env.GAIA_DELEGATION_COMPARISON) assert(weather);
  const realTools = weather ? [weather] : [];
  if (process.env.GAIA_DELEGATION_COMPARISON && process.env.GAIA_TEST_LIVE_CALCULATOR === 'true') {
    const calculator = registry.findToolForFunction('approval_required_calculator');
    assert(calculator?.id === 'approval_demo', 'Calculator comparisons require the registered GAIA approval demo tool');
    realTools.push(calculator);
  }
  const realNames = new Set(realTools.flatMap(tool => tool.getSchemas().map(schema => schema.name)));
  const catalog = new SpecTool({
    id: 'catalog_fixture',
    description: 'Selection benchmark',
    isEnabled: true,
    functions: schemas.filter(schema => !realNames.has(schema.name)).map(schema => ({ schema, handler: () => assert.fail('Unexpected selection: ' + schema.name) }))
  });
  registry.refreshTools([cart, ...realTools, catalog]);

  return [...cartNames, ...schemas.map(schema => schema.name)];
}

const cases = [
  ['two tacos', 'add', 2, 0],
  ['two more', 'add', 2, 0],
  ['make that one', 'set', 1, 0],
  ['two tacos, one without cheese', 'add', 2, 1],
  ['two tacos, actually make that one total', 'set', 1, 0],
  ['I might order two tacos later', 'review', 0, 0],
  ['yeah, go ahead', 'review', 0, 0],
  ['actually change the quantity to', 'review', 0, 0]
] as const;
const configurations = [
  { model: 'openai/gpt-6.2-sol', reasoningEffort: 'low' },
  { model: 'openai/gpt-6.1-terra', reasoningEffort: 'none' },
  { model: 'openai/gpt-6-luna', reasoningEffort: 'none' }
] as const;
export const cartOrderingPolicy = 'Menu: tacos with cheese by default. A bare quantity or “more” adds items. A replacement quantity sets the total.';
export const cartDecisionRequestCount = cases.length * configurations.length;

export async function benchmarkCartDecisions(registry: LLMProviderRegistry) {
  const catalog = await readCartBenchmarkCatalog(process.env.OPENAI_ORDER_DECISION_CATALOG);
  const schemas = [...catalog, ...driveThroughCart('', new Map()).functions.map(fn => fn.schema)];
  assert.equal(new Set(schemas.map(schema => schema.name)).size, schemas.length, 'Duplicate function name in benchmark catalog');
  const receipt = { resourceId: 'cart', revision: 3, confirmation: '1 taco.' };
  const history: Message[] = [
    { role: 'user', content: [{ type: 'text', text: 'Make that one.' }] },
    { role: 'assistant', content: [{ type: 'tool_invocation', toolInvocationId: 'edit-3', toolId: 'cart',
      functionName: 'edit_taco_cart', status: 'completed', displayResult: { value: receipt } }] },
    { role: 'assistant', content: [{ type: 'text', text: receipt.confirmation }] }
  ];
  const observations = [];
  for (const [index, [speech, operation, quantity, plain]] of cases.entries()) {
    for (const config of index % 2 ? [...configurations].reverse() : configurations) {
      const provider = await registry.getLlmProviderForModel(config.model);
      assert(provider.supportsVoiceFirstTool?.(config.model));
      const start = performance.now();
      const decision = await decideFirstVoiceTool(provider, {
        model: config.model, settings: { reasoningEffort: config.reasoningEffort },
        instructions: cartOrderingPolicy + ' No pending action or approval.',
        tools: schemas.map(({ name }) => ({ name })), trimmedMessageHistory: history
      }, schemas, { userId: 'benchmark', conversationId: 'cart', runId: 'decision', taskId: 'order',
        sessionId: 'session', triggerMessageId: 'input', contextRevision: 1 }, speech, 'input', {
          signal: AbortSignal.timeout(30000),
          receiptFunctions: ['edit_taco_cart'],
          readResources: () => [receipt]
        });
      const proposal = decision?.firstToolProposal;
      const args = proposal ? JSON.parse(proposal.arguments) : {};
      observations.push({ ...config, speech, toolCount: schemas.length, ms: Math.round(performance.now() - start),
        correct: operation === 'review' ? decision === undefined : proposal?.name === 'edit_taco_cart' && args.operation === operation
          && args.quantity === quantity && args.withoutCheese === plain && args.expectedRevision === receipt.revision, receipt: !!proposal?.receiptAnswersRequest });
    }
  }

  return observations;
}
