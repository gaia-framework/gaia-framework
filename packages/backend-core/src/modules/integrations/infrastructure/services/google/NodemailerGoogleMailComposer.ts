import { createHash } from 'node:crypto';
import { injectable } from 'inversify';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import type { GoogleMailAttachment, GoogleMailComposer } from '../../../application/ports/providers/GoogleMailComposer.js';
import type { GoogleSendPreview } from '../../../../../shared/integrations/google/GoogleIntegrationService.js';

@injectable()
export class NodemailerGoogleMailComposer implements GoogleMailComposer {
  async compose(
    preview: GoogleSendPreview,
    attachments: readonly GoogleMailAttachment[],
    operationKey: string
  ): Promise<Buffer> {
    const messageId = createHash('sha256').update(operationKey).digest('hex');
    const message = new MailComposer({
      from: preview.senderAccount.email,
      to: preview.to,
      cc: preview.cc,
      bcc: preview.bcc,
      subject: preview.subject,
      text: preview.body,
      messageId: `<${messageId}@gaia.invalid>`,
      ...(preview.inReplyTo ? { inReplyTo: preview.inReplyTo, references: [preview.inReplyTo] } : {}),
      attachments: attachments.map(attachment => ({
        filename: attachment.name,
        contentType: attachment.mimeType,
        content: attachment.bytes,
        contentDisposition: 'attachment',
      })),
      encoding: 'base64',
      textEncoding: 'B',
      disableFileAccess: true,
      disableUrlAccess: true,
    }).compile();
    // Gmail derives recipients from the raw RFC 822 message, including Bcc.
    message.keepBcc = true;

    return message.build();
  }
}
