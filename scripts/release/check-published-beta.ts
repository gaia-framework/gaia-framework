import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

interface Job {
  name: string;
  conclusion: string | null;
  steps?: {
    name: string;
    conclusion: string | null;
  }[];
}

async function* entries<T>(endpoint: string, key: string): AsyncGenerator<T> {
  const url = new URL(
    `repos/${process.env.GITHUB_REPOSITORY}/actions/${endpoint}`,
    (process.env.GITHUB_API_URL ?? 'https://api.github.com') + '/',
  );
  url.searchParams.set('per_page', '100');

  for (let page = 1; ; page++) {
    url.searchParams.set('page', String(page));

    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${process.env.GH_TOKEN}` },
      redirect: 'error',
    });

    if (!response.ok) {
      throw new Error(
        `Could not verify beta publication: GitHub returned HTTP ${response.status} for ${url.pathname}.`,
      );
    }

    const items: T[] = (await response.json())[key];
    yield* items;

    if (items.length < 100) {
      return;
    }
  }
}

async function verifyPublication(branch: string, revision: string) {
  // GitHub associates a run with the push SHA. prepare.sh can publish that SHA or its direct RC child.
  const pushes = execFileSync(
    'git',
    ['rev-list', '--first-parent', '--max-count=2', revision],
    { encoding: 'utf8' },
  ).trim().split(/\s+/);
  const receipt = `Upload the container release manifest for ${revision}`;

  for (const head_sha of pushes) {
    const query = new URLSearchParams({ branch, event: 'push', head_sha });
    const runs = entries<{ id: number }>(
      `workflows/package-versions.yml/runs?${query}`,
      'workflow_runs',
    );

    for await (const run of runs) {
      const jobs = entries<Job>(`runs/${run.id}/jobs?filter=latest`, 'jobs');

      for await (const job of jobs) {
        if (
          job.name === 'publish-container-beta / publish' &&
          job.conclusion === 'success' &&
          job.steps?.some(step => step.name === receipt && step.conclusion === 'success')
        ) {
          console.log(`Verified beta image publication for ${branch} at ${revision} in run ${run.id}.`);
          return;
        }
      }
    }
  }

  throw new Error(
    `Wait for the Package versions beta publish job for ${branch} at ${revision} to succeed, then run stable preparation again.`,
  );
}

const { GITHUB_REPOSITORY, GITHUB_REF_NAME: branch, GITHUB_SHA: revision } = process.env;

assert(
  GITHUB_REPOSITORY && branch && revision && /^[0-9a-f]{40}$/.test(revision),
  'Missing release branch or commit.',
);

await verifyPublication(branch, revision);
