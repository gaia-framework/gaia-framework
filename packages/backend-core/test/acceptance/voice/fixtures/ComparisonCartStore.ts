import assert from 'node:assert/strict';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { CartState, CartStore } from './DriveThroughCart.ts';

/** Only the acceptance fixture owns this database and table. */
export function openComparisonCartStore(directory: string): CartStore & { close(): void } {
  assert(basename(directory).startsWith('gaia-subagent-integration-'));
  const db = new DatabaseSync(join(directory, 'candidate.sqlite'));
  db.exec('PRAGMA busy_timeout = 3000');
  db.exec('CREATE TABLE IF NOT EXISTS comparison_carts (conversation TEXT PRIMARY KEY, revision INTEGER NOT NULL, quantity INTEGER NOT NULL, withoutCheese INTEGER NOT NULL)');
  const read = db.prepare('SELECT revision, quantity, withoutCheese FROM comparison_carts WHERE conversation = ?');
  const save = db.prepare(`INSERT INTO comparison_carts (conversation, revision, quantity, withoutCheese) VALUES (?, ?, ?, ?)
    ON CONFLICT (conversation) DO UPDATE SET revision=excluded.revision, quantity=excluded.quantity, withoutCheese=excluded.withoutCheese
    WHERE comparison_carts.revision = excluded.revision - 1`);

  return {
    read: conversation => (read.get(conversation) as CartState | undefined) ?? { revision: 0, quantity: 0, withoutCheese: 0 },
    save: (conversation, state) => {
      assert.equal(save.run(conversation, state.revision, state.quantity, state.withoutCheese).changes, 1, 'Cart revision changed');
    },
    close: () => db.close()
  };
}
