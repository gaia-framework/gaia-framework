import { describe, expect, it } from 'vitest';
import { isCompleteGmailSendPreview } from './gmailSendPreviewPolicy';

const preview = {
  providerAccountId: 'account', digest: 'a'.repeat(64),
  senderAccount: { providerAccountId: 'account', email: 'sender@example.test' },
  to: ['recipient@example.test'], cc: [], bcc: [], subject: '', body: '',
  attachments: [{ downloadId: 'file', name: 'report.txt', mimeType: 'text/plain', size: 2, sha256: 'hash' }],
};

describe('frozen email preview policy', () => {
  it('accepts a complete preview including an intentionally empty subject and body', () => {
    expect(isCompleteGmailSendPreview(preview)).toBe(true);
  });

  it.each(Object.keys(preview))('rejects a missing %s', field => {
    expect(isCompleteGmailSendPreview({ ...preview, [field]: undefined })).toBe(false);
  });

  it.each([
    { senderAccount: { ...preview.senderAccount, providerAccountId: 'different' } },
    { digest: ' ' }, { to: [] }, { cc: [' '] },
    { attachments: [{ ...preview.attachments[0], size: '2' }] },
    { attachments: [{ ...preview.attachments[0], size: -1 }] },
    { attachments: [{ ...preview.attachments[0], size: 1.5 }] },
    { attachments: [{ ...preview.attachments[0], sha256: '' }] },
  ])('rejects malformed identity or attachment metadata: %j', change => {
    expect(isCompleteGmailSendPreview({ ...preview, ...change })).toBe(false);
  });
});
