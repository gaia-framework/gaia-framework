import { expect } from 'chai';
import { createCipheriv, randomBytes } from 'node:crypto';
import { encrypt, decrypt } from './crypto.js';

describe('AES-GCM envelopes', () => {
  const key = Buffer.alloc(32, 7);

  it('reads existing envelopes generated with the default full-length tag', () => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const content = Buffer.concat([cipher.update('legacy 🌍', 'utf8'), cipher.final()]);
    expect(decrypt({ iv: iv.toString('hex'), content: content.toString('hex'), tag: cipher.getAuthTag().toString('hex') }, key))
      .to.equal('legacy 🌍');
    expect(decrypt(encrypt('', key), key)).to.equal('');
  });

  for (const length of [4, 8, 12, 13, 14, 15]) {
    it(`rejects a shortened ${length}-byte authentication tag`, () => {
      const envelope = encrypt('protected content', key);
      expect(() => decrypt({ ...envelope, tag: envelope.tag.slice(0, length * 2) }, key)).to.throw(TypeError);
    });
  }
});
