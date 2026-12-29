import { isCompleteGmailSendPreview } from './gmailSendPreviewPolicy';

const isRecord = (value: unknown): value is Record<string, unknown> => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
);

const text = (value: unknown): string => typeof value === 'string' ? value : '';
const recipients = (value: unknown): string => (
  Array.isArray(value) ? value.map(text).filter(Boolean).join(', ') : text(value)
);

export default function GmailSendPreview({ value }: Readonly<{ value: unknown }>) {
  if (!isCompleteGmailSendPreview(value)) {
    return <p role="alert">The email preview is unavailable. Deny this request and start a new send.</p>;
  }

  const sender = isRecord(value.senderAccount) ? value.senderAccount : {};
  const attachments = Array.isArray(value.attachments) ? value.attachments.filter(isRecord) : [];
  const fields = [
    ['From', text(sender.email)],
    ['To', recipients(value.to)],
    ['Cc', recipients(value.cc) || 'None'],
    ['Bcc', recipients(value.bcc) || 'None'],
    ['Subject', text(value.subject)],
    ...(typeof value.threadId === 'string' ? [['Reply thread', value.threadId]] : []),
    ...(typeof value.inReplyTo === 'string' ? [['In reply to', value.inReplyTo]] : []),
    ...(typeof value.replyToMessageId === 'string' ? [['Reply to message', value.replyToMessageId]] : []),
  ];

  return (
    <section className="approval-message__arguments" aria-label="Email to send">
      <p>Confirm this exact email. Changing its sender or content requires a new approval.</p>
      <dl>
        {fields.map(([label, content]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd className="text-break">{content}</dd>
          </div>
        ))}
        <dt>Body</dt>
        <dd style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{text(value.body)}</dd>
        <dt>Attachments</dt>
        <dd>
          {attachments.length === 0 ? 'None' : (
            <ul>
              {attachments.map((attachment, index) => (
                <li className="text-break" key={`${text(attachment.downloadId)}-${index}`}>
                  {text(attachment.name)} — {text(attachment.mimeType)}
                  {typeof attachment.size === 'number' && ` (${attachment.size.toLocaleString()} bytes)`}
                </li>
              ))}
            </ul>
          )}
        </dd>
      </dl>
    </section>
  );
}
