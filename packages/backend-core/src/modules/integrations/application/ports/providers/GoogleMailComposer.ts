import type { GoogleSendPreview } from '../../../../../shared/integrations/google/GoogleIntegrationService.js';

export interface GoogleMailAttachment {
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: Buffer;
}

export interface GoogleMailComposer {
  compose(preview: GoogleSendPreview, attachments: readonly GoogleMailAttachment[], operationKey: string): Promise<Buffer>;
}
