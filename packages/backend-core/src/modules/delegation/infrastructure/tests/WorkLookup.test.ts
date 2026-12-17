import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Activity } from '../../../activity/application/Activity.js';
import { WorkLookup } from '../../../activity/application/WorkLookup.js';
import { ContextStore } from '../persistence/ContextStore.js';
import { ContinuityStore } from '../persistence/ContinuityStore.js';
import { decision, epoch, fixture, worker } from './recovery/Worker.test.fixture.js';

describe('Scoped conversation follow-ups', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  let now = epoch;
  const clock = () => now;
  const call = { conversationId: randomUUID() };
  function setup(offline = false) {
    const app = worker(f.db, clock);
    const lookup = new WorkLookup(
      new Activity(app, {}),
      {
        async *interactive() {
          yield [];
        },
      },
      new ContinuityStore(f.db),
      {
        briefingItems: async () => {
          if (offline) throw new Error('Unavailable');
          return [];
        },
      },
      app,
      new ContextStore(f.db),
      clock,
    );
    return { app, lookup };
  }
  beforeEach(async () => {
    f = await fixture();
    now = epoch;
  });
  afterEach(async () => f.close());

  it('preserves distinguishing letters in a full title even when they are also articles', async () => {
    const { app, lookup } = setup();
    await app.propose(f.owner, { objective: 'Release', permission: 'track' });
    const named = await app.propose(f.owner, { objective: 'Release A', permission: 'track' });
    for (const query of ['Release A', 'title: "Release A"']) {
      const result = await lookup.find(f.owner, call, { query });
      assert('work' in result && result.work?.id === named.id);
    }
  });

  it('accepts an exact spoken title with a missing space, but never guesses between spellings', async () => {
    const { app, lookup } = setup();
    const first = await app.propose(f.owner, { objective: 'Silver Pine release', permission: 'track' });
    const ask = (query: string) => lookup.find(f.owner, call, { query });
    const spoken = await ask('Silverpine release');
    assert.equal(spoken.resolution, 'matched');
    assert('work' in spoken && spoken.work?.id === first.id);
    assert.equal((await ask('title: "Silverpine release"')).resolution, 'matched');
    assert.equal((await ask('title: "Silverpine"')).resolution, 'none');
    const qualified = await ask('Silverpine release status');
    assert('work' in qualified && qualified.work?.id === first.id);
    assert.equal((await ask('Silverpine')).resolution, 'none');
    assert.equal((await ask('Silverpin release')).resolution, 'none');
    await app.propose(f.owner, { objective: 'Silverpine release', permission: 'track' });
    assert.equal((await ask('Silver Pine release')).resolution, 'ambiguous');
    assert.equal((await ask('Silverpine release')).resolution, 'ambiguous');
    await app.propose(f.owner, { objective: 'Silverpine release status', permission: 'track' });
    assert.equal((await ask('Silverpine release status')).resolution, 'ambiguous');
    await app.propose(f.owner, { objective: 'Milestone 21', permission: 'track' });
    assert.equal((await ask('Milestone2 1')).resolution, 'none');
  });

  it('asks even when one matching assignment is more recent and never promotes a hidden match', async () => {
    const { app, lookup } = setup();
    const first = await app.propose(f.owner, { objective: 'Framework release', permission: 'track' });
    now += 10000;
    await app.propose(f.owner, { objective: 'Device release', permission: 'track' });
    await app.propose(f.owner, {
      objective: 'Personal release',
      permission: 'track',
      assistantId: randomUUID(),
    });
    const result = await lookup.find(f.owner, call, { query: 'the release' });
    assert.equal(result.resolution, 'ambiguous');
    assert(!JSON.stringify(result).includes('Personal'));
    assert(!('reference' in result));
    const selected = await lookup.find(f.owner, call, { query: first.id });
    assert('work' in selected && selected.work?.id === first.id);
    assert.equal((await app.read(f.owner, first.id)).revision, first.revision);
  });

  it('re-reads live status, seals references to owner, conversation and scope, and expires them', async () => {
    const { app, lookup } = setup();
    const first = await app.propose(f.owner, { objective: 'Framework release', permission: 'track' });
    const match = await lookup.find(f.owner, call, { query: 'my Framework assignment' });
    assert('reference' in match && match.reference);
    const { reference } = match;
    const stored = JSON.stringify(await f.db('delegation_selections').first());
    for (const value of [first.id, 'Framework', reference]) assert(!stored.includes(value));
    const other = setup().lookup;
    for (const scope of [
      { assistantId: randomUUID() },
      { projectId: randomUUID() },
      { conversationId: randomUUID() },
    ])
      assert.equal(
        (await other.find(f.owner, { ...call, ...scope }, { reference })).resolution,
        'unavailable',
      );
    assert.equal((await other.find(randomUUID(), call, { reference })).resolution, 'unavailable');
    await app.change(f.owner, first.id, decision(first.revision, 'start'));
    const updated = await other.find(f.owner, call, { reference });
    assert('changed' in updated && updated.changed && updated.work?.status === 'waiting');
    assert.equal((await other.find(f.owner, call, { reference })).resolution, 'unavailable');
    now += 300001;
    assert.equal(
      (await lookup.find(f.owner, call, { reference: updated.reference })).resolution,
      'unavailable',
    );
  });

  it('withholds target IDs on incomplete name searches while allowing exact authorized reads', async () => {
    const { app, lookup } = setup(true);
    const row = await app.propose(f.owner, { objective: 'Framework release', permission: 'track' });
    const result = await lookup.find(f.owner, call, { query: 'release' });
    assert.equal(result.resolution, 'incomplete');
    assert(!('work' in result || 'reference' in result));
    assert(!JSON.stringify(result).includes(row.id));
    assert('partial' in result && result.partial.includes('insight'));
    const exact = await lookup.find(f.owner, call, { query: row.id });
    assert('work' in exact && exact.work?.id === row.id);
    assert(exact.partial.includes('insight'));
  });

  it('revocation hides the old source even with a previously valid reference', async () => {
    const { app, lookup } = setup();
    await app.propose(f.owner, { objective: 'Framework release', permission: 'track' });
    const match = await lookup.find(f.owner, call, { query: 'framework' });
    assert('reference' in match && match.reference);
    app.proof.visible = async () => false;
    const result = await lookup.find(f.owner, call, { reference: match.reference });
    assert.equal(result.resolution, 'unavailable');
    assert(!JSON.stringify(result).includes('Framework'));
  });
});
