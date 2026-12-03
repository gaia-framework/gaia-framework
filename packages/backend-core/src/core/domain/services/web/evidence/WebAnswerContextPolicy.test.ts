import { expect } from 'chai';
import type { ToolInvocation } from '../../../models/tools/ToolInvocation.js';
import { buildWebAnswerToolContext, collectUserReferenceUrls } from './WebAnswerContextPolicy.js';

function invocation(value: unknown): ToolInvocation {
  return { id: 'tool', runId: 'run', conversationId: 'conversation', toolId: 'actions', functionName: 'read_result',
    status: 'completed', displayResult: { value }, createdAt: new Date(), updatedAt: new Date() };
}

describe('bounded contextual URL authority', () => {
  const url = `https://example.org/${'a'.repeat(200)}`;

  it('never authorizes a user URL prefix invented by the 24k input cutoff', () => {
    const prefix = 'p'.repeat(23900) + ' ';
    const references = collectUserReferenceUrls([prefix + url]);

    expect([...references]).to.deep.equal([]);
    expect([...references].some(reference => reference !== url && url.startsWith(reference))).to.equal(false);
    expect([...collectUserReferenceUrls([url + '\n' + 'p'.repeat(24000)])]).to.deep.equal([url]);
  });

  it('never authorizes a result URL prefix invented by the 4k prose cutoff', () => {
    const references = buildWebAnswerToolContext([invocation('p'.repeat(3900) + ' ' + url)], new Set()).urls;

    expect([...references]).to.deep.equal([]);
    expect([...references].some(reference => reference !== url && url.startsWith(reference))).to.equal(false);
    expect([...buildWebAnswerToolContext([invocation(url + '\n' + 'p'.repeat(5000))], new Set()).urls]).to.deep.equal([url]);
  });

  it('keeps complete multiline Markdown links and destinations within the input bounds', () => {
    const text = `[source](\n${url}\n)\n\nAnother [page](https://example.net/).`;

    expect([...collectUserReferenceUrls([text])]).to.deep.equal([url, 'https://example.net/']);
    expect([...buildWebAnswerToolContext([invocation(text)], new Set()).urls]).to.deep.equal([url, 'https://example.net/']);
  });

  it('does not invent prefixes for angle destinations with spaces or Unicode destination whitespace at either cutoff', () => {
    for (const destination of [`https://example.org/a ${'b'.repeat(100)}`, `https://example.org/a\u00a0${'b'.repeat(200)}`,
    `https://example.org/a\u2003${'b'.repeat(200)}`]) {
      const link = `[source](<${destination}>)`;

      expect([...collectUserReferenceUrls(['p'.repeat(23955) + ' ' + link])]).to.deep.equal([]);
      expect([...buildWebAnswerToolContext([invocation('p'.repeat(3955) + ' ' + link)], new Set()).urls]).to.deep.equal([]);
      expect([...collectUserReferenceUrls([link])]).to.deep.equal([new URL(destination).toString()]);
    }
  });
});
