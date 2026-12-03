import { expect } from 'chai';
import { readDatabaseTimestamp } from './DatabaseTimestamp.js';

describe('database timestamp mapping', () => {
  const iso = '2026-09-08T00:16:18.953Z';

  it('preserves PostgreSQL Date-valued timestamps without mutating driver rows', () => {
    const timestamp = new Date(iso);
    const mapped = readDatabaseTimestamp(timestamp);
    expect(mapped).not.to.equal(timestamp);
    expect(mapped.toISOString()).to.equal(iso);
    expect(timestamp.toISOString()).to.equal(iso);
  });

  it('converts SQLite epoch milliseconds to an ISO-serializable Date', () => {
    expect(JSON.stringify(readDatabaseTimestamp(Date.parse(iso)))).to.equal(JSON.stringify(iso));
    expect(readDatabaseTimestamp(0).toISOString()).to.equal('1970-01-01T00:00:00.000Z');
  });

  it('interprets SQLite default timestamp text as UTC', () => {
    expect(readDatabaseTimestamp('2026-09-08 00:16:18').toISOString()).to.equal('2026-09-08T00:16:18.000Z');
    expect(readDatabaseTimestamp('2026-09-08 00:16:18.953').toISOString()).to.equal(iso);
  });

  it('preserves ISO strings and explicit timezone offsets', () => {
    expect(readDatabaseTimestamp(iso).toISOString()).to.equal(iso);
    expect(readDatabaseTimestamp('2026-09-07T20:16:18.953-04:00').toISOString()).to.equal(iso);
  });
});
