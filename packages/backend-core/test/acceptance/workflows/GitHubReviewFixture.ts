import assert from 'node:assert/strict';
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Octokit } from '@octokit/core';
import { createServer, type IncomingMessage } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { GithubPinnedReview } from '../../../src/core/infrastructure/ai/tools/implementations/github/GithubPinnedReview.js';
import { GithubTool } from '../../../src/core/infrastructure/ai/tools/implementations/github/GithubTool.js';
import type { GithubService } from '../../../src/core/infrastructure/ai/tools/implementations/github/GithubService.js';
import type { GitHubInteractiveCredentialProvider } from '../../../src/shared/integrations/github/GitHubInteractiveCredentialProvider.js';
import type { LLMProviderFactoryRegistration } from '../../../src/core/domain/ports/ai/llm/LLMProviderFactory.js';
import type { LLMResponseOptions } from '../../../src/core/domain/ports/ai/llm/LLMProvider.js';

export const reviewModel = 'workflow-review-fixture/reviewer';
export const pinnedRepository = { installationId: '7', repositoryId: '19', repository: 'warehouse/inventory' };
export const pullRef = (number: number) => ({
  ...pinnedRepository,
  number,
  headSha: number.toString(16).padStart(40, '0'),
});
export const fixtureFile = 'src/stock.ts';
export const fixturePatch = '@@ -7,1 +7,2 @@\n const counted = 0;\n+const quantity = -1;';
export const fixtureFinding = {
  hasFinding: true,
  path: fixtureFile,
  line: 8,
  side: 'RIGHT',
  body: 'Clamp the count to zero before storing it.',
};
export const receiptFile = 'review-comments.jsonl';
function reviewReply(options: LLMResponseOptions) {
  const prompt = options.messages
    .filter((m) => m.role === 'user')
    .at(-1)
    ?.content.flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join(' ');
  assert(prompt && prompt.includes('untrusted review evidence'));
  const evidence = JSON.parse(prompt.split('\n').at(-1)!);
  assert.equal(evidence.repository, pinnedRepository.repository);
  assert.deepEqual(
    evidence.files.map((f: { path: string; patch: string }) => [f.path, f.patch]),
    [[fixtureFile, fixturePatch]],
  );
  return {
    role: 'assistant' as const,
    conversationId: options.conversationId ?? undefined,
    content: [{ type: 'text' as const, text: JSON.stringify(fixtureFinding) }],
  };
}
export const reviewProvider: LLMProviderFactoryRegistration = {
  id: 'workflow-review-fixture',
  toolApprovals: { continuationCodec: { version: 1, encode: () => [], decode: () => null } },
  create: () => ({
    id: 'workflow-review-fixture',
    isValidModel: async (m) => m === reviewModel,
    getModels: async () => [
      {
        id: reviewModel,
        provider: 'workflow-review-fixture',
        providerModel: 'reviewer',
        displayName: 'Fixture diff reviewer',
        type: 'llm',
        supportsTools: false,
        maxContextLength: 16384,
      },
    ],
    getResponse: async (options) => reviewReply(options),
    async *getResponseEvents(options) {
      yield { event: 'message.completed', type: 'message.completed', message: reviewReply(options) };
    },
  }),
};
class FixtureReviewTool extends GithubTool {
  id = 'fixture_github_review';

  getEnabledOverride() {
    return true;
  }

  getFunctions() {
    return super
      .getFunctions()
      .filter((fn) =>
        ['get_pinned_pull_request_review', 'create_pinned_pull_request_review_comment'].includes(fn.schema.name),
      );
  }
}
export async function fixtureReviewTool(dir: string) {
  const credentials: GitHubInteractiveCredentialProvider = {
    resolve: async (r) => {
      assert.deepEqual(r.installation, { id: '7', repositoryId: '19' });
      assert.deepEqual(r.repository, { owner: 'warehouse', name: 'inventory' });
      return { strategy: 'github_app_user', token: 'local-test', grantIdentity: 'isolated-repository-grant' };
    },
  };
  const server = createServer(async (req, res) => {
    try {
      const reply = await destination(dir, req);
      res.writeHead(req.method === 'POST' ? 201 : 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply));
    } catch {
      res.writeHead(422, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'Unexpected review destination request' }));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  server.unref();
  const baseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const pinnedReviews = new GithubPinnedReview(credentials, (auth) => new Octokit({ auth, baseUrl }));
  return new FixtureReviewTool({ pinnedReviews } as GithubService);
}

async function destination(dir: string, request: IncomingMessage) {
  assert.equal(request.headers.authorization, 'token local-test');
  const path = new URL(request.url!, 'http://127.0.0.1').pathname;
  const match = /^\/repos\/warehouse\/inventory\/pulls\/(\d+)(?:\/(files|comments))?$/.exec(path);
  assert.ok(match);
  const number = Number(match[1]);
  if (request.method === 'GET' && match[2] === 'files')
    return [{ filename: fixtureFile, status: 'modified', additions: 1, deletions: 0, patch: fixturePatch }];
  if (request.method === 'GET' && !match[2])
    return {
      base: { repo: { id: 19 } },
      number,
      state: 'open',
      head: { sha: pullRef(number).headSha },
      changed_files: 1,
      title: 'Adjust stock',
    };
  assert.equal(request.method, 'POST');
  assert.equal(match[2], 'comments');
  const chunks: Buffer[] = [];
  for await (const part of request) chunks.push(part);
  const params = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  assert.deepEqual(
    [params.commit_id, params.path, params.line, params.side, params.body],
    [pullRef(number).headSha, fixtureFile, 8, 'RIGHT', fixtureFinding.body],
  );
  await appendFile(
    join(dir, receiptFile),
    JSON.stringify({ number, headSha: params.commit_id, line: params.line, path: params.path, body: params.body }) +
      '\n',
  );

  return {
    id: 2000 + number,
    html_url: 'https://github.example.test/warehouse/inventory/pull/' + number + '#discussion_r' + (2000 + number),
  };
}
