import { z } from 'zod';
import {
  defineFunctionToolSchemas,
  type FunctionToolParameters,
} from '../../../../../domain/models/tools/schemas/FunctionToolSchema.js';

import { githubPullRequestRef } from '../../../../../../shared/integrations/github/GitHubPullRequestRef.js';

export const reviewTarget = githubPullRequestRef.partial({ headSha: true });
export const reviewComment = githubPullRequestRef.extend({
  path: z.string().min(1).max(4096),
  line: z.number().int().positive().max(2147483647),
  side: z.enum(['LEFT', 'RIGHT']),
  body: z.string().min(1).max(8192).regex(/\S/),
});
export type ReviewTarget = z.infer<typeof reviewTarget>;
const parameters = (schema: typeof reviewTarget | typeof reviewComment) =>
  z.toJSONSchema(schema, { target: 'draft-7' }) as unknown as FunctionToolParameters;
export const pinnedReviewSchemas = defineFunctionToolSchemas({
  get_pinned_pull_request_review: {
    name: 'get_pinned_pull_request_review',
    description:
      'Read a bounded diff for one open pull request on the selected GitHub App installation and repository. The result identifies the reviewed head and indicates omitted files or patches.',
    parameters: parameters(reviewTarget),
  },
  create_pinned_pull_request_review_comment: {
    name: 'create_pinned_pull_request_review_comment',
    description:
      'Post the exact line comment to an open pull request on its reviewed head, after checking the selected GitHub installation and repository.',
    parameters: parameters(reviewComment),
  },
});
