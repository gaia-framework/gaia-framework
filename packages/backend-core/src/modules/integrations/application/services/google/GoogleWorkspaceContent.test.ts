import { expect } from 'chai';
import { driveFile, exportDownloadName, exportMimeType, googleMessage, resourceId } from './GoogleWorkspaceContent.js';
import { googleGrantedCapabilities } from '../../../domain/models/GoogleCapabilities.js';

describe('Google Workspace normalized content', () => {
  for (const [mimeType, extension] of [
    ['text/plain', '.txt'],
    ['text/csv', '.csv'],
    ['application/pdf', '.pdf'],
    ['image/png', '.png'],
    ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx'],
    ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'],
    ['application/vnd.openxmlformats-officedocument.presentationml.presentation', '.pptx'],
  ]) {
    it(`names native Workspace ${mimeType} exports without duplicate extensions`, () => {
      const exported = exportMimeType('application/vnd.google-apps.document', mimeType);

      expect(exportDownloadName('Report', exported)).to.equal(`Report${extension}`);
      expect(exportDownloadName(`Report${extension.toUpperCase()}`, exported)).to.equal(`Report${extension.toUpperCase()}`);
      const longName = exportDownloadName('a'.repeat(255), exported);

      expect(longName).to.have.length(255);
      expect(longName.endsWith(extension)).to.equal(true);
    });
  }

  it('preserves ordinary filenames when the source file is not a native Workspace export', () => {
    for (const [name, mimeType] of [['report', 'text/plain'], ['report.PDF', 'application/pdf'], ['archive.bin', 'application/octet-stream']]) {
      expect(exportDownloadName(name, exportMimeType(mimeType))).to.equal(name);
    }
  });

  it('returns bounded excerpts and attachment metadata without raw MIME or provider payloads', () => {
    const message = googleMessage({
      id: 'mail', threadId: 'thread', raw: 'SECRET MIME', payload: {
        mimeType: 'multipart/mixed',
        headers: [{ name: 'Subject', value: 'Report' }, { name: 'X-Private', value: 'private' }], parts: [
          { mimeType: 'text/plain', body: { data: Buffer.from('a'.repeat(50_000)).toString('base64url') } },
          { filename: 'report.pdf', mimeType: 'application/pdf', body: { attachmentId: 'attachment', size: 25 } },
        ]
      }
    });

    expect(message.subject).to.equal('Report');
    expect(message.bodySourceTruncated).to.equal(false);
    expect(String(message.excerpt).length).to.be.at.most(8_000);
    expect(message).not.to.have.property('raw');
    expect(message).not.to.have.property('payload');
    expect(message.attachments).to.deep.equal([{ attachmentId: 'attachment', name: 'report.pdf', mimeType: 'application/pdf', size: 25 }]);
  });

  it('preserves supported opaque attachment IDs beyond the ordinary text metadata limit', () => {
    for (const length of [2049, 4096]) {
      const attachmentId = 'a'.repeat(length);
      const message = googleMessage({
        payload: { body: { attachmentId, size: 5 } },
      });

      expect(message.attachments).to.deep.equal([{
        attachmentId,
        name: 'attachment',
        mimeType: undefined,
        size: 5,
      }]);
    }
  });

  it('explicitly rejects unsupported attachment IDs instead of exposing a truncated identifier', () => {
    const message = { payload: { body: { attachmentId: 'a'.repeat(4097), size: 5 } } };

    expect(() => googleMessage(message)).to.throw('attachment reference exceeds the supported size')
      .with.property('code', 'google_resource_too_large');
  });

  it('preserves supported part IDs and explicitly rejects oversized part references without truncation', () => {
    const partId = 'a'.repeat(256);
    const payload = {
      partId,
      body: { attachmentId: 'attachment', size: 5 },
    };
    const message = googleMessage({ payload });

    expect(message.attachments).to.have.length(1);
    expect((message.attachments as Array<Record<string, unknown>>)[0]).to.have.property('partId', partId);
    expect(() => googleMessage({ payload: { ...payload, partId: `${partId}a` } }))
      .to.throw('message part reference exceeds the supported size')
      .with.property('code', 'google_resource_too_large');
  });

  it('exposes immutable IDs for nested attachment parts without treating attachment contents as the message body', () => {
    const message = googleMessage({
      payload: {
        mimeType: 'multipart/mixed',
        parts: [{
          mimeType: 'multipart/mixed',
          parts: [{
            partId: '1.2',
            filename: 'nested.txt',
            mimeType: 'text/plain',
            body: { attachmentId: 'changing-token', size: 5 },
          }],
        }],
      },
    });

    expect(message.attachments).to.deep.equal([{
      partId: '1.2',
      attachmentId: 'changing-token',
      name: 'nested.txt',
      mimeType: 'text/plain',
      size: 5,
    }]);
    expect(message.excerpt).to.equal('');
  });

  it('rejects resource traversal and supplies only constructed Drive URLs', () => {
    expect(() => resourceId('../other?token=secret')).to.throw('valid Google resource ID');
    expect(driveFile({ id: 'file', webViewLink: 'https://attacker.invalid', exportLinks: { private: 'token' } }))
      .to.include({ webViewLink: 'https://drive.google.com/file/d/file/view' }).and.not.have.property('exportLinks');
    expect(exportMimeType('application/vnd.google-apps.document')).to.equal('text/plain');
    expect(() => exportMimeType('application/vnd.google-apps.folder')).to.throw('supported Google Workspace export format');
  });

  it('never assumes requested scopes were granted', () => {
    expect(googleGrantedCapabilities()).to.deep.equal([]);
    expect(googleGrantedCapabilities(['openid', 'https://www.googleapis.com/auth/gmail.readonly'])).to.deep.equal(['gmail.read']);
  });

  it('distinguishes excerpt completion from a hard-truncated source body', () => {
    const result = googleMessage({
      payload: {
        mimeType: 'text/plain',
        body: { data: Buffer.from('a'.repeat(150_000)).toString('base64url') }
      }
    }, { offset: 127_999, limit: 1000 });

    expect(result).to.include({ excerpt: 'a', totalCharacters: 128_000, truncated: false, bodySourceTruncated: true });
    expect(result).not.to.have.property('nextOffset');
    const multipart = googleMessage({
      payload: {
        mimeType: 'multipart/mixed', parts: [0, 1].map(() => ({
          mimeType: 'text/plain', body: { data: Buffer.from('a'.repeat(80_000)).toString('base64url') },
        }))
      }
    });

    expect(multipart).to.include({ totalCharacters: 128_000, bodySourceTruncated: true });
  });

  for (const external of [false, true]) {
    it(`reads a mixed alternative body without including a named ${external ? 'external' : 'inline'} text attachment`, () => {
      const message = googleMessage({
        payload: {
          mimeType: 'multipart/mixed',
          parts: [
            {
              mimeType: 'multipart/alternative', parts: [
                { mimeType: 'text/plain', body: { data: Buffer.from('Actual message body').toString('base64url') } },
                { mimeType: 'text/html', body: { data: Buffer.from('HTML alternative').toString('base64url') } },
              ]
            },
            {
              mimeType: 'text/plain',
              filename: 'notes.txt',
              headers: [{ name: 'Content-Disposition', value: 'inline; filename="notes.txt"' }],
              body: external ? { attachmentId: 'notes-attachment', size: 20 } : { data: Buffer.from('Private attachment content').toString('base64url') }
            },
          ]
        }
      });

      expect(message).to.include({ excerpt: 'Actual message body', bodySourceTruncated: false });
      expect(String(message.excerpt)).not.to.include('Private attachment').and.not.to.include('HTML alternative');

      if (external) expect(message.attachments).to.deep.equal([
        { attachmentId: 'notes-attachment', name: 'notes.txt', mimeType: 'text/plain', size: 20 },
      ]);
    });
  }

  it('excludes attachment disposition even without a filename and retains non-alternative body parts', () => {
    const message = googleMessage({
      payload: {
        mimeType: 'multipart/mixed', parts: [
          { mimeType: 'text/html', body: { data: Buffer.from('HTML body').toString('base64url') } },
          { mimeType: 'text/plain', body: { data: Buffer.from('Plain body').toString('base64url') } },
          {
            mimeType: 'text/plain', headers: [{ name: 'content-disposition', value: 'ATTACHMENT; size=20' }],
            body: { data: Buffer.from('Not body content').toString('base64url') }
          },
        ]
      }
    });

    expect(message.excerpt).to.equal('HTML body\nPlain body');
    expect(message.bodySourceTruncated).to.equal(false);
  });
});
