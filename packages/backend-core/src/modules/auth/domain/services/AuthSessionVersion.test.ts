import { expect } from 'chai';
import { hasCurrentAuthSessionVersion, resolveAuthSessionVersion } from './AuthSessionVersion.js';

describe('AuthSessionVersion', () => {
  it('accepts legacy missing claims only for version-zero users', () => {
    expect(resolveAuthSessionVersion(undefined)).to.equal(0);
    expect(hasCurrentAuthSessionVersion(undefined, 0)).to.equal(true);
    expect(hasCurrentAuthSessionVersion(undefined, 1)).to.equal(false);
  });

  it('requires an exact nonnegative safe integer version', () => {
    expect(hasCurrentAuthSessionVersion(3, 3)).to.equal(true);
    expect(hasCurrentAuthSessionVersion(2, 3)).to.equal(false);
    expect(hasCurrentAuthSessionVersion(-1, 0)).to.equal(false);
    expect(hasCurrentAuthSessionVersion(1.5, 1)).to.equal(false);
    expect(hasCurrentAuthSessionVersion('1', 1)).to.equal(false);
  });
});
