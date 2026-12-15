import { clarificationReplay } from '../../acceptance/insights/replay/Clarification.js';
import { compareRanking } from '../../acceptance/insights/replay/Ranking.js';
import { runHoldout } from '../../acceptance/insights/replay/Holdout.js';
import assert from 'node:assert/strict';
import { deviceHistory, providerOutage } from '../../acceptance/insights/replay/Continuity.js';
import { deliveryReplay, wordingReplay } from '../../acceptance/insights/replay/Run.js';
import { situationEvidence } from '../../acceptance/insights/replay/SituationEvidence.js';
import { rankingStability } from '../../acceptance/insights/replay/Stability.js';

describe('Proactive Insights resilience replay', function () {
  this.timeout(30_000);

  it('deduplicates receipts across two years and rechecks facts after a week of downtime', async () => {
    await deviceHistory();
    await providerOutage();
  });

  it('checks unambiguous UTC deadlines separately from uncertain statements', () => {
    const wording = wordingReplay();
    assert.equal(wording.exact, wording.positive);
    const additional = runHoldout();
    assert.equal(additional.exact, additional.positive);
  });

  it('keeps scope, expiry, consent and acknowledgment authoritative across outages', async () => {
    await deliveryReplay();
  });

  it('replays feedback profiles through the worker and SQL repository', async () => {
    await compareRanking(16);
  });

  it('keeps contradictory ratings close to neutral across independent arrival orders', async () => {
    await rankingStability(16);
  });

  it('requires consent to hold routine alerts outside releases and honors undo and dismissal', async () => {
    await clarificationReplay();
  });

  it('distinguishes confirmed evidence, similar titles and an inaccessible source across visits', async () => {
    await situationEvidence();
  });
});
