import { expect } from "chai";
import { ZodError } from "zod";
import { BackendConfigSchema } from "./schema.js";

describe("managed web configuration", () => {
  const base = {
    database: { type: "sqlite", sqlite: { filename: ":memory:" } },
    cache: { redis: { enabled: false } },
    runtime: { deploymentMode: "standalone", processRole: "combined" },
  };

  it("does not infer managed web enablement from global tool defaults", () => {
    const config = BackendConfigSchema.parse({ ...base, tools: { defaults: { enabled: true } } });

    expect(config.tools?.capabilities.web?.enabled).to.be.undefined;
  });

  it("requires provider credentials only for explicit enablement", () => {
    expect(() => BackendConfigSchema.parse({ ...base, tools: { capabilities: { web: { enabled: true } } } })).to.throw("integrations");

    expect(() => BackendConfigSchema.parse({
      ...base,
      tools: { capabilities: { web: { enabled: true } }, web: { firecrawlFallbackEnabled: true } },
      integrations: { tavily: { apiKey: "fixture" } },
    })).to.throw("firecrawl");
  });

  it("keeps fallback off and spending caps absent unless configured", () => {
    const config = BackendConfigSchema.parse({ ...base, tools: { web: {} } });

    expect(config.tools?.web).to.deep.equal({ provider: "tavily", firecrawlFallbackEnabled: false, retentionDays: 30 });
    expect(() => BackendConfigSchema.parse({ ...base, tools: { web: { maxProviderCalls: -1 } } })).to.throw(ZodError);
    expect(() => BackendConfigSchema.parse({ ...base, tools: { web: { maxEstimatedCostUsd: 0, maxProviderCalls: 0 } } })).not.to.throw();
  });

  it("keeps an explicit audit verifier optional without enabling web or adding model settings", () => {
    const auditVerifier = { model: 'openai/gpt-6-sol' };
    const config = BackendConfigSchema.parse({ ...base, tools: { web: { auditVerifier } } });

    expect(config.tools?.web?.auditVerifier).to.deep.equal(auditVerifier);
    expect(config.tools?.capabilities.web?.enabled).to.be.undefined;
    expect(BackendConfigSchema.parse({ ...base, tools: { web: {} } }).tools?.web).not.to.have.property('auditVerifier');
  });

  it("accepts explicit verifier settings using the existing numeric and reasoning conventions", () => {
    for (const reasoningEffort of ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']) {
      const config = BackendConfigSchema.parse({
        ...base,
        tools: {
          web: {
            auditVerifier: { model: 'anthropic/claude-sonnet-5', maxTokens: '16384', reasoningEffort },
          },
        },
      });

      expect(config.tools?.web?.auditVerifier).to.deep.equal({ model: 'anthropic/claude-sonnet-5', maxTokens: 16384, reasoningEffort });
    }
  });

  it("rejects malformed verifier settings instead of choosing a fallback or inferred model", () => {
    const invalid = [
      null, {}, { maxTokens: 1024 }, { reasoningEffort: 'low' },
      ...['', ' ', 'gpt-6-sol', 'openai/', '/gpt-6-sol', 'openai/a model'].map(model => ({ model })),
      ...[0, -1, 0.5, 'many', Number.POSITIVE_INFINITY].map(maxTokens => ({ model: 'openai/gpt-6-sol', maxTokens })),
      ...['LOW', 'fast', null].map(reasoningEffort => ({ model: 'openai/gpt-6-sol', reasoningEffort })),
      { model: 'openai/gpt-6-sol', fallbackModel: 'other/model' },
    ];

    for (const auditVerifier of invalid) {
      expect(BackendConfigSchema.safeParse({ ...base, tools: { web: { auditVerifier } } }).success).to.equal(false);
    }
  });
});
