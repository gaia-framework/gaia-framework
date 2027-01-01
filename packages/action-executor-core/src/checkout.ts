import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { hostExecutable } from './runtime/HostExecutable.js';

export { hostExecutable };
export {
  gitRangeBytes, gitRangeWindow, gitTransferTimeoutMs, gitRangeLength, gitRangeHeader, gitRangeMac,
  gitDigest, gitManifest, validGitManifest, readGitRange, writeGitRange, type GitManifest, type GitRange,
} from './runtime/GitTransfer.js';
export { validGithubDestination, validTaskBranch } from './runtime/TaskBranch.js';

export type CheckoutEntry = { path: string; mode: string; hash: string };

export const checkoutTransferMs = 180_000;

// Only a repository's approved verification command gets the build budget.
// Leave room for checkout and cleanup within the Local Agent's seven-minute dispatch lease.
export function checkTimeoutMs(
  host: 'managed' | 'local',
  seconds = Number(process.env.GAIA_CODE_CHECK_TIMEOUT_SECONDS ?? 120),
) {
  const maximum = host === 'local' ? 180 : 86_400;
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > maximum) {
    throw new Error(`GAIA_CODE_CHECK_TIMEOUT_SECONDS must be between 1 and ${maximum} on this host`);
  }
  return seconds * 1000;
}

export function checkoutCapacity() {
  const size = Number(process.env.GAIA_CODE_CHECKOUT_MIB ?? 1024);
  if (!Number.isSafeInteger(size) || size < 16 || size > 1048576)
    throw new Error('Invalid GAIA_CODE_CHECKOUT_MIB');
  return size;
}

// Run inside an empty, disposable work directory. The manifest selects authorized
// paths. Git headers and lengths are verified before writing each regular file.
const receiver = String.raw`
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const block=Buffer.allocUnsafe(65536);
let cursor=0,end=0;
function fill(){
  if(cursor<end)return;
  cursor=0;
  end=fs.readSync(0,block,0,block.length,null);
  if(!end)throw Error('Incomplete checkout');
}
function line(){
  let value='';
  for(;;) {
    fill();
    let i=cursor;
    while(i<end && block[i]!==10)i++;
    value+=block.toString('ascii',cursor,i);
    if(value.length>256)throw Error('Invalid header');
    cursor=i;
    if(i<end){cursor++;return value}
  }
}
function copy(length,consume){
  if(!Number.isSafeInteger(length)||length<0)throw Error('Invalid length');
  while(length){
    fill();
    const n=Math.min(end-cursor,length);
    consume(block.subarray(cursor,cursor+n));
    cursor+=n;
    length-=n;
  }
}
const header=Buffer.alloc(Number(line()));
let at=0;
copy(header.length,b=>{b.copy(header,at);at+=b.length});
const {entries,command,timeout}=JSON.parse(header.toString());
for(const {path:file,mode,hash} of entries){
  const [oid,type,len]=line().split(' ');
  if(oid!==hash||type!=='blob'||!len||path.isAbsolute(file)||file.split('/').some(p=>!p||p==='..'||p==='.'||p==='.git'))throw Error('Invalid source');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const fd=fs.openSync(file,'wx',mode==='100755'?0o755:0o644);
  try{copy(Number(len),b=>fs.writeFileSync(fd,b))}finally{fs.closeSync(fd)}
  if(line()!=='')throw Error('Invalid blob terminator');
}
if(line()!=='complete')throw Error('Transfer aborted');
if(command!==undefined) {
  const result = cp.spawnSync('/bin/sh', ['-c', command], {
    encoding: 'utf8',
    timeout,
    killSignal: 'SIGKILL',
    maxBuffer: 128 * 1024,
    env: { HOME: '/tmp', PATH: process.env.PATH, CI: 'true', TERM: 'dumb' },
  });
  let message = '';
  if (result.error?.code === 'ETIMEDOUT') message = '\nCommand timed out after ' + timeout / 1000 + ' seconds.';
  else if (result.error?.code === 'ENOBUFS') message = '\nCommand exceeded the output limit.';
  else if (result.error) message = '\nUnable to run command.';
  process.stdout.write(JSON.stringify({
    output: ((result.stdout || '') + (result.stderr || '') + message).slice(-16000),
    exitCode: result.error ? 1 : result.status ?? 1,
  }));
}
`;

type Transfer = {
  root: string;
  entries: CheckoutEntry[];
  command?: string;
  checkHost?: 'managed' | 'local';
  docker: string[];
  gitEnv: NodeJS.ProcessEnv;
  dockerEnv: NodeJS.ProcessEnv;
  signal?: AbortSignal;
};

// The pipe carries the manifest followed by cat-file's length-delimited stream.
// Withhold the final record until Git exits successfully. No checkout bind mounts.
export async function transferCheckout(options: Transfer): Promise<Buffer> {
  const { root: cwd, entries, command, signal } = options;
  signal?.throwIfAborted();
  for (const entry of entries) {
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(entry.hash) || !/^100(?:644|755)$/.test(entry.mode))
      throw new Error('Invalid checkout entry');
  }
  const timeout = options.checkHost ? checkTimeoutMs(options.checkHost) : 30_000;
  const manifest = Buffer.from(JSON.stringify({ entries, command, timeout }));
  const stop = new AbortController();
  const common = {
    cwd,
    signal: signal ? AbortSignal.any([signal, stop.signal]) : stop.signal,
    windowsHide: true,
  };
  // Resolve both before opening either pipe so a missing CLI does not leave a reader running.
  const docker = hostExecutable('docker', cwd);
  const read = spawn(hostExecutable('git', cwd), ['cat-file', '--batch'], {
    ...common,
    env: options.gitEnv,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const gitDone = once(read, 'close').then(([code]) => {
    if (code !== 0) throw new Error('Unable to read checkout');
  });
  const dest = execFile(docker, [...options.docker, '-e', receiver], {
    ...common,
    env: options.dockerEnv,
    timeout: checkoutTransferMs + (options.checkHost ? timeout : 0),
    maxBuffer: 512 * 1024,
    encoding: 'buffer',
  });
  const finished = new Promise<Buffer>((resolve, reject) => {
    const result: Buffer[] = [];
    let total = 0;
    dest.stdout!.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total <= 512 * 1024) result.push(chunk);
    });
    dest.once('error', reject);
    dest.once('close', (code) => {
      if (code !== 0 || total > 512 * 1024)
        reject(new Error('Checkout transfer failed. Check Docker resources and GAIA_CODE_CHECKOUT_MIB.'));
      else resolve(Buffer.concat(result));
    });
  });
  function* requests() {
    for (let i = 0; i < entries.length; i += 1024)
      yield entries
        .slice(i, i + 1024)
        .map((e) => e.hash + '\n')
        .join('');
  }
  async function* contents() {
    yield Buffer.from(manifest.length + '\n');
    yield manifest;
    yield* read.stdout;
    await gitDone;
    yield Buffer.from('complete\n');
  }
  try {
    const [output] = await Promise.all([
      finished,
      gitDone,
      pipeline(requests(), read.stdin),
      pipeline(contents(), dest.stdin!),
    ]);
    return output;
  } finally {
    stop.abort();
  }
}

export type FileWindow = { limit: number; q: string; cursor?: string; session: string };

export type FilePage = { files: string[]; next?: string; stale?: boolean };

export function fileWindow(entries: Pick<CheckoutEntry, 'path' | 'hash'>[], page: FileWindow): FilePage {
  const { limit, q, cursor, session } = page;
  if (!Number.isInteger(limit) || limit < 1 || limit > 500 || typeof q !== 'string' || q.length > 512)
    throw new Error('Invalid file page');
  const digest = createHash('sha256').update(JSON.stringify([session, q, limit]));
  const search = q.toLowerCase();
  const start = cursor ? Number(cursor.split('.')[0]) : 0;
  const files: string[] = [];
  let count = 0;
  for (const entry of entries) {
    digest.update(entry.path).update('\0').update(entry.hash).update('\0');
    if (!entry.path.toLowerCase().includes(search)) continue;
    if (count++ >= start && files.length < limit) files.push(entry.path);
  }
  const revision = digest.digest('base64url');
  if (
    cursor &&
    (!Number.isSafeInteger(start) ||
      start <= 0 ||
      start >= count ||
      start % limit !== 0 ||
      cursor !== start + '.' + revision)
  )
    return { files: [], stale: true };
  return count > start + limit ? { files, next: start + limit + '.' + revision } : { files };
}

// Resolve only a range from a complete regenerated comparison. No patch bytes,
// filenames or command switches from the client are passed through to Git.
export function stagePatch(
  review: {
    base?: string;
    revision: string;
    diff: string;
    truncated: boolean;
    files: readonly { path: string; status: string }[];
  },
  path: string,
  selection: string,
) {
  if (!review.base || review.truncated) throw new Error('Complete comparison required');
  const file = review.files.findIndex((f) => f.path === path && f.status === 'M');
  // Git separates records with LF. JS multiline anchors also match CR and
  // Unicode separators that can legitimately occur inside a changed line.
  const chunks = review.diff.split(/(?<=\n)(?=diff --git )/);
  if (file < 0 || chunks.length !== review.files.length) throw new Error('File comparison changed');
  const patch = chunks[file];
  const [metadata, ...hunks] = patch.split(/(?<=\n)(?=@@ -)/);
  if (
    !metadata.startsWith('diff --git ') ||
    /^(old mode |new mode |rename |Binary )/m.test(metadata) ||
    patch.includes('\uFFFD') ||
    !metadata.includes('\n+++ ') ||
    !metadata.includes('\n--- ')
  )
    throw new Error('Use file staging for this change');
  const selected = hunks.find((h) => {
    const range = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(h)?.[0];
    return range && selection === review.base + ':' + review.revision + ':' + range;
  });
  if (!selected) throw new Error('Change is no longer in this comparison');
  return metadata + selected;
}
