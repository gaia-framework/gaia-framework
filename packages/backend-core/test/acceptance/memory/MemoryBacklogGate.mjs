// Test process only. Hold leases until the fixture has checked prioritization in each destination.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { KnexCognitiveMemoryStore } from '../../../build/src/core/infrastructure/persistence/repositories/memory/KnexCognitiveMemoryStore.js';
const directory = process.env.GAIA_TEST_MEMORY_GATE;
if (!directory) throw new Error('Missing disposable fixture directory');
const lease = KnexCognitiveMemoryStore.prototype.lease;
KnexCognitiveMemoryStore.prototype.lease = async function (...args) {
  return existsSync(join(directory,'release-worker')) ? lease.apply(this,args) : null;
};
