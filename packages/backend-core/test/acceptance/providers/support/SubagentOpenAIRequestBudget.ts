import assert from 'node:assert/strict';
import { readFile, rename, writeFile } from 'node:fs/promises';

export interface OpenAIAcceptanceLedger {
  physicalRequests: number;
  reservedInputTokens: number;
  reservedOutputTokens: number;
  observedResponses: number;
  observedInputTokens: number;
  observedOutputTokens: number;
}

export const emptyOpenAIAcceptanceLedger = (): OpenAIAcceptanceLedger => ({
  physicalRequests: 0, reservedInputTokens: 0, reservedOutputTokens: 0,
  observedResponses: 0, observedInputTokens: 0, observedOutputTokens: 0,
});

/** One campaign ledger survives fixture restarts; reservations are never refunded. */
export async function budgetOpenAIAcceptanceFetch(ledgerPath: string, nativeFetch: typeof fetch,
  profile: 'gpt61-responses' | 'gpt41-mini-chat' = 'gpt61-responses'): Promise<typeof fetch> {
  assert(profile === 'gpt61-responses' || profile === 'gpt41-mini-chat');
  const chat = profile === 'gpt41-mini-chat';
  const inputRate = chat ? 0.4 : 2.5;
  const outputRate = chat ? 1.6 : 10;
  const ledger: OpenAIAcceptanceLedger = JSON.parse(await readFile(ledgerPath, 'utf8'));
  let saving = Promise.resolve();
  const save = () => {
    saving = saving.then(async () => {
      await writeFile(`${ledgerPath}.next`, JSON.stringify(ledger));
      await rename(`${ledgerPath}.next`, ledgerPath);
    });
    return saving;
  };
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== 'api.openai.com') return nativeFetch(input, init);
    assert.equal(url.origin, 'https://api.openai.com');
    assert.equal(url.pathname, chat ? '/v1/chat/completions' : '/v1/responses', 'Direct campaign requires its selected protocol');
    assert.equal(init?.method ?? (input instanceof Request ? input.method : 'GET'), 'POST');
    const text = typeof init?.body === 'string' ? init.body : input instanceof Request ? await input.clone().text() : '';
    assert(text && Buffer.byteLength(text, 'utf8') <= 40_000, 'Direct campaign request body exceeds its bound');
    const body = JSON.parse(text) as Record<string, unknown>;
    assert.equal(body.model, chat ? 'gpt-4.1-mini' : 'gpt-6.1-sol');
    if (chat) assert(body.store !== true, 'Stored chat is outside this budget');
    else assert.equal(body.store, false);
    assert(!body.previous_response_id && !body.conversation, 'External stored context is outside this budget');
    assert(!body.service_tier || body.service_tier === 'default', 'Only standard pricing is budgeted');
    assert(!body.modalities && !body.audio, 'Only text output is budgeted');
    assert(!/"type"\s*:\s*"(?:input_image|input_file|input_audio|image|audio|video)"/.test(text), 'Only text inputs are budgeted');
    const tools = body.tools as Array<{ type?: string }> | undefined;
    assert(!tools || tools.every(tool => tool.type === 'function'), 'Hosted tools are outside this budget');
    const outputCap = chat ? body.max_completion_tokens ?? body.max_tokens : body.max_output_tokens;
    assert(Number.isSafeInteger(outputCap) && Number(outputCap) > 0
      && Number(outputCap) <= 4096, 'A physical output ceiling is required');
    assert(ledger.physicalRequests < (chat ? 24 : 20), 'Direct campaign physical request ceiling reached');
    // 2026-10-20 official model pricing: include the $2.50/M cache-write rate
    // above $2/M standard input; output is $10/M. Recheck before a later campaign.
    // https://developers.openai.com/api/docs/models/gpt-6.1-sol
    // Mini Chat profile uses the official $0.40/$1.60 per million rates, verified
    // https://developers.openai.com/api/docs/models/gpt-4.1-mini on October 21.
    // 24 * (50K input + 4096 output) reserves at most $0.6372864, below $3.
    assert(((ledger.reservedInputTokens + 50_000) * inputRate
      + (ledger.reservedOutputTokens + Number(outputCap)) * outputRate) / 1_000_000 <= 3,
    'Direct campaign conservative $3 ceiling reached');
    // Serialized UTF-8 bytes overestimate this text fixture's tokenized input;
    // reserve a further 10KB for protocol framing, up to 50K input per request.
    ledger.physicalRequests += 1;
    ledger.reservedInputTokens += 50_000;
    ledger.reservedOutputTokens += Number(outputCap);
    await save();
    const response = await nativeFetch(input, init);
    void response.clone().text().then(async text => {
      const events = text.startsWith('data:') || text.includes('\ndata:')
        ? text.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).filter(line => line !== '[DONE]')
        : [text];
      let observedUsage = false;
      for (const event of events) {
        let value;
        try { value = JSON.parse(event); } catch { continue; }
        const usage = value.type === 'response.completed' ? value.response?.usage : value.usage;
        const inputTokens = chat ? usage?.prompt_tokens : usage?.input_tokens;
        const outputTokens = chat ? usage?.completion_tokens : usage?.output_tokens;
        if (!Number.isSafeInteger(inputTokens) || !Number.isSafeInteger(outputTokens)) continue;
        observedUsage = true;
        ledger.observedResponses += 1;
        ledger.observedInputTokens += inputTokens;
        ledger.observedOutputTokens += outputTokens;
      }
      // The reservation was persisted before transport. A response without
      // usage must not rewrite it after a fixture has closed or restarted.
      if (observedUsage) await save();
    }).catch(() => undefined);
    return response;
  };
}
