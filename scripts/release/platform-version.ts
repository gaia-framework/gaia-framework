import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { resolveGaiaReleaseChannel } from '../resolve-gaia-release-channel.ts';
import { git } from './packages.ts';

const [branch, revision, merge] = process.argv.slice(2);
if (!revision || !(branch === 'main' || /^(release|hotfix)\/(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(branch))) {
  throw new Error('Expected main, release/X.Y.Z or hotfix/X.Y.Z and its exact revision.');
}
// GitTools setup exports its installation directory. Local dotnet global tools use ~/.dotnet/tools.
const toolDirectory = process.env.GITVERSION_PATH ?? join(homedir(), '.dotnet', 'tools');
if (!isAbsolute(toolDirectory)) throw new Error('GITVERSION_PATH must be an absolute installation directory.');
const gitVersion = join(toolDirectory, process.platform === 'win32' ? 'dotnet-gitversion.exe' : 'dotnet-gitversion');
if (git('rev-parse', 'HEAD') !== (merge || revision)) throw new Error('Checkout differs from the release event revision.');
if (merge && git('show', '-s', '--format=%P', merge).split(' ')[1] !== revision) {
  throw new Error('The merge must include the reviewed release head as its second parent.');
}

// CI checks out immutable SHAs. Give GitVersion the local branch name without advancing any remote ref.
function calculate(name: string, sha: string) {
  git('switch', '-C', name, sha);
  const args = ['/config', 'GitVersion.yml', '/nonormalize', '/nocache', '/output', 'json'];
  // On main, also parse the unprefixed version in GitHub's "from owner/release/X.Y.Z" merge message.
  if (name === 'main') args.push('/overrideconfig', 'tag-prefix=[vV]?');
  const info = JSON.parse(execFileSync(gitVersion, args, { encoding: 'utf8' }));
  if (info.Sha !== sha || info.BranchName !== name) throw new Error('GitVersion evaluated an unexpected revision or branch.');
  return { semVer: String(info.SemVer), majorMinorPatch: String(info.MajorMinorPatch) };
}

const candidate = calculate(branch, revision);
resolveGaiaReleaseChannel({ refName: branch, ...candidate });
if (merge) {
  const stable = calculate('main', merge);
  resolveGaiaReleaseChannel({ refType: 'tag', refName: 'v' + branch.split('/')[1], ...stable });
  console.log('Verified stable platform version ' + stable.semVer + ' at ' + merge);
} else {
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, 'semVer=' + candidate.semVer + '\nmajorMinorPatch=' + candidate.majorMinorPatch + '\n');
  }
  if (branch !== 'main' || !process.env.GITHUB_OUTPUT) {
    console.log('Verified platform version ' + candidate.semVer + ' at ' + revision);
  }
}
