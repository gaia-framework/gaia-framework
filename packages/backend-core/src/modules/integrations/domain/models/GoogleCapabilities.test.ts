import { expect } from 'chai';
import { googleGrantedCapabilities, googleScopesForCapabilities } from './GoogleCapabilities.js';

describe('Google Calendar capability scope bundles', () => {
  const prefix = 'https://www.googleapis.com/auth/';
  const list = `${prefix}calendar.calendarlist.readonly`;
  const freeBusy = `${prefix}calendar.events.freebusy`;
  const read = `${prefix}calendar.events.readonly`;
  const write = `${prefix}calendar.events`;

  it('requests narrow read and write composites and removes redundant event read consent', () => {
    expect(googleScopesForCapabilities(['calendar.read'])).to.deep.equal([list, read, freeBusy]);
    expect(googleScopesForCapabilities(['calendar.write'])).to.deep.equal([list, write]);
    expect(googleScopesForCapabilities(['calendar.read', 'calendar.write'])).to.have.members([list, write, freeBusy]);
  });

  it('requires every read authority and accepts write event authority without widening enabled policy', () => {
    expect(googleGrantedCapabilities([list, read, freeBusy])).to.deep.equal(['calendar.read']);
    expect(googleGrantedCapabilities([list, write])).to.deep.equal(['calendar.write']);
    expect(googleGrantedCapabilities([list, write, freeBusy])).to.deep.equal(['calendar.read', 'calendar.write']);
    expect(googleGrantedCapabilities([write])).to.deep.equal([]);
    expect(googleGrantedCapabilities([list, read])).to.deep.equal([]);
    expect(googleGrantedCapabilities([read, freeBusy])).to.deep.equal([]);
    expect(googleGrantedCapabilities([`${prefix}calendar.readonly`])).to.deep.equal(['calendar.read']);
  });
});
