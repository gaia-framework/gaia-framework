// Test-only observation in the disposable backend process. Never log excerpts or identifiers.
import { MemoryExtractionProvider } from '../../../build/src/core/infrastructure/ai/memory/MemoryExtractionProvider.js';
import { validateClaims } from '../../../build/src/core/domain/models/memories/ConsolidatedMemory.js';
const propose = MemoryExtractionProvider.prototype.propose;
MemoryExtractionProvider.prototype.propose = async function (evidence, signal) {
  const result = await propose.call(this, evidence, signal);
  console.log(
    'Fixture extractor ' +
      JSON.stringify(
        result.items.map((item) => ({
          kind: item.kind,
          grounded: evidence.text.includes(item.quote),
          previous: !!item.previousId,
          replace: !!item.replaceSavedId,
          supports: item.support?.length,
          accepted: validateClaims(evidence.text, { items: [item] }, evidence.sources).length === 1,
        })),
      ),
  );
  return result;
};
