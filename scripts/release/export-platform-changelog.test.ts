import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { platformChangelog } from './export-platform-changelog.ts';

function release(tagName: string, body: string | null, draft = false, prerelease = false) {
  return { tag_name: tagName, body, draft, prerelease };
}

test('renders stable platform bodies in descending semantic order without duplicating their version heading', () => {
  const old = release('v1.9.0', '## What\'s Changed\r\n\r\n* Legacy app PR');
  const current = release('v1.10.0', '## GAIA Platform v1.10.0\n\n### npm package versions\n\n| core-sdk | 2.1.0 |\n\n## What\'s Changed\n\n### SDKs\n\n* SDK update');
  const markdown = platformChangelog([
    old, release('v2.0.0', 'hidden draft', true), release('v2.1.0', 'prerelease', false, true),
    release('@gaia-framework/core-sdk@2.1.0', 'package tag'), release('v2.2.0-beta.1', 'beta'), current,
  ]);
  assert.equal(markdown, current.body!.replace(/^## /, '# ') + "\n\n# GAIA Platform v1.9.0\n\n## What's Changed\n\n* Legacy app PR\n");
});

test('explicit stable tags can select a visible draft while missing tags and prereleases fail', () => {
  const draft = release('v1.2.0', '## GAIA Platform v1.2.0', true);
  assert.equal(platformChangelog([draft, release('v1.1.0', null)], ['v1.2.0']), '# GAIA Platform v1.2.0\n');
  assert.throws(() => platformChangelog([draft], ['v1.1.0']), /Missing stable platform release: v1\.1\.0/);
  assert.throws(() => platformChangelog([release('v1.2.0', '', false, true)], ['v1.2.0']), /Missing stable/);
  assert.match(platformChangelog([draft]), /No published stable platform releases/);
});

test('exports all pages supplied by GitHub CLI and supports selecting draft tags', () => {
  const script = fileURLToPath(new URL('./export-platform-changelog.ts', import.meta.url));
  const first = release('v1.0.0', 'First release');
  const next = release('v1.1.0', 'SDK updates');
  const draft = release('v2.0.0', 'Private preview', true);
  const input = JSON.stringify([[next, draft], [first]]);
  const run = (...tags: string[]) => execFileSync(process.execPath, [script, ...tags], { input, encoding: 'utf8' });
  assert.equal(run(), '# GAIA Platform v1.1.0\n\nSDK updates\n\n# GAIA Platform v1.0.0\n\nFirst release\n');
  assert.equal(run('v2.0.0'), '# GAIA Platform v2.0.0\n\nPrivate preview\n');
});
