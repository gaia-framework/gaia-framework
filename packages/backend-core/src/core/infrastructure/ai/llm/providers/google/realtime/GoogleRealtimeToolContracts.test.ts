import { expect } from 'chai';
import { GoogleRealtimeToolContracts } from './GoogleRealtimeToolContracts.js';

describe('GoogleRealtimeToolContracts', () => {
  for (const dialect of ['2019-09', '2020-12']) {
    it(`honors MCP schemas using draft ${dialect}, including unevaluated properties`, () => {
      const parameters = {
        $schema: `https://json-schema.org/draft/${dialect}/schema`,
        type: 'object' as const,
        properties: { query: { type: 'string', pattern: '^[a-z]+$' } },
        required: ['query'],
        unevaluatedProperties: false,
      };
      const contracts = new GoogleRealtimeToolContracts([{ name: 'search', description: 'Search', parameters }]);

      expect(contracts.error('search', { query: 'weather' })).to.be.undefined;
      expect(contracts.error('search', { query: 'weather', unexpected: 1 })).to.include('Invalid tool arguments');
      expect(contracts.error('search', { query: 2 })).to.include('Invalid tool arguments');
    });
  }

  it('accepts additional properties when allowed and never fills defaults or coerces values', () => {
    const parameters = {
      type: 'object' as const,
      properties: { count: { type: 'number', default: 3 } },
    };
    const contracts = new GoogleRealtimeToolContracts([{ name: 'update', description: 'Update', parameters }]);

    const supplied = { label: 'test' };
    expect(contracts.error('update', supplied)).to.be.undefined;
    expect(supplied).to.deep.equal({ label: 'test' });
    expect(contracts.error('update', { count: '3' })).to.include('Invalid tool arguments');
    expect(contracts.error('update', [])).to.include('must be an object');
  });
});
