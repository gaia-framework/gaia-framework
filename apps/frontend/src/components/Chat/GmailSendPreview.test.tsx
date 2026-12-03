import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import GmailSendPreview from './GmailSendPreview';

describe('GmailSendPreview', () => {
  it('shows the complete frozen email, including all recipients and attachment metadata', () => {
    const body = 'First paragraph.\n\nSecond paragraph <script>untrusted</script>.';
    const { container } = render(<GmailSendPreview value={{
      providerAccountId: 'account', digest: 'a'.repeat(64),
      senderAccount: { providerAccountId: 'account', email: 'sender@example.com' },
      to: ['one@example.com', 'two@example.com'],
      cc: ['cc@example.com'],
      bcc: ['bcc@example.com'],
      subject: 'Review this email',
      body,
      threadId: 'thread-1',
      inReplyTo: '<original@example.com>',
      attachments: [{ downloadId: 'file-1', name: 'report.txt', mimeType: 'text/plain', size: 123, sha256: 'hash' }],
    }} />);

    for (const value of ['sender@example.com', 'one@example.com, two@example.com', 'cc@example.com', 'bcc@example.com', 'Review this email']) {
      expect(screen.getByText(value)).toBeVisible();
    }

    expect(screen.getByText(/First paragraph/).textContent).toBe(body);
    expect(screen.getByText(/report.txt/)).toHaveTextContent('text/plain (123 bytes)');
    expect(container.querySelector('script')).toBeNull();
    expect(screen.getByText('thread-1')).toBeVisible();
    expect(screen.getByText('<original@example.com>')).toBeVisible();
  });

  it('does not present an incomplete object as an approvable email preview', () => {
    render(<GmailSendPreview value={{ body: 'partial' }} />);

    expect(screen.getByRole('alert')).toHaveTextContent('preview is unavailable');
    expect(screen.queryByText('Confirm this exact email.')).not.toBeInTheDocument();
  });

  it('reports missing preview data instead of presenting an empty valid email', () => {
    render(<GmailSendPreview value={undefined} />);

    expect(screen.getByRole('alert')).toHaveTextContent('Deny this request');
  });
});
