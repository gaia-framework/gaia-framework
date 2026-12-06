import { z } from 'zod';
import type { Responses } from 'openai/resources/responses/responses.js';
import { createAIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';
import { normalizePublicWebUrl } from '../../../../../domain/services/web/retrieval/WebCapturePolicy.js';
import { toOpenAIResponsesInputItems } from '../openai/responses/OpenAIResponsesCheckpointCodec.js';

const searchItem = z.object({
  type: z.literal('search_results'),
  results: z.array(
    z.object({
      id: z.number().int().positive(),
      url: z.string(),
    }),
  ),
});

export function perplexityRequest(request: Responses.ResponseCreateParamsNonStreaming, grounded = false) {
  const tools: Responses.Tool[] = request.tools?.filter(tool => tool.type === 'function') ?? [];
  if (grounded) {
    tools.push({ type: 'web_search' });
  }

  const instructions = grounded
    ? [
        request.instructions,
        'Cite web sources inline using bracketed result IDs, one source per bracket, like [1][2].',
      ]
        .filter(Boolean)
        .join('\n')
    : request.instructions;

  const format = request.text?.format;
  const jsonSchema =
    format?.type === 'json_schema'
      ? format
      : format?.type === 'json_object'
        ? { name: 'response', schema: { type: 'object' } }
        : undefined;

  return {
    model: request.model,
    input: request.input,
    instructions,
    store: false,
    ...(tools.length && { tools, tool_choice: request.tool_choice }),
    max_output_tokens: request.max_output_tokens,
    ...(jsonSchema && {
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: jsonSchema.name,
          schema: jsonSchema.schema,
        },
      },
    }),
  };
}

function safeLink(url: string) {
  try {
    return normalizePublicWebUrl(url).replaceAll('<', '%3C').replaceAll('>', '%3E');
  } catch {
    return undefined;
  }
}

// search_results is output-only in the Agent API. Preserve its source references
// as conversation history when a function call needs a follow-up or approval.
export function replayPerplexityOutput(
  output: Responses.ResponseOutputItem[],
): Responses.ResponseInputItem[] {
  return output.flatMap<Responses.ResponseInputItem>(item => {
    if (item.type === 'function_call' || item.type === 'message' || item.type === 'reasoning') {
      return toOpenAIResponsesInputItems([item]);
    }

    const search = searchItem.safeParse(item);
    if (!search.success) return [];

    const sources = search.data.results.flatMap(result => {
      const url = safeLink(result.url);
      return url ? [`[${result.id}] <${url}>`] : [];
    });

    return sources.length
      ? [{ role: 'assistant', content: 'Web search sources:\n' + sources.join('\n') }]
      : [];
  });
}

function citationSuffix(output: Responses.ResponseOutputItem[], part: Responses.ResponseOutputText) {
  const ids = new Set([...part.text.matchAll(/\[(\d+)\](?![(:])/g)].map(match => Number(match[1])));
  const links = new Map<number, string>();

  for (const item of output) {
    const search = searchItem.safeParse(item);
    if (!search.success) continue;

    for (const result of search.data.results) {
      const url = safeLink(result.url);
      if (url && ids.has(result.id)) links.set(result.id, url);
    }
  }

  const sources = [...links].map(([id, url]) => '[' + id + '](<' + url + '>)');
  const known = new Set(links.values());

  for (const annotation of part.annotations ?? []) {
    if (annotation.type !== 'url_citation') continue;
    const url = safeLink(annotation.url);
    if (url && !known.has(url) && !part.text.includes(url)) {
      known.add(url);
      sources.push('<' + url + '>');
    }
  }

  return sources.length ? '\n\nSources: ' + sources.join(' · ') : '';
}

export function withPerplexityCitations(
  output: Responses.ResponseOutputItem[],
): Responses.ResponseOutputItem[] {
  return output.map(item => {
    if (item.type !== 'message') return item;

    const content = item.content.map(part => {
      if (part.type !== 'output_text') return part;

      return { ...part, text: part.text + citationSuffix(output, part) };
    });

    return { ...item, content };
  });
}

export async function* perplexityStream(events: AsyncIterable<Responses.ResponseStreamEvent>) {
  let completed = false;

  for await (const event of events) {
    if (event.type !== 'response.completed') {
      yield event;
      continue;
    }

    completed = true;
    const output = event.response.output;

    for (const [output_index, item] of output.entries()) {
      if (item.type !== 'message') continue;

      for (const [content_index, part] of item.content.entries()) {
        if (part.type !== 'output_text') continue;

        const delta = citationSuffix(output, part);
        if (!delta) continue;

        yield {
          type: 'response.output_text.delta' as const,
          delta,
          content_index,
          output_index,
          item_id: item.id,
          logprobs: [],
          sequence_number: event.sequence_number,
        };
      }
    }

    yield { ...event, response: { ...event.response, output: withPerplexityCitations(output) } };
  }

  if (!completed) throw createAIExecutionFailure('llm_response_incomplete');
}
