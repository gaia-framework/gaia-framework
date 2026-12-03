import { expect } from 'chai';
import { parseHeaderValue } from 'nodemailer/lib/mime-funcs/index.js';
import type { GoogleSendPreview } from '../../../../../shared/integrations/google/GoogleIntegrationService.js';
import { NodemailerGoogleMailComposer } from './NodemailerGoogleMailComposer.js';

describe('NodemailerGoogleMailComposer', () => {
  const composer = new NodemailerGoogleMailComposer();
  const preview: GoogleSendPreview = {
    providerAccountId: 'account',
    senderAccount: { providerAccountId: 'account', email: 'sender@example.com' },
    to: ['first@example.com', 'second@example.com'],
    cc: ['copy@example.com'],
    bcc: ['private@example.com'],
    subject: 'Résumé 報告 ✉ '.repeat(20),
    body: 'Привет, 世界!\nLiteral <b>plain text</b>\nhttps://example.invalid/?token=exact-value\n',
    inReplyTo: '<original@example.com>',
    attachments: [],
    digest: 'approved-digest',
  };

  it('round-trips Unicode subject, plain body, attachment filename and bytes with all approved recipients', async () => {
    const attachment = { name: '報告 résumé.pdf', mimeType: 'application/pdf', bytes: Buffer.from([0, 255, 13, 10, 42]) };

    const raw = (await composer.compose(preview, [attachment], 'run:call')).toString('utf8');

    const root = parsePart(raw);
    const contentType = parseHeaderValue(root.headers['content-type']);
    const parts = root.body.split(`--${contentType.params.boundary}`).slice(1, -1)
      .map(part => parsePart(part.replace(/^\r\n/u, '')));

    expect(decodeWords(root.headers.subject)).to.equal(preview.subject);
    expect(root.headers.from).to.equal(preview.senderAccount.email);
    expect(root.headers.to).to.equal(preview.to.join(', '));
    expect(root.headers.cc).to.equal(preview.cc[0]);
    expect(root.headers.bcc).to.equal(preview.bcc[0]);
    expect(root.headers['in-reply-to']).to.equal(preview.inReplyTo);
    expect(root.headers.references).to.equal(preview.inReplyTo);
    expect(parts).to.have.length(2);
    expect(parts[0].headers['content-type']).to.equal('text/plain; charset=utf-8');
    expect(parts[0].headers['content-transfer-encoding']).to.equal('base64');
    expect(Buffer.from(parts[0].body, 'base64').toString('utf8')).to.equal(preview.body);
    const disposition = parseHeaderValue(parts[1].headers['content-disposition']);

    expect(disposition.value).to.equal('attachment');
    expect(decodeWords(disposition.params.filename)).to.equal(attachment.name);
    expect(parts[1].headers['content-type']).to.contain(attachment.mimeType);
    expect(Buffer.from(parts[1].body, 'base64')).to.deep.equal(attachment.bytes);
    expect(raw.split('\r\n').every(line => line.length <= 998)).to.equal(true);
  });

  it('round-trips an attachment-free plain body and retains a stable invocation Message-ID', async () => {
    const plain = { ...preview, subject: 'Plain message', body: 'Exact plain body\nSecond line', inReplyTo: undefined };

    const first = parsePart((await composer.compose(plain, [], 'run:call')).toString());
    const same = parsePart((await composer.compose(plain, [], 'run:call')).toString());
    const other = parsePart((await composer.compose(plain, [], 'run:another-call')).toString());

    expect(first.headers['content-type']).to.equal('text/plain; charset=utf-8');
    expect(Buffer.from(first.body, 'base64').toString()).to.equal(plain.body);
    expect(first.headers.bcc).to.equal(preview.bcc[0]);
    expect(first.headers['message-id']).to.equal(same.headers['message-id']);
    expect(first.headers['message-id']).not.to.equal(other.headers['message-id']);
  });
});

function parsePart(raw: string): { headers: Record<string, string>; body: string } {
  const separator = raw.indexOf('\r\n\r\n');

  expect(separator).to.be.greaterThan(0);
  const headerText = raw.slice(0, separator).replace(/\r\n[ \t]+/gu, ' ');
  const headers = Object.fromEntries(headerText.split('\r\n').map(line => {
    const colon = line.indexOf(':');

    return [line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()];
  }));

  return { headers, body: raw.slice(separator + 4) };
}

function decodeWords(value: string): string {
  return value.replace(/\?=\s+=\?/gu, '?==?').replace(/=\?utf-8\?([bq])\?([^?]*)\?=/giu, (
    _word,
    encoding: string,
    encoded: string
  ) => {
    if (encoding.toLowerCase() === 'b') {
      return Buffer.from(encoded, 'base64').toString('utf8');
    }

    const bytes = encoded.replace(/_/gu, ' ').replace(/=([a-f0-9]{2})/giu,
      (_escape: string, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));

    return Buffer.from(bytes, 'binary').toString('utf8');
  });
}
