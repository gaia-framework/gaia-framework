import 'reflect-metadata';
import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { createHttpHeaders, type HttpClient, type PipelineRequest } from '@azure/core-rest-pipeline';
import { AzureDocumentExtractor } from './AzureDocumentExtractor.js';
import { PDFDocument } from 'pdf-lib';
import { DocumentFailure } from '../../../domain/models/knowledge/KnowledgeDocument.js';

async function pdf(pageCount = 1): Promise<Uint8Array> {
  const document = await PDFDocument.create();

  for (let index = 0; index < pageCount; index++) document.addPage();

  return document.save();
}

describe('Azure document extraction transport', function () {
  // Each PDF preflight starts a new worker, including when the suite runs under coverage.
  this.timeout(15_000);

  const sandbox = sinon.createSandbox();
  const endpoint = 'https://fixture.cognitiveservices.azure.com';
  let config: sinon.SinonStubbedInstance<ConfigService>;

  beforeEach(() => {
    config = sandbox.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('knowledge.extraction.azure.endpoint').returns(endpoint);
    config.getOptionalString.withArgs('knowledge.extraction.azure.apiKey').returns('synthetic-key');
  });

  afterEach(() => sandbox.restore());

  it('uses layout, forwards bytes and requests UTF-16 spans for Unicode page slicing', async () => {
    const requests: PipelineRequest[] = [];
    const text = 'A 🟦 square on page one.';
    const client: HttpClient = {
      sendRequest: async (request) => {
        requests.push(request);
        const post = request.method === 'POST';
        return {
          request,
          status: post ? 202 : 200,
          headers: createHttpHeaders(
            post
              ? {
                  'operation-location': `${endpoint}/documentintelligence/documentModels/prebuilt-layout/analyzeResults/fixture?api-version=2024-11-30`,
                }
              : {},
          ),
          bodyAsText: post
            ? ''
            : JSON.stringify({
                status: 'succeeded',
                analyzeResult: {
                  content: text,
                  pages: [{ pageNumber: 1, spans: [{ offset: 0, length: text.length }] }],
                },
              }),
        };
      },
    };

    const output = await new AzureDocumentExtractor(config, client).extract(
      await pdf(),
      new AbortController().signal,
    );

    expect(output.pages[0].text).to.equal(text);
    expect(requests.filter((request) => request.method === 'POST')).to.have.length(1);
    expect(requests[0].url).to.include('prebuilt-layout:analyze');
    expect(requests[0].url).to.include('stringIndexType=utf16CodeUnit');
    expect(requests[0].headers.get('Ocp-Apim-Subscription-Key')).to.equal('synthetic-key');
  });

  it('does not retry denied creation or expose raw service diagnostics', async () => {
    let attempts = 0;
    const client: HttpClient = {
      sendRequest: async (request) => {
        attempts++;
        return {
          request,
          status: 429,
          headers: createHttpHeaders(),
          bodyAsText: JSON.stringify({ error: { code: 'Quota', message: 'PRIVATE DOCUMENT CONTENT' } }),
        };
      },
    };

    let failure: unknown;
    try {
      await new AzureDocumentExtractor(config, client).extract(
        await pdf(),
        new AbortController().signal,
      );
    } catch (error) {
      failure = error;
    }

    expect(attempts).to.equal(1);
    expect(String(failure)).not.to.include('PRIVATE DOCUMENT CONTENT');
    expect(String(failure)).to.include('Azure rejected');
  });

  it('honors cancellation before contacting Azure', async () => {
    const sendRequest = sandbox.stub().rejects(new Error('Must not execute'));
    const controller = new AbortController();
    controller.abort();

    let failed = false;
    try {
      await new AzureDocumentExtractor(config, { sendRequest }).extract(new Uint8Array(), controller.signal);
    } catch {
      failed = true;
    }

    expect(failed).to.equal(true);
    expect(sendRequest.called).to.equal(false);
  });

  for (const returnedPages of [[1, 2], [1, 2, 2, 4], [1, 2, 4, 5], [2, 1, 3, 4]]) {
    it(`rejects incomplete or invalid page coverage: ${returnedPages.join(', ')}`, async () => {
      const client = completedClient(returnedPages);
      let failure: unknown;

      try {
        await new AzureDocumentExtractor(config, client).extract(await pdf(4), new AbortController().signal);
      } catch (error) {
        failure = error;
      }

      expect(failure).to.be.instanceOf(DocumentFailure);
      expect((failure as DocumentFailure).code).to.equal('document_incomplete_extraction');
    });
  }

  it('accepts a complete page set including intentional blank pages', async () => {
    const result = await new AzureDocumentExtractor(config, completedClient([1, 2, 3, 4])).extract(
      await pdf(4),
      new AbortController().signal,
    );

    expect(result.pages.map((page) => page.pageNumber)).to.deep.equal([1, 2, 3, 4]);
    expect(result.pages.every((page) => page.text === '')).to.equal(true);
  });

  it('rejects unreadable PDFs before submitting a paid analysis', async () => {
    const sendRequest = sandbox.stub().rejects(new Error('Must not execute'));
    let failure: unknown;

    try {
      await new AzureDocumentExtractor(config, { sendRequest }).extract(
        Buffer.from('%PDF-broken'),
        new AbortController().signal,
      );
    } catch (error) {
      failure = error;
    }

    expect((failure as DocumentFailure).code).to.equal('document_invalid_pdf');
    expect(sendRequest.called).to.equal(false);
  });

  it('applies the source page limit before contacting Azure', async () => {
    const sendRequest = sandbox.stub().rejects(new Error('Must not execute'));
    let failure: unknown;

    try {
      await new AzureDocumentExtractor(config, { sendRequest }).extract(
        await pdf(501),
        new AbortController().signal,
      );
    } catch (error) {
      failure = error;
    }

    expect((failure as DocumentFailure).code).to.equal('document_too_many_pages');
    expect(sendRequest.called).to.equal(false);
  });

  it('cancels the PDF preflight without starting an analysis', async () => {
    const sendRequest = sandbox.stub().rejects(new Error('Must not execute'));
    const controller = new AbortController();
    const bytes = await pdf();
    const pending = new AzureDocumentExtractor(config, { sendRequest }).extract(bytes, controller.signal);

    controller.abort();

    let failure: unknown;
    try {
      await pending;
    } catch (error) {
      failure = error;
    }

    expect((failure as DocumentFailure).code).to.equal('document_cancelled');
    expect(sendRequest.called).to.equal(false);
  });

  it('classifies oversized completed text as terminal rather than suggesting another paid analysis', async () => {
    const client = completedClient([1], 'x'.repeat(1_000_001));
    const sendRequest = sandbox.spy(client, 'sendRequest');
    let failure: unknown;

    try {
      await new AzureDocumentExtractor(config, client).extract(await pdf(), new AbortController().signal);
    } catch (error) {
      failure = error;
    }

    expect((failure as DocumentFailure).code).to.equal('document_too_much_text');
    expect(sendRequest.getCalls().filter((call) => call.args[0].method === 'POST')).to.have.length(1);
  });

  it('preserves extraction at the exact Azure text ceiling', async () => {
    const text = 'x'.repeat(1_000_000);
    const result = await new AzureDocumentExtractor(config, completedClient([1], text)).extract(
      await pdf(),
      new AbortController().signal,
    );

    expect(result.pages[0].text).to.equal(text);
  });

  function completedClient(pageNumbers: number[], content = ''): HttpClient {
    return {
      sendRequest: async (request) => ({
        request,
        status: request.method === 'POST' ? 202 : 200,
        headers: createHttpHeaders({
          'operation-location': `${endpoint}/documentintelligence/documentModels/prebuilt-layout/analyzeResults/fixture?api-version=2024-11-30`,
        }),
        bodyAsText:
          request.method === 'POST'
            ? ''
            : JSON.stringify({
                status: 'succeeded',
                analyzeResult: {
                  content,
                  pages: pageNumbers.map((pageNumber) => ({
                    pageNumber,
                    spans: [{ offset: 0, length: content.length }],
                  })),
                },
              }),
      }),
    };
  }
});
