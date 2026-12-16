import { once } from 'node:events';
import { connection, decision, epoch, worker, type Fault, type Location } from './Worker.test.fixture.js';

export interface Request {
  location: Location;
  owner: string;
  id: string;
  revision: number;
  fault: Fault;
}

// The parent terminates this process at a known checkpoint while the database
// and its independent provider fixture remain online.
process.once('message', async ({ location, owner, id, revision, fault }: Request) => {
  const db = connection(location);
  try {
    let now = epoch;
    const app = worker(
      db,
      () => now,
      false,
      async (stage) => {
        if (stage !== fault) return;
        process.send?.(stage);
        await once(process, 'disconnect');
        throw new Error('Parent disconnected');
      },
    );
    await app.change(owner, id, decision(revision, 'approve'));
    now += 5000;
    await app.sweep();
    throw new Error('Did not reach requested checkpoint');
  } finally {
    await db.destroy();
    if (process.connected) process.disconnect();
  }
});
