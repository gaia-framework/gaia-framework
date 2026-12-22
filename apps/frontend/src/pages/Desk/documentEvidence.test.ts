import { webcrypto } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DeskItem } from '@gaia-framework/core-sdk';
import { documentEvidence, matchesAttachment, verifiedDownload } from './documentEvidence';

const hash = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const line = 'Report.txt · 3 bytes · SHA-256 ' + hash;
const document: DeskItem = {
  id: 'file', revision: 1, status: 'completed', digest: 'b'.repeat(64),
  createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString(),
  input: { kind: 'document', provider: 'local', title: 'Report', format: 'text', body: 'abc' },
  details: ['Private to your GAIA account', line],
};

describe('Desk file integrity', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('verifies length and content before allowing a download', async () => {
    vi.stubGlobal('crypto', webcrypto);
    const file = await verifiedDownload(document, new Response('abc'));
    expect(file.size).toBe(3);
    await expect(verifiedDownload(document, new Response('ab'))).rejects.toThrow('Incomplete');
    await expect(verifiedDownload(document, new Response('abd'))).rejects.toThrow('changed');
    await expect(verifiedDownload(document, new Response('abc', { status: 409 }))).rejects.toThrow('Missing');
  });

  it('will not treat a hash in untrusted text as the reviewed file', () => {
    expect(documentEvidence({ ...document, details: ['Private', 'No metadata', line] })).toBeUndefined();
    expect(documentEvidence({ ...document, details: ['Private', line.slice(0, -1)] })).toBeUndefined();
    expect(documentEvidence({ ...document, details: ['Private', 'a · SHA-256 ' + hash] })).toBeUndefined();
  });

  it('matches the exact saved private file before approving a mail attachment', () => {
    const mail: DeskItem = {
      ...document, id: 'send', status: 'pending', details: ['Selected contacts', line, 'Mailbox'],
      input: {
        kind: 'send', provider: 'google', providerAccountId: 'work', title: 'Report', attachmentId: 'file',
        recipientSources: [{ provider: 'local', email: 'test@example.org', id: 'selected', version: 'one' }],
      },
    };
    expect(matchesAttachment(mail, document)).toBe(true);
    const draft: DeskItem = {
      ...mail, input: { ...mail.input, provider: 'local', kind: 'draft', providerAccountId: undefined },
      details: ['Private to your GAIA account', 'Selected contacts', line],
    };
    expect(matchesAttachment(draft, document)).toBe(true);
    expect(matchesAttachment(mail, { ...document, id: 'another' })).toBe(false);
    expect(matchesAttachment(mail, { ...document, status: 'cancelled' })).toBe(false);
    expect(matchesAttachment(mail, { ...document, details: ['Private', line.replace('Report', 'Note')] })).toBe(false);
  });
});
