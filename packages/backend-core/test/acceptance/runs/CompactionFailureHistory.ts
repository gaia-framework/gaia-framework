import { denseRetentionSuffix, type DenseRetentionFact } from './DensePortableRetentionScenario.ts';
import { stressHistory, stressPadding } from './PortableRetentionStress.ts';

export function faultSeedHistory(facts: readonly DenseRetentionFact[], pages: number) {
  return [...stressHistory(facts, 0, 1), ...stressPadding(pages, 0), ...denseRetentionSuffix(100)];
}
