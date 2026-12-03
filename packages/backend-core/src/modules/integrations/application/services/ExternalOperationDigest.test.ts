import { expect } from 'chai';
import { externalOperationDigest } from './ExternalOperationDigest.js';

describe('External operation digest compatibility', () => {
  it('retains existing email approval hashes across JSON checkpoint storage', () => {
    const preview = {
      providerAccountId: 'fixture', to: ['self@example.test'],
      subject: 'Synthetic', body: 'Approved', attachments: [], optional: undefined,
    };
    const expected = '2756c464af28eb4dee6dcaeb37503f8602766b6e5e005d6b371ea6336d1e3952';

    expect(externalOperationDigest(preview)).to.equal(expected);
    expect(externalOperationDigest(JSON.parse(JSON.stringify(preview)))).to.equal(expected);
    expect(externalOperationDigest({ ...preview, body: 'Changed' })).not.to.equal(expected);
  });

  it('retains distinct existing Google event IDs and Microsoft transaction IDs', () => {
    expect(externalOperationDigest(['google', 'fixture', 'run:call']))
      .to.equal('9ebc5b00f1ea176c0e07a0c160d7eaf1ab23886a1a1383d10cb8c3def2d4d499');
    expect(externalOperationDigest(['fixture', 'run:call']))
      .to.equal('f97a234f43a3d49dcfd576413daaa353d6a2f81c5de301751765aff5d52fcd58');
  });
});
