import { setTimeout as delay } from 'node:timers/promises';
import { requireCode, type Grant, type Task } from '../../domain/Session.js';

export type GitHubApi = (path: string, body?: object, method?: 'PUT' | 'PATCH') => Promise<Record<string, unknown>>;

type Side = { sha?: string; ref?: string; repo?: { full_name?: string } };
type PullRequest = {
  number?: number;
  state?: string;
  draft?: boolean;
  node_id?: string;
  auto_merge?: unknown;
  merged?: boolean;
  merge_commit_sha?: string;
  mergeable?: boolean;
  mergeable_state?: string;
  head?: Side;
  base?: Side;
};

export class GithubPullRequest {
  private readonly number: number;

  constructor(
    private readonly repository: string,
    private readonly grant: Grant,
    private readonly task: Task,
    private readonly api: GitHubApi,
  ) {
    const prefix = 'https://github.com/' + repository + '/pull/';
    const number = Number(task.pullRequest?.slice(prefix.length));
    requireCode(Number.isSafeInteger(number) && number > 0 && task.pullRequest === prefix + number &&
      task.pushed === task.commitSha && !task.mergedSha, 'Review the current pull request first', 409);
    this.number = number;
  }

  private matches(side: Side | undefined, branch: string, sha?: string) {
    return side?.ref === branch && side.repo?.full_name?.toLowerCase() === this.repository.toLowerCase() &&
      !!side.sha && (!sha || side.sha === sha);
  }

  private async read(merged = false) {
    const path = '/pulls/' + this.number;
    let pr = await this.api(path) as PullRequest;
    // GitHub may briefly serve the previous PR head after a fast-forward.
    // Retry only reads of the same repository and ref. Still require the exact reviewed SHA.
    for (const wait of [250, 750, 1500]) {
      if (pr.number !== this.number || !this.matches(pr.head, this.task.branch) ||
          pr.head?.sha === this.task.commitSha || !this.matches(pr.base, this.grant.branch, this.task.base)) break;
      await delay(wait);
      pr = await this.api(path) as PullRequest;
    }
    requireCode(pr.number === this.number &&
      this.matches(pr.head, this.task.branch, this.task.commitSha) &&
      this.matches(pr.base, this.grant.branch, merged ? undefined : this.task.base) &&
      (merged ? pr.merged === true : pr.state === 'open' && !pr.auto_merge && !pr.merged),
      'The pull request, base or head changed. Review it on GitHub.', 409);
    return pr;
  }

  async status() {
    const pr = await this.read();
    requireCode(typeof pr.draft === 'boolean', 'Review status unavailable', 409);
    return { number: this.number, draft: pr.draft };
  }

  async confirmReady() {
    requireCode((await this.read()).draft === false, 'Review status needs confirmation', 409);
    this.task.pullRequestReady = true;
  }

  async ready(confirm: () => Promise<void>) {
    const pr = await this.read();
    if (pr.draft === false) return this.confirmReady();
    requireCode(pr.draft === true && pr.node_id, 'Draft unavailable', 409);
    await confirm();
    await this.api('graphql', {
      query: 'mutation Ready($id: ID!) { markPullRequestReadyForReview(input: {pullRequestId: $id}) { pullRequest { id isDraft } } }',
      variables: { id: pr.node_id },
    });
    await this.confirmReady();
  }

  async confirmMerge(expected?: string) {
    const pr = await this.read(true);
    const sha = pr.merge_commit_sha;
    requireCode(sha && /^[0-9a-f]{40}$/.test(sha) && (!expected || expected === sha), 'Unconfirmed merge', 409);
    const commit = await this.api('/commits/' + sha);
    requireCode(commit.sha === sha && Array.isArray(commit.parents) && commit.parents.length === 2 &&
      commit.parents[0]?.sha === this.task.base && commit.parents[1]?.sha === this.task.commitSha,
      'Merge parents differ from the reviewed revisions', 409);
    this.task.mergedSha = sha;
  }

  async merge(confirm: () => Promise<void>) {
    const pr = await this.read();
    requireCode(this.grant.github?.allowMerge === true && this.task.pullRequestReady && pr.draft === false &&
      pr.mergeable === true && pr.mergeable_state === 'clean',
      'Wait for GitHub checks, reviews and mergeability, then try again.', 409);
    await confirm();
    const result = await this.api('/pulls/' + this.number + '/merge',
      { sha: this.task.commitSha, merge_method: 'merge' }, 'PUT');
    requireCode(result.merged === true && typeof result.sha === 'string', 'Check the merge status on GitHub', 409);
    await this.confirmMerge(result.sha);
  }
}
