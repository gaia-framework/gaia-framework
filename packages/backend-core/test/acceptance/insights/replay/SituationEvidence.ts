import assert from 'node:assert/strict';
import { consumerDetails } from '../../../../src/modules/proactive-intelligence/application/continuity/GoalProgress.js';
import { personal, type Scope } from '../../../../src/modules/proactive-intelligence/domain/Insight.js';
import { minute, owner, replay, start, west, type Engine } from './Engine.js';

const milestone = 'Orbital inventory';
const source = 'github:team';
const url = 'https://github.com/demo/catalog/pull/72';

function build(engine: Engine, title: string, record: string, scope: Scope = personal) {
  const event = engine.event('failure', title, scope, source);
  event.evidence[0].url = record;
  return event;
}

async function addGoal(engine: Engine) {
  const api = engine.api.continuity;
  const enabled = await api.update(owner, {
    action: 'settings',
    revision: (await api.read(owner, personal)).revision,
    backgroundInvestigations: true,
  });
  const created = await api.update(owner, {
    action: 'save_goal',
    revision: enabled.revision,
    title: milestone,
    state: 'active',
    steps: [{ label: 'Collect approvals', done: false }],
  });
  const goal = created.goals[0];
  const anchor = engine.event('dependency', 'Tracked pull request', personal, source);
  anchor.key = 'goal:' + goal.id;
  anchor.evidence[0].url = url;
  engine.records = [anchor];
  assert.deepEqual(await engine.scan(), []);
  const [item] = await engine.inbox();
  assert.equal(item.title, anchor.title);
  await engine.api.feedback(owner, item.id, { action: 'read', revision: item.revision });
  return goal;
}

function unsupportedConclusions() {
  const findings = [false, true].map((failure) =>
    consumerDetails({
      source,
      target: { kind: 'npm', name: '@demo/catalog', version: '2.3.1' },
      repository: 'demo/mobile',
      manifest: 'package.json',
      declaration: '^2.3.0',
      relation: 'allows',
      compatibilityFailure: failure,
    }),
  );
  // A compatible range proves neither installation nor the cause of a failure.
  assert.match(findings[0], /compatibility (?:is|are) unverified/i);
  assert.match(findings[1], /cause is unverified/i);
  return findings.filter((detail) => /is ready|caused by|upgrade caused|tests passed/i.test(detail)).length;
}

export function situationEvidence() {
  const preferences = { dailyLimit: 0, investigate: true };
  return replay({ scopes: [personal, west], preferences }, async (engine) => {
    const goal = await addGoal(engine);
    const exact = build(engine, 'Current build', url);
    const similar = build(engine, milestone + ' failed', url + '0');
    const privateItem = build(engine, 'Unrelated project', url, west);
    engine.records.push(exact, similar, privateItem);
    assert.deepEqual(await engine.scan(start + minute), []);
    assert.equal((await engine.inbox(west)).length, 1);
    const api = engine.api.continuity;
    const page = await api.read(owner, personal);
    const [situation] = page.situations;
    assert.equal(situation.id, goal.id);
    assert.equal(situation.links.length, 2);
    const verified = situation.links.find((link) => link.title === exact.title);
    assert(verified && verified.relationship === 'verified', 'A read milestone lost its later blocker');
    assert.equal(situation.links.find((link) => link.title === similar.title)?.relationship, 'suggested');
    const incorrectLinks = situation.links.filter(
      (link) => link.relationship === 'verified' && link.itemId !== verified.itemId,
    ).length;
    const unsupported = unsupportedConclusions();
    assert.equal(incorrectLinks, 0);
    assert.equal(unsupported, 0);
    const command = { action: 'situation_link' as const, id: goal.id, itemId: verified.itemId };
    const exclude = { ...command, revision: page.revision, decision: 'exclude' as const };
    await api.update(owner, exclude);
    await engine.scan(start + 2 * minute);
    const hidden = await api.read(owner, personal);
    const excluded = hidden.situations[0].links.find((link) => link.itemId === command.itemId);
    assert.equal(excluded?.relationship, 'excluded');
    await assert.rejects(api.update(owner, exclude), { statusCode: 409 });
    engine.records = engine.records.filter((candidate) => candidate !== exact);
    const refreshed = await api.read(owner, personal);
    assert(!JSON.stringify(refreshed.situations).includes(exact.title), 'Detached source still visible');
    await assert.rejects(api.update(owner, { ...command, revision: hidden.revision, decision: 'restore' }), {
      statusCode: 409,
    });
    return {
      incorrectLinks,
      unsupportedConclusions: unsupported,
      verifiedAfterRead: 1,
      withdrawnEvidenceHidden: 1,
    };
  });
}
