import { metrics, type MeterProvider } from '@opentelemetry/api';
import type { ConfigService } from '@gaia-framework/config';
import { modelDimensions } from './modelDimensions.js';

function createCosts(provider: MeterProvider) {
  const meter = provider.getMeter('gaia.cost');

  return {
    provider,
    settlements: meter.createCounter('gaia.run.first_settlements', {
      description: 'First usage settlement by request role and available measurements',
    }),
    amounts: meter.createCounter('gaia.run.cost_microunits', {
      description: 'New ledger amounts by source. Replaced estimates are offsets, not additional cost.',
    }),
    media: meter.createCounter('gaia.media.provider_completions', {
      description: 'Completed media operations with or without an operator-defined flat rate',
    }),
    mediaAmounts: meter.createCounter('gaia.media.estimated_cost_microunits', {
      description: 'Estimated cost from configured flat rates per completed media operation',
    }),
  };
}

let instruments: ReturnType<typeof createCosts> | undefined;

function costs() {
  const provider = metrics.getMeterProvider();

  if (instruments?.provider !== provider) instruments = createCosts(provider);

  return instruments;
}

interface Settlement {
  model?: string;
  role: 'root' | 'subagent';
  first: boolean;
  tokensComplete: boolean;
  reported?: number;
  estimated?: number;
  replaced?: number;
}

/** Only committed transitions. A later invoice can replace an estimate with the same value. */
export function observeSettlement(row: Settlement): void {
  if (!row.first && row.estimated == null && row.reported == null && row.replaced == null) return;

  try {
    const meter = costs();
    const labels = { ...modelDimensions(row.model ?? ''), role: row.role };

    if (row.first) {
      meter.settlements.add(1, {
        ...labels,
        tokens: row.tokensComplete ? 'complete' : 'incomplete',
        pricing: row.reported != null ? 'reported' : row.estimated != null ? 'estimated' : 'unknown',
      });
    }

    if (row.reported != null) meter.amounts.add(row.reported, { ...labels, source: 'reported' });
    if (row.estimated != null) meter.amounts.add(row.estimated, { ...labels, source: 'estimated' });
    if (row.replaced != null) meter.amounts.add(row.replaced, { ...labels, source: 'estimate_replaced' });
  } catch { /* An exporter failure must never retry a committed settlement. */ }
}

type Operation = 'image' | 'image_edit' | 'music' | 'video';
type Rate = { operation: Operation; model: string; microUnitsPerOperation: number };

/** No inferred rates, quantity multiplication or fallback to another deployment's price. */
export function observeMediaCost(config: ConfigService | undefined, operation: Operation, selection: string | (() => string)): void {
  try {
    const model = typeof selection === 'string' ? selection : selection();
    const rates = config?.getOptional<Rate[]>('observability.mediaGenerationEstimates') ?? [];
    const matching = rates.filter(rate => rate.operation === operation && rate.model === model);
    const amount = matching.length === 1 ? matching[0].microUnitsPerOperation : undefined;
    const labels = { ...modelDimensions(model), operation };
    const meter = costs();

    if (amount != null && Number.isSafeInteger(amount) && amount >= 0) {
      meter.media.add(1, { ...labels, pricing: 'estimated' });
      meter.mediaAmounts.add(amount, labels);
    } else {
      meter.media.add(1, { ...labels, pricing: 'unknown' });
    }
  } catch { /* An exporter failure must never interrupt asset storage. */ }
}
