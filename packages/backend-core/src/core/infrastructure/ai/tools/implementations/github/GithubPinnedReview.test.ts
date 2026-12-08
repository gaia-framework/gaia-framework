import { strict as assert } from 'node:assert';
import type { Octokit } from '@octokit/core';
import sinon from 'sinon';
import { GithubPinnedReview } from './GithubPinnedReview.js';
import { GithubTool } from './GithubTool.js';
import type { GithubService } from './GithubService.js';

const sha = 'abcde'.repeat(8);
const pin = { installationId: '7', repositoryId: '19', repository: 'gaia/demo', number: 42, headSha: sha };
const pinnedComment = {
  ...pin,
  path: 'src/score.ts',
  line: 8,
  side: 'RIGHT',
  body: '  Handle zero before division.  ',
};

describe('pinned GitHub review tools with an isolated provider', () => {
  function fixture() {
    const resolve = sinon
      .stub()
      .resolves({ token: 'local-fixture', strategy: 'github_app_user', grantIdentity: 'owner-credential' });
    const request = sinon.stub();
    const reviews = new GithubPinnedReview({ resolve }, () => ({ request }) as unknown as Pick<Octokit, 'request'>);
    const tool = new GithubTool({ pinnedReviews: reviews } as GithubService);
    const pr = {
      base: { repo: { id: 19 } },
      number: 42,
      state: 'open',
      head: { sha },
      changed_files: 1,
      title: 'Fix score',
    };
    const get = request.withArgs('GET /repos/{owner}/{repo}/pulls/{pull_number}');
    get.resolves({ data: pr });
    const post = request.withArgs('POST /repos/{owner}/{repo}/pulls/{pull_number}/comments');
    post.resolves({ data: { id: 114, html_url: 'https://github.com/gaia/demo/pull/42#discussion_r114' } });
    return { resolve, reviews, request, get, post, pr, tool };
  }

  it('checks stable identity before and after reading the diff, and bounds the returned patch', async () => {
    const { reviews, request, get, resolve } = fixture();
    request.withArgs('GET /repos/{owner}/{repo}/pulls/{pull_number}/files').resolves({
      data: [{ filename: 'src/score.ts', status: 'modified', patch: 'X'.repeat(15000), additions: 1, deletions: 2 }],
    });
    const result = await reviews.read('owner', pin);
    assert.equal(result.files[0].patch?.length, 12000);
    assert.equal(result.files[0].patchIncomplete, true);
    assert.ok(result.reviewText.includes('src/score.ts'));
    assert.equal(get.callCount, 2);
    sinon.assert.calledWithExactly(resolve, {
      userId: 'owner',
      operation: 'read',
      installation: { id: '7', repositoryId: '19' },
      repository: { owner: 'gaia', name: 'demo' },
    });
  });

  it('posts only the approved line and exact body against the pinned head after checking its live grant', async () => {
    const { reviews, post, get, tool } = fixture();
    const approve = sinon.stub().resolves();
    assert.deepEqual(tool.getApprovalPolicy().create_pinned_pull_request_review_comment.preview, 'exact');
    assert.equal(tool.getApprovalPolicy().create_pinned_pull_request_review_comment.mandatory, true);
    const receipt = await reviews.comment('owner', pinnedComment, { authorizeDispatch: approve });
    sinon.assert.callOrder(get, approve, post);
    sinon.assert.calledWithExactly(approve, 'owner-credential');
    const sent = post.firstCall.args[1];
    assert.deepEqual(
      [sent.commit_id, sent.path, sent.line, sent.side, sent.body],
      [sha, pinnedComment.path, 8, 'RIGHT', pinnedComment.body],
    );
    assert.equal(receipt.url, 'https://github.com/gaia/demo/pull/42#discussion_r114');
  });

  it('refuses a stale head, replaced repository, closed PR or revoked grant before any POST', async () => {
    const { reviews, post, pr, get } = fixture();
    for (const changed of [
      { ...pr, head: { sha: '0'.repeat(40) } },
      { ...pr, base: { repo: { id: 200 } } },
      { ...pr, state: 'closed' },
    ]) {
      get.resolves({ data: changed });
      await assert.rejects(reviews.comment('owner', pinnedComment), { outcome: 'not_executed' });
    }
    get.resolves({ data: pr });
    await assert.rejects(
      reviews.comment('owner', pinnedComment, {
        authorizeDispatch: async () => {
          throw Error('Revoked');
        },
      }),
      /Revoked/,
    );
    sinon.assert.notCalled(post);
  });
});
