import DocumentIntelligence, {
  getLongRunningPoller,
  isUnexpected,
} from '@azure-rest/ai-document-intelligence';
import { z } from 'zod';
import { DefaultAzureCredential } from '@azure/identity';
import { ConfigService } from '@gaia-framework/config';
import { inject, injectable, unmanaged } from 'inversify';
import type { HttpClient } from '@azure/core-rest-pipeline';
import type { DocumentExtractor } from '../../../domain/ports/services/knowledge/DocumentExtractor.js';
import {
  DOCUMENT_MAX_CHARACTERS,
  DocumentFailure,
  type ExtractedDocument,
} from '../../../domain/models/knowledge/KnowledgeDocument.js';
import CoreTypes from '../../di/types.js';
import { readPdfInWorker } from './PdfDocumentReader.js';

const resultSchema = z.object({
  status: z.literal('succeeded'),
  analyzeResult: z.object({
    content: z.string().max(DOCUMENT_MAX_CHARACTERS),
    pages: z
      .array(
        z.object({
          pageNumber: z.number().int().positive(),
          spans: z.array(
            z.object({ offset: z.number().int().nonnegative(), length: z.number().int().nonnegative() }),
          ),
        }),
      )
      .min(1)
      .max(500),
  }),
});

function parseDocumentResult(body: unknown): z.infer<typeof resultSchema> {
  const parsed = resultSchema.safeParse(body);
  if (parsed.success) return parsed.data;

  const oversizedText = parsed.error.issues.some(
    (issue) => issue.code === 'too_big' && issue.path.join('.') === 'analyzeResult.content',
  );
  if (oversizedText) {
    throw new DocumentFailure('document_too_much_text', 'Split this document into smaller files.');
  }

  throw new DocumentFailure('document_provider_output', 'Azure did not return a completed document.', 502);
}

@injectable()
export class AzureDocumentExtractor implements DocumentExtractor {
  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @unmanaged() private readonly httpClient?: HttpClient,
  ) {}

  async extract(bytes: Uint8Array, signal: AbortSignal): Promise<ExtractedDocument> {
    signal.throwIfAborted();
    const endpoint = this.config.getOptionalString('knowledge.extraction.azure.endpoint');
    if (!endpoint)
      throw new DocumentFailure(
        'document_configuration',
        'Azure document extraction is not configured.',
        503,
      );

    // Count the original in the same bounded worker used locally, without requiring a text layer.
    const { pageCount } = await readPdfInWorker(bytes, signal, 'pageCount');
    signal.throwIfAborted();

    const key = this.config.getOptionalString('knowledge.extraction.azure.apiKey');
    const client = DocumentIntelligence(endpoint, key ? { key } : new DefaultAzureCredential(), {
      retryOptions: { maxRetries: 0 },
      httpClient: this.httpClient,
    });

    try {
      const response = await client.path('/documentModels/{modelId}:analyze', 'prebuilt-layout').post({
        contentType: 'application/octet-stream',
        body: bytes,
        abortSignal: signal,
        queryParameters: { stringIndexType: 'utf16CodeUnit' },
      });
      if (isUnexpected(response))
        throw new DocumentFailure('document_provider_rejected', 'Azure rejected document processing.', 502);

      const poller = getLongRunningPoller(client, response, { intervalInMs: 1500 });
      const result = await poller.pollUntilDone({ abortSignal: signal });
      if (isUnexpected(result)) {
        throw new DocumentFailure(
          'document_provider_output',
          'Azure did not return a completed document.',
          502,
        );
      }

      const output = parseDocumentResult(result.body).analyzeResult;
      if (
        output.pages.length !== pageCount ||
        output.pages.some((page, index) => page.pageNumber !== index + 1)
      ) {
        throw new DocumentFailure(
          'document_incomplete_extraction',
          'Azure did not return every PDF page. Check service limits or split the document.',
          502,
        );
      }

      return {
        pages: output.pages.map((page) => ({
          pageNumber: page.pageNumber,
          text: page.spans
            .map((span) => {
              if (span.offset + span.length > output.content.length)
                throw new DocumentFailure('document_provider_output', 'Invalid page bounds.', 502);
              return output.content.slice(span.offset, span.offset + span.length);
            })
            .join('\n'),
        })),
      };
    } catch (error) {
      if (signal.aborted)
        throw new DocumentFailure(
          'document_timeout',
          'Document processing was interrupted; retry explicitly.',
          504,
        );
      if (error instanceof DocumentFailure) throw error;

      // Raw SDK errors may contain document content or account details.
      throw new DocumentFailure(
        'document_provider_failed',
        'Azure processing failed; check access and retry explicitly.',
        502,
      );
    }
  }
}
