import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { branchChoices, managedBranches } from '../../../../src/infrastructure/code/workspace/StartingBranches.js';

describe('GAIA Code starting branches', () => {
  const target = { id: 'calendar', name: 'Calendar', users: ['user'], branch: 'main', interactive: true, test: 'true' };

  it('only lists approved, existing heads and never substitutes a tag or remote branch', async () => {
    const source = mkdtempSync(join(tmpdir(), 'gaia-branches-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: source, encoding: 'utf8' });
    try {
      git('init', '--template=', '-q', '-b', 'main');
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false',
        'commit', '--allow-empty', '-qm', 'initial');
      git('branch', 'develop');
      git('branch', 'release/calendar');
      git('tag', '--no-sign', 'release-tag');
      git('update-ref', 'refs/remotes/origin/other', 'HEAD');
      const grant = { ...target, source };
      assert.deepEqual((await managedBranches(grant)).branches, ['main']);
      const approved = { ...grant, baseBranches: ['develop', 'release-tag', 'missing'] };
      assert.deepEqual((await managedBranches(approved)).branches, ['main', 'develop']);
      const all = { ...grant, baseBranches: ['*'] };
      assert.deepEqual((await managedBranches(all)).branches, ['main', 'develop', 'release/calendar']);
      assert.deepEqual((await managedBranches({ ...all, interactive: false })).branches, ['main']);
      git('branch', '-d', 'develop');
      assert.deepEqual((await managedBranches(approved)).branches, ['main']);
    } finally {
      rmSync(source, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  it('bounds the picker and rejects duplicate and invalid names', () => {
    const grant = { ...target, baseBranches: ['*'] };
    const refs = ['main', 'develop', 'develop', '../dev', 'refs/heads/secret', 'aux'];
    assert.deepEqual(branchChoices(grant, refs, false), {
      defaultBranch: 'main', branches: ['main', 'develop'], truncated: false,
    });
    const many = branchChoices(grant, Array.from({ length: 700 }, (_, i) => 'topic/' + i), false);
    assert.equal(many.branches.length, 500);
    assert.equal(many.truncated, true);
    assert.equal(many.branches[0], 'main');
  });
});
