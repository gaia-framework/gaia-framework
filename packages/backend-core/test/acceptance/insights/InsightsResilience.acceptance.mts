// From repository root: node --import tsx packages/backend-core/test/acceptance/insights/InsightsResilience.acceptance.mts
import { clarificationReplay } from './replay/Clarification.js';
import { compareRanking } from './replay/Ranking.js';
import { runHoldout } from './replay/Holdout.js';
import { deviceHistory, providerOutage } from './replay/Continuity.js';
import { deliveryReplay, wordingReplay } from './replay/Run.js';
import { situationEvidence } from './replay/SituationEvidence.js';
import { rankingStability } from './replay/Stability.js';

const days = process.argv.includes('--two-years') ? 730 : 64;

console.log(JSON.stringify({ wording: wordingReplay() }));
console.log(JSON.stringify({ additionalWording: runHoldout() }));
console.log(JSON.stringify({ delivery: await deliveryReplay() }));
console.log(JSON.stringify({ history: await deviceHistory(), recovery: await providerOutage() }));
console.log(JSON.stringify({ situations: await situationEvidence() }));
console.log(JSON.stringify({ clarification: await clarificationReplay() }));
console.log(JSON.stringify({ ranking: await compareRanking(days) }));
console.log(JSON.stringify({ stability: await rankingStability(days) }));
