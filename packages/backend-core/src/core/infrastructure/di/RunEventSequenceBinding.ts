import type { Container } from 'inversify';
import CoreTypes from './types.js';
import { InMemoryRunEventSequenceGenerator } from '../events/run-events/InMemoryRunEventSequenceGenerator.js';
import { KnexRunEventSequenceGenerator } from '../events/run-events/KnexRunEventSequenceGenerator.js';

export function registerRunEventSequenceGenerator(container: Container, redisEnabled: boolean, durableRunsEnabled: boolean): void {
  container.bind(CoreTypes.RunEventSequenceGenerator)
    .to(redisEnabled || durableRunsEnabled ? KnexRunEventSequenceGenerator : InMemoryRunEventSequenceGenerator).inSingletonScope();
}
