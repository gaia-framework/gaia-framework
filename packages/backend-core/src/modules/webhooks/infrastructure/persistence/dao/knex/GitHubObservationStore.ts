import type { Knex } from 'knex';
import {
  githubStreamKey,
  type GitHubPullRequestObservation,
} from '../../../../domain/models/GitHubPullRequestObservation.js';

/** The source row serializes high-water capture with the signed delivery transaction. */
export async function recordGitHubObservation(trx: Knex.Transaction, fact: GitHubPullRequestObservation, at: Date) {
  const sourceKey = githubStreamKey(fact);
  const stream = trx('github_webhook_streams').where({ sourceKey });
  if (!(await stream.clone().update({ sequence: trx.ref('sequence') }))) return;
  if (!(await trx('github_webhook_subscriptions').where({ sourceKey }).first('bindingId'))) return;
  if (await trx('github_webhook_facts').where({ sourceKey, digest: fact.digest }).first('digest')) return;
  const [current] = await stream.increment('sequence', 1).returning('sequence');
  await trx('github_webhook_facts').insert({
    sourceKey,
    sequence: current.sequence,
    digest: fact.digest,
    payload: JSON.stringify(fact.payload),
    receivedAt: at.toISOString(),
  });
}
