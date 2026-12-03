import { expect } from 'chai';
import {
  OwnerCommandInputError,
  ownerCommandErrorMessage,
  ownerCommandExitCode,
  parseOwnerCommandArguments,
} from '../src/commands/owner-command-input.js';

describe('offline owner command input', () => {
  it('parses the supported automation options', () => {
    expect(parseOwnerCommandArguments([
      '--email', 'owner@example.com',
      '--password-stdin',
      '--confirm', 'RESET_OWNER_PASSWORD',
    ], 'owner password reset')).to.deep.equal({
      email: 'owner@example.com',
      passwordStdin: true,
      confirmation: 'RESET_OWNER_PASSWORD',
    });
  });

  it('rejects duplicate, missing, unknown, and direct password arguments', () => {
    expect(() => parseOwnerCommandArguments(['--email', 'a', '--email', 'b'], 'reset')).to.throw('Duplicate');
    expect(() => parseOwnerCommandArguments(['--email'], 'reset')).to.throw('requires a value');
    expect(() => parseOwnerCommandArguments(['--url', 'https://example.com'], 'reset')).to.throw('Unknown');
    expect(() => parseOwnerCommandArguments(['--password', 'secret'], 'reset')).to.throw('never accepted');
    expect(() => parseOwnerCommandArguments(['--password=secret'], 'reset')).to.throw('never accepted');
  });

  it('uses stable input, precondition, conflict, and unexpected exit codes', () => {
    expect(ownerCommandExitCode(new OwnerCommandInputError('bad input'))).to.equal(2);
    expect(ownerCommandExitCode(Object.assign(new Error('precondition'), { name: 'OwnerBootstrapError' }))).to.equal(3);
    expect(ownerCommandExitCode(Object.assign(new Error('conflict'), { name: 'OwnerBootstrapConcurrencyError' }))).to.equal(4);
    expect(ownerCommandExitCode(new Error('concurrent is only text'))).to.equal(1);
    expect(ownerCommandExitCode(new Error('unexpected'))).to.equal(1);
  });

  it('sanitizes unexpected failures while preserving known operator errors', () => {
    expect(ownerCommandErrorMessage(new OwnerCommandInputError('Known input problem')))
      .to.equal('Known input problem');
    const expected = Object.assign(new Error('Known owner precondition'), { name: 'OwnerBootstrapError' });
    expect(ownerCommandErrorMessage(expected)).to.equal('Known owner precondition');
    expect(ownerCommandErrorMessage(new Error('password=secret host=database.internal')))
      .to.equal('Unexpected failure. Review sanitized backend logs and database connectivity.');
  });
});
