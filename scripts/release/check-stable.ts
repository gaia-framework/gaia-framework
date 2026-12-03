import { git, libraries, packageInputs, previousPublicVersion } from './packages.ts';
import { compareChannelVersions, versionPattern } from './registry.ts';

const [finalized, head, base] = process.argv.slice(2);
if (process.env.MERGE_SHA) {
  const parents = git('show', '-s', '--format=%P', process.env.MERGE_SHA).split(' ');
  if (parents.length !== 2 || parents[1] !== git('rev-parse', head)) {
    throw new Error('Stable releases require a merge commit with the reviewed release head as its second parent.');
  }
}
if (finalized) {
  // Both the reviewed branch and the actual merge must preserve the finalized package inputs.
  const revisions = new Set([git('rev-parse', head), git('rev-parse', 'HEAD')]);
  if ([...revisions].some(revision => git('diff', '--name-only', finalized, revision, '--', ...packageInputs))) {
    throw new Error('Package inputs changed after finalization. Prepare a new release candidate before merging.');
  }
  // Main may have independently claimed the same package version. Even if a merge
  // resolves to the finalized tree, packing relative to main could omit that package.
  const commonBase = git('merge-base', base, finalized);
  if (git('diff', '--name-only', commonBase, base, '--', ...packageInputs)) {
    throw new Error('Package inputs changed on main. Integrate main and prepare a new release candidate.');
  }
}
for (const pkg of libraries()) {
  if (!versionPattern('latest').test(pkg.version)) throw new Error('Expected stable version for ' + pkg.name);
  if (!finalized) continue;
  const onMain = previousPublicVersion(base, pkg);
  if (onMain === undefined) continue;
  if (!versionPattern('latest').test(onMain)) throw new Error('Expected stable version on main for ' + pkg.name);
  const order = compareChannelVersions(pkg.version, onMain);
  // A candidate transitioning to stable must still be publishable against main,
  // including when the competing hotfix was incorporated before finalization.
  if (order < 0 || (order === 0 && previousPublicVersion(finalized + '^1', pkg) !== pkg.version)) {
    throw new Error(pkg.name + '@' + pkg.version + ' must be newer than ' + onMain + ' on main. Prepare a fresh candidate from the released versions.');
  }
}
