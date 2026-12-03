import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dump } from 'js-yaml';

/** Write equivalent JSON/YAML files. The caller supplies the output directory and document. */
export function writeOpenApiDocument(directory: string, name: string, document: unknown): void {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) {
    throw new Error(`Invalid OpenAPI output name: ${name}`);
  }

  mkdirSync(directory, { recursive: true });
  // Normalize undefined values identically for both serializations.
  const json = JSON.stringify(document, null, 2);
  const normalized: unknown = JSON.parse(json);

  writeFileSync(join(directory, `${name}.json`), `${json}\n`);
  // Disable YAML anchors/aliases only; OpenAPI $ref properties remain intact.
  writeFileSync(join(directory, `${name}.yaml`), dump(normalized, { noRefs: true, lineWidth: 120 }));
}
