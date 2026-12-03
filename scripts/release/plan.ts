import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { changesetState } from './notes.ts';
import { bundledDirectories, git, libraries, packageInputs, previousPublicVersion, yarn } from './packages.ts';
import { compareChannelVersions, versionPattern } from './registry.ts';

interface Note { id: string; summary: string; releases: { name: string; type: string }[] }
interface Plan { changesets: Note[]; releases: { name: string; oldVersion: string; newVersion: string; type: string }[] }
type Workspace = ReturnType<typeof libraries>[number];
const noteFile = (note: Note) => '.changeset/' + note.id + '.md';

const history = ['log', '--first-parent', '--no-patch', '--format=%H'];

function neutralEdits(range: string, head: string, directories: string[], scoped: Note[], neutralCommits: Set<string>) {
  // A named 'none' can acknowledge earlier edits. Later edits still need coverage.
  const acknowledged = scoped.length ? git(...history, '-1', range, '--', ...scoped.map(noteFile)) : '';
  const remaining = acknowledged ? acknowledged + '..' + head : range;
  if (acknowledged && !git('diff', '--name-only', remaining, '--', ...directories)) return true;
  const edits = neutralCommits.size ? git(...history, remaining, '--', ...directories) : '';
  return Boolean(edits) && edits.split('\n').every(commit => neutralCommits.has(commit));
}

function proposesBump(notes: Note[], name: string) {
  return notes.some(note => note.releases.some(entry => entry.name === name && entry.type !== 'none'));
}

function sourcePromotionHead() {
  const { BASE_BRANCH, RELEASE_BRANCH, RELEASE_HEAD_SHA, SAME_REPO } = process.env;
  if (SAME_REPO !== 'true' || BASE_BRANCH !== 'main' || RELEASE_BRANCH !== 'develop' || !RELEASE_HEAD_SHA) return;

  if (git('rev-parse', 'HEAD^{tree}') === git('rev-parse', RELEASE_HEAD_SHA + '^{tree}')) return RELEASE_HEAD_SHA;
}

function latestVersionChange(base: string, head: string, pkg: Workspace) {
  const commits = git('log', '--first-parent', '--format=%H', base + '..' + head, '--', pkg.file);
  for (const revision of commits.split('\n').filter(Boolean)) {
    const previous = previousPublicVersion(revision + '^1', pkg);
    if (previous !== pkg.version) return { revision, previous };
  }
}

function hasRecordedVersion(base: string, head: string, pkg: Workspace) {
  const changelog = posix.join(posix.dirname(pkg.file), 'CHANGELOG.md');
  const heading = '## ' + pkg.version;
  if (!existsSync(changelog) || !readFileSync(changelog, 'utf8').split(/\r?\n/).includes(heading)) return false;

  let tip: string | undefined = head;
  while (tip) {
    const change = latestVersionChange(base, tip, pkg);
    if (!change) return false;
    if (change.previous && versionPattern('latest').test(change.previous)
      && compareChannelVersions(pkg.version, change.previous) <= 0) return false;

    const parents = git('show', '-s', '--format=%P', change.revision).split(' ');
    if (parents.length === 1) {
      const recorded = git('diff', '--unified=0', '--pickaxe-regex', '-S^' + heading.replaceAll('.', '\\.') + '$',
        parents[0], change.revision, '--', changelog);
      return recorded.split(/\r?\n/).includes('+' + heading);
    }

    // A merge adopts the version from its release branch. Follow that parent's actual version change.
    tip = parents.slice(1).find(parent => previousPublicVersion(parent, pkg) === pkg.version);
  }
  return false;
}

function assertPromotionVersions(base: string, head: string, notes: Note[]) {
  for (const pkg of libraries()) {
    if (!versionPattern('latest').test(pkg.version)) throw new Error('Expected stable version for ' + pkg.name);

    const previous = previousPublicVersion(base, pkg);
    if (previous === pkg.version || (previous === undefined && proposesBump(notes, pkg.name))) continue;
    if (previous && (!versionPattern('latest').test(previous) || compareChannelVersions(pkg.version, previous) <= 0)) {
      throw new Error(pkg.name + '@' + pkg.version + ' must be newer than ' + previous + ' on main.');
    }
    if (!hasRecordedVersion(base, head, pkg)) {
      throw new Error('Expected the ' + pkg.name + '@' + pkg.version + ' version change and its changelog entry in the same commit.');
    }
  }
}

function assertManifestChanges(start: string, changed: string[], packages: ReturnType<typeof libraries>, notes: Note[]) {
  for (const pkg of packages.filter(pkg => changed.includes(pkg.file))) {
    const previous = previousPublicVersion(start, pkg);
    if (previous === undefined && !proposesBump(notes, pkg.name)) {
      throw new Error('Propose the first release of ' + pkg.name + ' with a patch, minor or major changeset.');
    }
    if (previous !== undefined && previous !== pkg.version) {
      throw new Error('Leave the version of ' + pkg.name + ' to Changesets. Propose the bump in a changeset.');
    }
  }
}

function assertPackageCoverage(start: string, head: string, notes: Note[], releaseBranch: boolean) {
  const range = start + '..' + head;
  const changed = git('diff', '--no-renames', '--name-only', range).split('\n');
  const packages = libraries();
  assertManifestChanges(start, changed, packages, notes);
  const emptyNotes = notes.filter(note => !note.releases.length).map(noteFile);
  if (!releaseBranch && emptyNotes.length) return; // One release-neutral PR.

  // On a release branch, an empty note covers its own merge or direct commit.
  const neutralCommits = new Set(emptyNotes.length
    ? git(...history, '--diff-filter=A', range, '--', ...emptyNotes).split('\n') : []);
  for (const pkg of packages) {
    const directories = [pkg.file.slice(0, -'package.json'.length), ...(bundledDirectories[pkg.name] ?? [])];
    if (!changed.some(path => directories.some(directory => path.startsWith(directory)))) continue;
    const scoped = notes.filter(note => note.releases.some(entry => entry.name === pkg.name));
    if (proposesBump(notes, pkg.name)) continue;
    if (!releaseBranch && scoped.length) continue;

    if (neutralEdits(range, head, directories, scoped, neutralCommits)) continue;
    throw new Error('Add a changeset for ' + pkg.name + ' or explicitly document a release-neutral change.');
  }
}

const dir = mkdtempSync(join(tmpdir(), 'gaia-release-plan-'));
try {
  const output = join(dir, 'plan.json');
  let plan: Plan = { changesets: [], releases: [] };
  const pendingNotes = await changesetState() === 'pending';
  if (pendingNotes) {
    yarn('changeset', 'status', '--output', output);
    plan = JSON.parse(readFileSync(output, 'utf8'));
  }
  const lines = [];
  const finalizing = process.argv[2] === '--finalize';
  const release = finalizing || process.argv[2] === '--release';
  const base = release ? process.argv[3] : process.env.PR_BASE_SHA;
  if (release && !base) throw new Error('Expected a release comparison base');
  const head = release ? process.argv[4] ?? 'HEAD' : 'HEAD';
  const promotion = !release && sourcePromotionHead();
  if (base && promotion) {
    assertPromotionVersions(base, promotion, plan.changesets);
    lines.push('## Promote develop to main', '', 'Verified the package versions carried forward from `develop`.');
  } else if (base) {
    const start = git('merge-base', base, head);
    const range = start + '..' + head;
    const files = new Set(git('diff', '--no-renames', '--name-only', '--diff-filter=AMT', range).split('\n'));
    const notes = plan.changesets.filter(note => files.has('.changeset/' + note.id + '.md'));
    lines.push(release ? '## Release branch package changes' : '## Proposed in this pull request', '');
    for (const note of notes) for (const release of note.releases) lines.push(`- **${release.name}** · ${release.type} — ${note.summary}`);
    if (!notes.some(note => note.releases.length)) lines.push('No package bump proposed.');
    assertPackageCoverage(start, head, notes, release);
    if (finalizing && (pendingNotes || (existsSync('.changeset/pre.json') && git('diff', '--name-only', base, head, '--', ...packageInputs)))) {
      throw new Error('Prepare a release candidate for the current package inputs before finalizing.');
    }
  }
  lines.push('', '## Combined pending package versions', '');
  const releases = plan.releases.filter(release => release.type !== 'none');
  for (const release of releases) lines.push(`- **${release.name}** · ${release.oldVersion} → **${release.newVersion}**`);
  if (!releases.length) lines.push('No pending package versions.');
  const summary = lines.join('\n') + '\n';
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
