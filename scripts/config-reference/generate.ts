import { readFileSync, writeFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { BackendConfigSchema } from '../../packages/backend-core/src/config/schema.js';
import { addConditions } from './conditions.js';
import { joinStock, schemaSettings } from './schema.js';

const stockFile = new URL('../../apps/backend/config.yaml', import.meta.url);
const output = new URL('../../docs/static/config-reference.json', import.meta.url);
// Legacy Azure normalization can read these variables during parsing. The docs
// command runs in its own process and must always describe a clean installation.
delete process.env.AZURE_FOUNDRY_PROJECT_ENDPOINT;
delete process.env.AZURE_FOUNDRY_PROJECT_API_KEY;
const fields = schemaSettings(BackendConfigSchema);
addConditions(fields);

// Read the template literally: private overlays, dotenv and interpolated secrets are not documentation.
const stock = load(readFileSync(stockFile, 'utf8')) as Record<string, unknown>;
const rows = joinStock(fields, stock);
const contents = '[\n' + rows.map(row => JSON.stringify(row)).join(',\n') + '\n]\n';

if (process.argv.includes('--check')) {
  const current = readFileSync(output, 'utf8').replaceAll('\r\n', '\n');
  if (current !== contents) {
    throw new Error('Configuration reference is stale. Run yarn config:reference and commit docs/static/config-reference.json.');
  }
} else {
  writeFileSync(output, contents);
}
console.log(`Configuration reference: ${fields.size} schema paths, ${rows.length} entries including stock configuration.`);
