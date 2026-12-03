import { expect } from 'chai';
import { KnowledgeConfigSchema } from './KnowledgeConfig.js';

describe('Knowledge extraction configuration', () => {
  it('defaults to local without Azure credentials', () => {
    expect(KnowledgeConfigSchema.parse(undefined).extraction.provider).to.equal('local');
  });

  it('requires an HTTPS endpoint when Azure is selected', () => {
    expect(KnowledgeConfigSchema.safeParse({ extraction: { provider: 'azure' } }).success).to.equal(false);
    expect(
      KnowledgeConfigSchema.safeParse({
        extraction: { provider: 'azure', azure: { endpoint: 'http://example.com' } },
      }).success,
    ).to.equal(false);
    expect(
      KnowledgeConfigSchema.parse({
        extraction: { provider: 'azure', azure: { endpoint: 'https://fixture.cognitiveservices.azure.com' } },
      }).extraction.provider,
    ).to.equal('azure');
  });

  it('rejects unknown providers rather than falling back', () => {
    expect(KnowledgeConfigSchema.safeParse({ extraction: { provider: 'other' } }).success).to.equal(false);
  });
});
