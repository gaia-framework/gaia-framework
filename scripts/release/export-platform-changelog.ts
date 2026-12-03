import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

interface Release {
  tag_name: string;
  body: string | null;
  draft: boolean;
  prerelease: boolean;
}

const platformTag = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const versionOrder = new Intl.Collator('en', { numeric: true });

export function platformChangelog(releases: Release[], requestedTags: string[] = []): string {
  const selected = new Set(requestedTags);
  const visible = releases.filter(release =>
    platformTag.test(release.tag_name) && !release.prerelease &&
    (selected.size ? selected.has(release.tag_name) : !release.draft)
  );
  for (const tag of selected) {
    if (!visible.some(release => release.tag_name === tag)) throw new Error('Missing stable platform release: ' + tag);
  }
  visible.sort((a, b) => versionOrder.compare(b.tag_name, a.tag_name));
  const sections = visible.map(release => {
    const title = 'GAIA Platform ' + release.tag_name;
    const body = (release.body ?? '').replaceAll('\r\n', '\n').trimEnd();
    // Promote the version heading above GitHub's level-two What's Changed section.
    // Historical notes without a package inventory keep their original text.
    const prefix = '## ' + title;
    if (body === prefix || body.startsWith(prefix + '\n')) return '# ' + title + body.slice(prefix.length);
    return ('# ' + title + '\n\n' + body).trimEnd();
  });
  return (sections.join('\n\n') || '# GAIA platform changelog\n\nNo published stable platform releases.') + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const tags = process.argv.slice(2);
  if (tags.some(tag => !platformTag.test(tag))) throw new Error('Expected platform tags in vX.Y.Z format.');
  if (process.stdin.isTTY) throw new Error('Pipe the paginated GitHub releases JSON into this command. See CHANGELOG.md.');
  const pages = JSON.parse(readFileSync(0, 'utf8'));
  if (!Array.isArray(pages) || !pages.every(Array.isArray)) {
    throw new Error('Expected GitHub release pages from gh api --paginate --slurp.');
  }
  process.stdout.write(platformChangelog(pages.flat(), tags));
}
