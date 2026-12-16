import { expect } from 'chai';
import { resolveRunExecutionSettings } from './ResolveRunExecutionSettings.js';
import { ToolRoundBudget } from '../../../domain/services/runs/ToolRoundBudget.js';

describe('resolveRunExecutionSettings', () => {
  it('captures the operator compatibility policy while allowing a caller to retain strict behavior', () => {
    const policy = { context: { mode: 'auto' as const, unsupportedContent: 'preserve' as const } };

    expect(resolveRunExecutionSettings(undefined, policy).context?.unsupportedContent).to.equal('preserve');
    expect(resolveRunExecutionSettings({ context: { mode: 'auto', unsupportedContent: 'pause' } }, policy).context?.unsupportedContent).to.equal('pause');
    expect(() => resolveRunExecutionSettings({ context: { mode: 'auto', unsupportedContent: 'invalid' as 'pause' } })).to.throw('unsupported-content');
  });
  it('captures explicit cumulative budgets including zero and unlimited without changing round limits', () => {
    const requested = { budget: { maxRequests: 0, maxReservedInputTokens: null, maxReservedOutputTokens: 20 } };
    const resolved = resolveRunExecutionSettings(requested, { budget: { maxRequests: 64, maxReservedInputTokens: 1000, maxAdmissions: 4 } });

    expect(resolved.budget).to.deep.equal({ maxRequests: 0, maxReservedInputTokens: null, maxReservedOutputTokens: 20, maxAdmissions: 4 });
    expect(resolved.maxToolCallRounds).to.be.null;
    requested.budget.maxRequests = 9;
    expect(resolved.budget?.maxRequests).to.equal(0);
    expect(() => resolveRunExecutionSettings({ budget: { maxRequests: -1 } })).to.throw('Usage budgets');
  });
  it('admits new task Runs as versioned checkpointed execution with unlimited defaults', () => {
    expect(resolveRunExecutionSettings(undefined)).to.include({
      version: 1, durable: true,
      maxToolCallRounds: null, maxDurationMs: null
    });
    expect(resolveRunExecutionSettings(undefined, { enabled: false, durableByDefault: false }))
      .to.include({ version: 1, durable: true, maxToolCallRounds: null });
  });

  it('rejects the deprecated false flag instead of silently downgrading task execution', () => {
    expect(() => resolveRunExecutionSettings({ durable: false })).to.throw('no longer supported');
    expect(resolveRunExecutionSettings({ durable: true })).to.include({ version: 1, durable: true });
    expect(resolveRunExecutionSettings({ maxToolCallRounds: 100 }).maxToolCallRounds).to.equal(100);
  });

  it('persists an absolute operator deadline independently of legacy loop policy', () => {
    const settings = resolveRunExecutionSettings(undefined, {
      maximumDurationMs: 60_000,
    }, Date.parse('2026-10-19T12:00:00Z'));

    expect(settings.maxToolCallRounds).to.be.null;
    expect(settings.deadlineAt).to.equal('2026-10-19T12:01:00.000Z');
    expect(settings.context).to.deep.equal({ mode: 'auto', triggerRatio: 0.75, targetRatio: 0.5 });
  });

  it('respects explicit operator and per-Run opt-outs without changing the default for later Runs', () => {
    const disabled = { context: { mode: 'disabled' as const } };
    const automatic = { context: { mode: 'auto' as const } };
    expect(resolveRunExecutionSettings(undefined, disabled).context?.mode).to.equal('disabled');
    expect(resolveRunExecutionSettings(disabled, automatic).context?.mode).to.equal('disabled');
    expect(resolveRunExecutionSettings(automatic, disabled).context?.mode).to.equal('auto');
    expect(resolveRunExecutionSettings(undefined).context?.mode).to.equal('auto');
    expect(resolveRunExecutionSettings(undefined).defaultContextBudget).to.equal(true);
    const defaults = resolveRunExecutionSettings(undefined);
    expect(resolveRunExecutionSettings(automatic)).to.deep.equal(defaults);
    expect(resolveRunExecutionSettings(undefined, automatic)).to.deep.equal(defaults);
    expect(resolveRunExecutionSettings(automatic, disabled)).to.deep.equal(defaults);
    expect(resolveRunExecutionSettings(disabled, automatic).defaultContextBudget).to.be.undefined;
    expect(resolveRunExecutionSettings(undefined, disabled).defaultContextBudget).to.be.undefined;
  });

  it('allows more than 100 rounds with the default resolved policy', () => {
    const settings = resolveRunExecutionSettings(undefined);
    const budget = new ToolRoundBudget(settings.maxToolCallRounds);

    for (let round = 0; round < 150; round++)
      budget.consume();

    expect(budget.consumed).to.equal(150);
  });

  it('preserves finite defaults, explicit unlimited requests and mandatory operator ceilings', () => {
    const policy = { maxToolCallRounds: 100 };

    expect(resolveRunExecutionSettings(undefined, policy).maxToolCallRounds).to.equal(100);
    expect(resolveRunExecutionSettings({ maxToolCallRounds: 25 }, policy).maxToolCallRounds).to.equal(25);
    expect(resolveRunExecutionSettings({ maxToolCallRounds: null }, policy).maxToolCallRounds).to.be.null;
    expect(resolveRunExecutionSettings(undefined, { maximumToolCallRounds: 50 }).maxToolCallRounds).to.equal(50);
  });

  it('retains unlimited rounds for older clients sending the true compatibility flag', () => {
    const settings = resolveRunExecutionSettings({ durable: true }, { enabled: true })!;
    const budget = new ToolRoundBudget(settings.maxToolCallRounds);

    for (let round = 0; round < 500; round += 1) {
      budget.consume();
    }

    expect(budget.consumed).to.equal(500);
  });

  it('retains unlimited defaults for deprecated configuration aliases without allowing downgrade', () => {
    expect(resolveRunExecutionSettings(undefined, {
      enabled: true, durableByDefault: true,
    })?.maxToolCallRounds).to.be.null;
    expect(() => resolveRunExecutionSettings({ durable: false }, {
      enabled: true, durableByDefault: true,
    })).to.throw('no longer supported');
  });

  it('inherits configured defaults and respects explicit Run limits', () => {
    const policy = { enabled: true, maxToolCallRounds: 100 };

    expect(resolveRunExecutionSettings({ durable: true }, policy)?.maxToolCallRounds).to.equal(100);
    expect(resolveRunExecutionSettings({ durable: true, maxToolCallRounds: 25 }, policy)?.maxToolCallRounds).to.equal(25);
    expect(resolveRunExecutionSettings({ durable: true, maxToolCallRounds: null }, policy)?.maxToolCallRounds).to.be.null;
    expect(resolveRunExecutionSettings({ durable: true }, {
      enabled: true, maximumToolCallRounds: 80,
    })?.maxToolCallRounds).to.equal(80);
  });

  it('allows explicit unlimited rounds only when operator policy permits them', () => {
    expect(resolveRunExecutionSettings({ durable: true, maxToolCallRounds: null }, { enabled: true })?.maxToolCallRounds).to.be.null;
    expect(() => resolveRunExecutionSettings({ durable: true, maxToolCallRounds: null }, {
      enabled: true, maximumToolCallRounds: 100,
    })).to.throw('exceeds backend policy');
    expect(() => resolveRunExecutionSettings({ durable: true, maxDurationMs: null }, {
      enabled: true, maximumDurationMs: 1_000,
    })).to.throw('exceeds backend policy');
  });

  it('caps inherited defaults without silently overriding an explicit request', () => {
    expect(resolveRunExecutionSettings({ durable: true }, {
      enabled: true, maxToolCallRounds: null, maximumToolCallRounds: 80,
    })?.maxToolCallRounds).to.equal(80);
    expect(() => resolveRunExecutionSettings({ durable: true, maxToolCallRounds: 81 }, {
      enabled: true, maximumToolCallRounds: 80,
    })).to.throw('exceeds backend policy');
  });

  it('validates context thresholds and explicit limits without a mode flag', () => {
    expect(() => resolveRunExecutionSettings({
      durable: true, context: {
        mode: 'auto', targetRatio: 0.8,
      }
    }, { enabled: true })).to.throw('Context target');
    expect(() => resolveRunExecutionSettings({ durable: true, maxToolCallRounds: 0 }, { enabled: true })).to.throw('positive');
  });

  it('does not allow clients to invent a model context window', () => {
    expect(() => resolveRunExecutionSettings({
      durable: true, context: {
        mode: 'auto', contextWindowTokens: 100_000,
      }
    }, { enabled: true })).to.throw('operator-configured window');
    const result = resolveRunExecutionSettings({
      durable: true, context: {
        mode: 'auto', contextWindowTokens: 8_000,
      }
    }, { enabled: true, context: { mode: 'auto', contextWindowTokens: 16_000 } });

    expect(result?.context?.contextWindowTokens).to.equal(8_000);
  });
});
