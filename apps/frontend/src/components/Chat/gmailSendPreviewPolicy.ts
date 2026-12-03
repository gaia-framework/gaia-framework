const isRecord = (value: unknown): value is Record<string, unknown> => (
  !!value && typeof value === 'object' && !Array.isArray(value)
);

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

const addresses = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);

const completeAttachment = (value: unknown): boolean => isRecord(value)
  && ['downloadId', 'name', 'mimeType', 'sha256'].every(field => isText(value[field]))
  && typeof value.size === 'number' && Number.isSafeInteger(value.size) && value.size >= 0;

export function isCompleteGmailSendPreview(preview: unknown): preview is Record<string, unknown> {
  if (!isRecord(preview)) return false;

  const sender = preview.senderAccount;

  return isRecord(sender) && isText(sender.email) && isText(preview.providerAccountId)
    && sender.providerAccountId === preview.providerAccountId
    && typeof preview.digest === 'string' && /^[a-f0-9]{64}$/u.test(preview.digest)
    && addresses(preview.to) && preview.to.length > 0
    && addresses(preview.cc) && addresses(preview.bcc)
    && typeof preview.subject === 'string' && typeof preview.body === 'string'
    && Array.isArray(preview.attachments) && preview.attachments.every(completeAttachment);
}
