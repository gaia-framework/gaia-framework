import type { Knex } from 'knex';
import type { Assignment } from '../../domain/Assignment.js';
import type { Destination } from '../../application/continuity/Contract.js';
import type { RecordState, Repository, Archive } from '../../application/continuity/Repository.js';
import { KnexStore } from './KnexStore.js';

const versions = 'delegation_routine_revisions';
const table = 'delegation_continuity';
const key = (userId: string, s: Destination) => ({
  userId,
  destination: [s.projectId, s.assistantId].join('/'),
});

export class ContinuityStore implements Repository {
  constructor(private readonly db: Knex) {}
  async offer(userId: string, offerId: string, seal: string, expires: number) {
    await this.db('delegation_spoken_offers')
      .insert({ userId, offerId, seal, expires })
      .onConflict('userId')
      .merge();
  }
  async consume(userId: string, offerId: string, seal: string, now: number) {
    return (
      (await this.db('delegation_spoken_offers')
        .where({ userId, offerId, seal })
        .where('expires', '>', now)
        .del()) === 1
    );
  }
  async read(owner: string, scope: Destination): Promise<RecordState> {
    const row = await this.db(table).where(key(owner, scope)).first('body');
    return row
      ? JSON.parse(row.body)
      : { revision: 0, alerts: 'inbox', goals: [], routines: [], forgotten: [] };
  }
  async history(owner: string, scope: Destination, routineIds: string[]) {
    const rows = await this.db(versions)
      .where(key(owner, scope))
      .whereIn('routineId', routineIds)
      .select('routineId', 'version', 'body');
    const results = new Map<string, import('../../application/continuity/Routine.js').Snapshot>();
    for (const row of rows) results.set(row.routineId + ':' + row.version, JSON.parse(row.body));
    return results;
  }
  async snapshot(owner: string, scope: Destination, routineId: string, version: number) {
    const row = await this.db(versions)
      .where({ ...key(owner, scope), routineId, version })
      .first('body');
    return row ? JSON.parse(row.body) : undefined;
  }
  async save(
    owner: string,
    scope: Destination,
    value: RecordState,
    proposal?: Assignment,
    archive?: Archive,
  ) {
    const binding = key(owner, scope);
    const revision = value.revision + 1;
    return this.db.transaction(async (tx) => {
      if (proposal?.continuation) {
        const { id, revision } = proposal.continuation;
        const current = await tx('delegations')
          .where({ userId: owner, id, revision })
          .forUpdate()
          .first('id');
        if (!current) return false;
      }
      if (!value.revision)
        await tx(table)
          .insert({ ...binding, revision: 0, body: '{}' })
          .onConflict(['userId', 'destination'])
          .ignore();
      const updated = await tx(table)
        .where({ ...binding, revision: value.revision })
        .update({ revision, body: JSON.stringify({ ...value, revision }) });
      if (!updated) return false;
      if (archive) {
        const id = { ...binding, routineId: archive.routineId };
        if (archive.before) {
          const { version } = archive.before;
          await tx(versions).insert({ ...id, version, body: JSON.stringify(archive.before) });
          await tx(versions)
            .where(id)
            .where('version', '<=', version - 20)
            .del();
        } else await tx(versions).where(id).del();
      }
      // A racing device cannot create an orphan or second proposal from the same preview.
      if (proposal) await new KnexStore(tx).create(owner, proposal);
      return true;
    });
  }
}
