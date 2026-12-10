import assert from 'node:assert/strict';
import { MemoryExtractionProvider, memorySpans, repeatedSaveAssertion } from './MemoryExtractionProvider.js';
import { validateClaims, type MemoryEvidence } from '../../../domain/models/memories/ConsolidatedMemory.js';
import type { LLMProviderRegistry } from '../../../domain/ports/ai/llm/LLMProviderRegistry.js';

describe('Consolidation provider evidence references', () => {
  it('preserves exact evidence when ASR joins a statement and a request for acknowledgement', () => {
    assert.deepEqual(memorySpans('I prefer paper calendars Could you acknowledge that briefly?'),
      ['I prefer paper calendars','Could you acknowledge that briefly?']);
    for (const question of ['Do I prefer paper calendars?', 'If I prefer paper calendars could you acknowledge that?',
      'I said "I prefer paper calendars could you acknowledge that?"']) {
      assert.deepEqual(memorySpans(question), [question]);
    }
  });
  const text = 'I renewed the staging certificate. I verified HTTPS in staging.';
  const evidence: MemoryEvidence = {
    text,
    observedAt: 100,
    prior: [],
    saved: [],
    sources: [],
    userId: 'owner',
    token: 'lease',
    messageId: 'm',
    conversationId: 'c',
    projectId: null,
  };
  const item = {
    kind: 'procedural',
    state: 'verified',
    ownerSpan: 'current_0',
    verificationSpan: 'current_1',
    support: [],
    previousId: null,
    replaceSavedId: null,
  };
  const extract = (proposal: unknown, standaloneFact:string|null=null, source=evidence) => {
    const llm = {
      supportsToolFreeCompletion: () => true,
      supportsStructuredOutput: () => true,
      getResponse: async () => ({
        role: 'assistant',
        content: [{ type: 'text', text: JSON.stringify({ standaloneFact, verifiedContinuation: null, items: [proposal] }) }],
      }),
    };
    return new MemoryExtractionProvider(
      { getLlmProviderForModel: async () => llm } as unknown as LLMProviderRegistry,
      'configured',
    ).propose(source, new AbortController().signal);
  };
  it('recovers a verbatim save restatement only for an independently asserted fact',async()=>{
    const quote='The observatory runs on Quartz.';
    const message=quote+' I renewed the certificate. Remember that the observatory runs on Quartz using create_memory.';
    const e={...evidence,text:message};
    const llm={supportsToolFreeCompletion:()=>true,supportsStructuredOutput:()=>true,getResponse:async()=>({role:'assistant',content:[{type:'text',text:JSON.stringify({standaloneFact:null,verifiedContinuation:null,items:[]})}]})};
    const provider=new MemoryExtractionProvider({getLlmProviderForModel:async()=>llm} as unknown as LLMProviderRegistry,'configured');
    const result=await provider.propose(e,new AbortController().signal);
    assert.deepEqual(validateClaims(message,result).map(item=>item.quote),[quote]);
    for(const other of ['If the observatory runs on Quartz.', 'My friend says the observatory runs on Quartz.', 'The observatory might run on Quartz.', 'Example: the observatory runs on Quartz.', 'We prefer Quartz.', 'The observatory runs on Quartz?']){
      const full=other+' Remember that '+other;
      assert.equal(repeatedSaveAssertion({...e,text:full},Object.fromEntries(memorySpans(full).map((s,i)=>[String(i),s]))),undefined);
    }
    assert.equal(repeatedSaveAssertion(e,{request:'Remember that the observatory runs on Quartz.'}),undefined);
  });
  it('retains a separate factual statement alongside an independent procedure without paraphrasing it',async()=>{
    const source = {...evidence,text:evidence.text+' Our staging service uses Quartz.'};
    const {items} = await extract(item,'current_2',source);
    const accepted=validateClaims(source.text,{items},[]);
    assert(accepted.some(r=>r.kind==='semantic' && r.quote==='Our staging service uses Quartz.'));
  });
  it('materializes a verified step and outcome from the source without relying on model transcription', async () => {
    assert.deepEqual(memorySpans(text), [
      'I renewed the staging certificate.',
      'I verified HTTPS in staging.',
    ]);
    const claims = validateClaims(text, await extract(item));
    assert.equal(claims[0].verification, 'I verified HTTPS in staging.');
    assert.equal(claims[0].quote, 'I renewed the staging certificate.');
  });
  it('refuses fabricated spans, foreign identifiers and using a step as its own check', async () => {
    await assert.rejects(extract({ ...item, ownerSpan: 'current_99' }));
    await assert.rejects(extract({ ...item, previousId: 'unknown' }));
    assert.deepEqual(validateClaims(text, await extract({ ...item, verificationSpan: item.ownerSpan })), []);
  });
  it('cannot use a production check as proof of a staging repair', () => {
    const input = 'I renewed the staging certificate. I verified HTTPS in production.';
    const result = validateClaims(input, {
      items: [
        {
          kind: 'procedural',
          state: 'verified',
          quote: 'I renewed the staging certificate.',
          verification: 'I verified HTTPS in production.',
          previousId: null,
        },
      ],
    });
    assert.deepEqual(result, []);
  });
  for (const check of [
    "I haven't verified TLS yet.",
    'I will verify TLS tomorrow.',
    'If the check passes we can deploy.',
    'I could not confirm that it worked.',
    'The staging TLS check did not pass.',
  ]) {
    it('refuses unverified procedure evidence: ' + check, () => {
      const step = 'I renewed the staging certificate.';
      assert.deepEqual(
        validateClaims(step + ' ' + check, {
          items: [
            { kind: 'procedural', state: 'verified', quote: step, verification: check, previousId: null },
          ],
        }),
        [],
      );
    });
  }
  for (const quote of [
    "I haven't completed the backup check.",
    'I will complete the backup check tomorrow.',
    'I was notified that the backup check was due.',
  ]) {
    it('keeps an uncompleted or merely delivered commitment open: ' + quote, () => {
      assert.deepEqual(
        validateClaims(quote, {
          items: [{ kind: 'prospective', state: 'completed', quote, verification: '', previousId: null }],
        }),
        [],
      );
    });
  }
  // The expected state comes from the generated event, independently of what any model proposes.
  for (const environment of ['staging', 'production'])
    for (const asset of ['printer', 'queue', 'router']) {
      it(
        'distinguishes verified, planned, failed and attributed updates for ' + environment + ' ' + asset,
        () => {
          const step = 'I reset the ' + environment + ' ' + asset + '.';
          for (const [status, check] of Object.entries({
            verified: 'I verified a passing diagnostic for the ' + environment + ' ' + asset + '.',
            proposed: 'I will verify the ' + environment + ' ' + asset + ' tomorrow.',
            failed: 'The ' + environment + ' ' + asset + ' still times out.',
            negated: 'I have not verified the ' + environment + ' ' + asset + '.',
          })) {
            const items = validateClaims(step + ' ' + check, {
              items: [
                { kind: 'procedural', state: 'verified', quote: step, verification: check, previousId: null },
              ],
            });
            assert.equal(items.length, status === 'verified' ? 1 : 0);
          }
          for (const quote of [
            'My colleague said the ' + environment + ' ' + asset + ' runs on Azure.',
            'Tomorrow we will replace the ' + environment + ' ' + asset + '.',
          ]) {
            assert.equal(
              validateClaims(quote, {
                items: [{ kind: 'semantic', quote, state: 'reported', verification: '', previousId: null }],
              }).length,
              0,
            );
          }
        },
      );
    }
  for (const quote of ["I won't check the backup logs.", 'If I have time, I will check the backup logs.']) {
    it('does not turn a declined or conditional task into an open commitment: ' + quote, () => {
      assert.equal(
        validateClaims(quote, {
          items: [{ kind: 'prospective', state: 'open', quote, verification: '', previousId: null }],
        }).length,
        0,
      );
    });
  }
});
