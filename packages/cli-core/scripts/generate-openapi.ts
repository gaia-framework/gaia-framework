import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dump } from 'js-yaml';

// Keep the CLI build independent of backend-core and runtime OAuth initialization.
const { createCliLoopbackHttpDocument } = await import(
  new URL('../build/auth/OAuthBrowserFlow.openapi.js', import.meta.url).href
);

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

const document = createCliLoopbackHttpDocument(version);
const directory = new URL('../build/openapi/', import.meta.url);

mkdirSync(directory, { recursive: true });

const json = JSON.stringify(document, null, 2);

writeFileSync(new URL('cli-loopback.json', directory), `${json}\n`);
writeFileSync(new URL('cli-loopback.yaml', directory), dump(JSON.parse(json), { noRefs: true, lineWidth: 120 }));
