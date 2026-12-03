import assert from 'node:assert/strict';
import { installWebAcceptanceFetch } from '../transport/WebAcceptanceFetch.ts';

assert(process.send && process.argv[2]);
let dispatched = 0;

globalThis.fetch = () => {
  dispatched++;

  return Promise.reject(new Error('No external request is permitted in this fixture'));
};
installWebAcceptanceFetch(process.argv[2], 'http://127.0.0.1:43210', true, undefined, true);

try {
  const inputLimit = process.argv[3] === 'input-limit';

  await fetch(inputLimit ? 'https://api.anthropic.com/v1/messages' : 'https://api.openai.com/v1/responses', { method: 'POST',
    body: inputLimit ? 'not JSON' + 'x'.repeat(200_001 - 'not JSON'.length)
      : JSON.stringify({ model: 'gpt-5.4-mini', max_output_tokens: 1024 }) });

  assert.fail('Exhausted fixture must reject admission');
} catch (error) {
  assert.match(String(error), process.argv[3] === 'input-limit' ? /200000 bytes/ : /reservation ceiling exhausted/);
}

console.error('Subsequent fixture diagnostics '.repeat(300));
// Like a provider adapter, retain only a generic public terminal failure.
process.send({ type: 'fixture_terminal', errorCode: 'provider_unavailable', dispatched }, () => process.disconnect());
