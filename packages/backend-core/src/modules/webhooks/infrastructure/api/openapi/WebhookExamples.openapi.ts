import type { HttpOperationExamples } from '../../../../../shared/http/openapi/contractExamples.js';

export const webhookExamples: Record<string, HttpOperationExamples> = {
  webhooksReceiveGithub: {
    request: {
      action: 'opened',
      installation: { id: 234567 },
      repository: { id: 123456, name: 'example-project', full_name: 'example-org/example-project' },
      sender: { id: 345678, login: 'alex-example' },
      pull_request: { number: 12, title: 'Example pull request' },
    },
    response: 'Accepted',
  },
};
