import { expect } from 'chai';
import { validateOwnerPassword } from './OwnerPasswordPolicy.js';

describe('OwnerPasswordPolicy', () => {
  it('preserves valid password whitespace', () => {
    const password = '  long owner password  ';
    expect(validateOwnerPassword(password)).to.equal(password);
  });

  it('rejects short, control-bearing, and bcrypt-truncated passwords', () => {
    expect(() => validateOwnerPassword('too-short')).to.throw('12 or more');
    expect(() => validateOwnerPassword('valid-length\u0000password')).to.throw('control');
    expect(() => validateOwnerPassword('é'.repeat(37))).to.throw('72 UTF-8 bytes');
  });
});
