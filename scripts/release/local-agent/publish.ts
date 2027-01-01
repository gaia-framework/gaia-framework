import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const repo = 'gaia-framework/gaia-framework';
const workflow = repo + '/.github/workflows/local-agent-installers.yml';
type GitHub = (...args: string[]) => string;
type Asset = { name: string; digest: string; state: string; size: number };
type Attestation = { verificationResult: { statement: { subject: { name: string; digest: { sha256: string } }[] } } };

function inventory(version: string, platform: string): Map<string, string[]> {
  const prefix = 'gaia-local-agent';
  const result = new Map<string, string[]>();
  for (const [arch, deb, rpm] of [['x64', 'amd64', 'x86_64'], ['arm64', 'arm64', 'aarch64']]) {
    const artifact = `installer-${platform}-${arch}`;
    switch (platform) {
      case 'windows':
        if (arch === 'x64') result.set(artifact, ['msi', 'zip'].map(ext => `${prefix}-v${version}-win-x64.${ext}`));
        break;
      case 'macos':
        result.set(artifact, [`${prefix}-v${version}-macos-${arch}.pkg`]);
        break;
      case 'linux':
        result.set(artifact, [
          `${prefix}_${version}_${deb}.deb`,
          `${prefix}-${version}-1.${rpm}.rpm`,
          `${prefix}-${version}-r0.${rpm}.apk`,
        ]);
        break;
      default: throw new Error('Unknown installer platform');
    }
  }
  return result;
}

async function requireContents(folder: string, names: string[], directories = false) {
  if (!(await lstat(folder)).isDirectory()) throw new Error('Expected a directory at ' + folder);
  const entries = await readdir(folder, { withFileTypes: true });
  if (entries.length !== names.length || entries.some(entry =>
    !names.includes(entry.name) || !(directories ? entry.isDirectory() : entry.isFile()))) {
    throw new Error('Unexpected installer inventory in ' + folder);
  }
}

async function digest(file: string) {
  const hash = createHash('sha256');
  if (!(await lstat(file)).size) throw new Error('Empty file ' + file);
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function releaseAssets(gh: GitHub, tag: string, sha: string) {
  if (gh('api', `repos/${repo}/commits/refs/tags/${tag}`, '--jq', '.sha').trim() !== sha) {
    throw new Error('The release tag moved');
  }
  const release = JSON.parse(gh('api', `repos/${repo}/releases/tags/${tag}`));
  if (release.tag_name !== tag || release.draft !== false || release.prerelease !== false) {
    throw new Error('Expected a published stable release');
  }
  return new Map<string, Asset>((release.assets as Asset[]).map(asset => [asset.name, asset]));
}

function matches(asset: Asset, sha256: string) {
  return asset.state === 'uploaded' && asset.size > 0 && asset.digest === 'sha256:' + sha256;
}

async function download(gh: GitHub, tag: string, name: string, file: string) {
  gh('release', 'download', tag, '--repo', repo, '--pattern', name, '--output', file);
  return digest(file);
}

// Timestamped signatures and package metadata can differ on a rebuild. Keep
// original bytes only with proof that this workflow produced them for this tag.
async function restore(gh: GitHub, tag: string, sha: string, file: string, asset: Asset) {
  const hash = await download(gh, tag, basename(file), file);
  if (!matches(asset, hash)) throw new Error('Unverified existing asset ' + file);
  const results: Attestation[] = JSON.parse(gh('attestation', 'verify', file, '--repo', repo,
    '--signer-workflow', workflow, '--source-ref', 'refs/tags/' + tag, '--source-digest', sha,
    '--deny-self-hosted-runners', '--format', 'json'));
  const subjects = results.flatMap(result => result.verificationResult.statement.subject);
  if (!subjects.some(subject => basename(subject.name) === basename(file) && subject.digest.sha256 === hash)) {
    throw new Error('Missing original installer provenance for ' + file);
  }
}

async function prepare(root: string, items: Map<string, string[]>, assets: Map<string, Asset>, gh: GitHub, tag: string, sha: string) {
  const source = join(root, 'incoming');
  const dest = join(root, 'downloads');
  await requireContents(source, [...items.keys()], true);
  await mkdir(dest);
  for (const [artifact, names] of items) {
    const folder = join(source, artifact);
    await requireContents(folder, names);
    for (const name of names) {
      const file = join(folder, name);
      const hash = await digest(file);
      const prior = assets.get(name);
      if (prior && !matches(prior, hash)) {
        await restore(gh, tag, sha, join(dest, name), prior);
      } else {
        await copyFile(file, join(dest, name));
      }
    }
  }
}

async function upload(gh: GitHub, tag: string, sha: string, folder: string, hashes: Map<string, string>) {
  const scratch = await mkdtemp(join(tmpdir(), 'gaia-verify-'));
  try {
    // Publish the checksum list only once every installer downloads correctly.
    for (const [name, hash] of hashes) {
      const prior = releaseAssets(gh, tag, sha).get(name);
      if (prior && !matches(prior, hash)) throw new Error('Conflicting release asset ' + name);
      if (!prior) gh('release', 'upload', tag, join(folder, name), '--repo', repo);
      const actual = await download(gh, tag, name, join(scratch, name));
      if (actual !== hash) throw new Error('Release download mismatch for ' + name);
      console.log(`Verified ${name}  ${hash}`);
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function publish(stage: string, platform: string, root: string, env: NodeJS.ProcessEnv, gh: GitHub) {
  const tag = env.GITHUB_REF_NAME ?? '';
  const sha = env.GITHUB_SHA ?? '';
  if (env.GITHUB_REPOSITORY !== repo || env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
      env.GITHUB_REF !== 'refs/tags/' + tag || !/^v(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$/.test(tag) ||
      !/^[a-f0-9]{40}$/.test(sha) || !['prepare', 'upload'].includes(stage)) {
    throw new Error('Expected the official release workflow on a stable tag');
  }
  const items = inventory(tag.slice(1), platform);
  const assets = releaseAssets(gh, tag, sha);
  const names = [...items.values()].flat().sort((left, right) => left.localeCompare(right, 'en'));
  const receipt = `gaia-local-agent-${tag}-${platform}-SHA256SUMS.txt`;
  const folder = join(root, 'downloads');
  if (stage === 'prepare') await prepare(root, items, assets, gh, tag, sha);
  else await requireContents(folder, [...names, receipt]);
  const hashes = new Map<string, string>();
  for (const name of names) hashes.set(name, await digest(join(folder, name)));
  const contents = [...hashes].map(([name, hash]) => `${hash}  ${name}\n`).join('');
  const file = join(folder, receipt);
  if (stage === 'prepare') await writeFile(file, contents, { flag: 'wx' });
  else if (await readFile(file, 'utf8') !== contents) throw new Error('Installer changed after preparation');
  hashes.set(receipt, await digest(file));
  for (const [name, hash] of hashes) {
    const prior = assets.get(name);
    if (prior && !matches(prior, hash)) throw new Error('Refusing to replace ' + name);
  }
  if (stage === 'upload') await upload(gh, tag, sha, folder, hashes);
}

if (import.meta.main) {
  await publish(process.argv[2], process.argv[3], process.cwd(), process.env,
    (...args) => execFileSync('/usr/bin/gh', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }));
}
