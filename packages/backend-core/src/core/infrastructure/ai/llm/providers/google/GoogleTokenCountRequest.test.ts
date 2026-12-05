import assert from 'node:assert/strict';
import { GoogleGenAI, type Content, type Tool } from '@google/genai';
import { buildGoogleTokenCountRequest } from './GoogleTokenCountRequest.js';

describe('Google full request token counting', () => {
  it('uses the installed SDK transport with the same instructions, tools, media and schema as generation', async () => {
    const requests: { url: string; body: Record<string, unknown> }[] = [];
    const transport: typeof fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const body = typeof init?.body === 'string' ? init.body : await (input as Request).text();
      requests.push({ url, body: JSON.parse(body) as Record<string, unknown> });

      return new Response(JSON.stringify(url.endsWith(':countTokens') ? { totalTokens: 123 } : { candidates: [] }), {
        headers: { 'Content-Type': 'application/json' },
      });
    };
    const client = new GoogleGenAI({ apiKey: 'test-key', httpOptions: { fetch: transport } });
    const contents: Content[] = [
      { role: 'user', parts: [
        { text: 'Inspect the retained image and document.' },
        { inlineData: { mimeType: 'image/png', data: 'aW1hZ2U=' } },
        { fileData: { mimeType: 'application/pdf', fileUri: 'https://example.test/document.pdf' } },
      ] },
      { role: 'model', parts: [
        { thought: true, text: 'Historical thinking', thoughtSignature: 'signed-content' },
        { functionCall: { id: 'call-1', name: 'lookup', args: { original_path: '/workspace/app.ts' } } },
      ] },
      { role: 'user', parts: [{ functionResponse: { id: 'call-1', name: 'lookup', response: { result: 'Found' } } }] },
    ];
    const tools: Tool[] = [{ functionDeclarations: [{ name: 'lookup', description: 'Read a resource',
      parametersJsonSchema: { type: 'object', properties: { original_path: { type: 'string' } } },
    }] }];
    const responseJsonSchema = { type: 'object', properties: { completed_work: { type: 'string' } } };
    const instructions = 'Preserve exact paths and evidence.';

    await client.models.generateContent({ model: 'gemini-3.5-flash', contents, config: {
      systemInstruction: instructions, tools, responseMimeType: 'application/json', responseJsonSchema,
    } });
    const count = await client.models.countTokens(buildGoogleTokenCountRequest('gemini-3.5-flash', contents, {
      instructions, tools, responseJsonSchema,
    }));

    assert.equal(count.totalTokens, 123);
    assert.match(requests[1].url, /\/models\/gemini-3\.5-flash:countTokens$/);
    assert.deepEqual(Object.keys(requests[1].body), ['generateContentRequest']);
    assert.deepEqual(requests[1].body.generateContentRequest, {
      model: 'models/gemini-3.5-flash',
      contents: requests[0].body.contents,
      systemInstruction: requests[0].body.systemInstruction,
      tools: requests[0].body.tools,
      generationConfig: requests[0].body.generationConfig,
    });
    assert.deepEqual((requests[1].body.generateContentRequest as { contents: Content[] }).contents, contents);
  });

  it('sends Vertex token counts with the full native envelope', async () => {
    const requests: Record<string, unknown>[] = [];
    const transport: typeof fetch = async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)));
      return Response.json({ totalTokens: 37 });
    };
    const client = new GoogleGenAI({ enterprise: true, apiKey: 'test-key', httpOptions: { fetch: transport } });
    const schema = { type: 'object', properties: { label: { type: 'string' } } };
    const contents: Content[] = [{ role: 'user', parts: [{ text: 'What is shown?' }] }];
    const tools = [{ functionDeclarations: [{ name: 'inspect' }] }];

    await client.models.countTokens(buildGoogleTokenCountRequest('gemini-3.5-flash-lite', contents, {
      instructions: 'Describe the clip.', tools, responseJsonSchema: schema,
    }, undefined, 'vertex'));

    assert.deepEqual(requests[0], {
      contents, systemInstruction: { role: 'user', parts: [{ text: 'Describe the clip.' }] },
      tools, generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema },
    });
  });

  it('propagates cancellation and keeps summaries free of tool definitions', () => {
    const controller = new AbortController();
    const request = buildGoogleTokenCountRequest('models/gemini-3.5-flash', [
      { role: 'user', parts: [{ text: 'Summarize history' }] },
    ], { instructions: 'Summary instructions', tools: [] }, controller.signal);

    controller.abort();

    assert(request.config?.abortSignal);
    assert.equal(request.config?.abortSignal, controller.signal);
    assert.equal(request.config.abortSignal.aborted, true);
    const envelope = request.config.httpOptions?.extraBody?.generateContentRequest as Record<string, unknown>;
    assert.equal(envelope.model, 'models/gemini-3.5-flash');
    assert.equal(envelope.tools, undefined);
  });
});
