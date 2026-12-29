import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';

// Do not search the working directory or PATH for an executable. Docker
// Desktop, distribution packages and the Homebrew CLI install here.
const candidates = process.platform === 'win32'
  ? ['C:/Program Files/Docker/Docker/resources/bin/docker.exe']
  : [
      '/usr/bin/docker',
      '/usr/local/bin/docker',
      '/snap/bin/docker',
      '/opt/homebrew/bin/docker',
      '/Applications/Docker.app/Contents/Resources/bin/docker',
    ];
function resolveDocker(): string {
  const executable = candidates.find(existsSync);
  if (!executable) throw new Error('Install the Docker CLI in a standard system location.');
  return executable;
}

function imageDigest(executable: string, image: string): string {
  const digest = execFileSync(executable, ['image', 'inspect', '--format', '{{.Id}}', '--', image], {
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
  }).trim();
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) throw new Error('Cannot resolve image');
  return digest;
}

const docker = resolveDocker();

const install = process.argv[2] === '--install';
const images = process.argv.slice(install ? 3 : 2);
if (!images.length || images.some((image) => !/^[A-Za-z0-9][A-Za-z0-9./_:@-]*$/.test(image))) {
  throw new Error('Pass locally available Node 24 image references to qualify.');
}

const dir = mkdtempSync(join(tmpdir(), 'gaia-linux-'));
try {
  const file = join(dir, 'agent.cjs');
  await build({
    absWorkingDir: parse(process.cwd()).root,
    entryPoints: [fileURLToPath(new URL('../../../src/index.ts', import.meta.url))],
    outfile: file,
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'cjs',
  });
  if (install) {
    copyFileSync(createRequire(import.meta.url).resolve('postject'), join(dir, 'postject.cjs'));
    mkdirSync(join(dir, 'systemd'));
    mkdirSync(join(dir, 'test'));
    for (const name of ['package.sh', 'test/test-installed.sh', 'systemd/gaia-code-agent.service']) {
      writeFileSync(
        join(dir, name),
        readFileSync(new URL('../' + name, import.meta.url), 'utf8').replaceAll(
          '\r\n',
          '\n',
        ),
      );
    }
  }
  for (const image of images) {
    const digest = imageDigest(docker, image);
    console.log(image, digest);
    if (install) {
      execFileSync(
        docker,
        [
          'run',
          '--rm',
          '--network=none',
          '--security-opt=no-new-privileges',
          '-e',
          'GAIA_INSTALL_TEST=isolated',
          '--mount',
          'type=bind,source=' + dir + ',target=/qa,readonly',
          '--entrypoint',
          '/bin/sh',
          digest,
          '/qa/test/test-installed.sh',
        ],
        { stdio: 'inherit', timeout: 180000, windowsHide: true },
      );
      continue;
    }
    execFileSync(
      docker,
      [
        'run',
        '--rm',
        '--network=none',
        '--user',
        '1000:1000',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges',
        '--read-only',
        '--tmpfs',
        '/tmp:rw,size=64m',
        '--mount',
        'type=bind,source=' + file + ',target=/agent.cjs,readonly',
        '-e',
        'HOME=/tmp',
        '--entrypoint',
        '/bin/sh',
        digest,
        '-ec',
        `
 . /etc/os-release
 echo "$PRETTY_NAME $(uname -m)"
 node /agent.cjs --capabilities-json | node -e 'const c=JSON.parse(require("fs").readFileSync(0));if(!c.signedCodeWorkspace||!c.requireCodeOnly)process.exit(1)'
 if node /agent.cjs --require-code-only >/dev/null 2>&1;then exit 1;fi
 if ! command -v git >/dev/null; then echo "Startup only. Git absent.";exit 0;fi
 cd /tmp
 mkdir -m 700 conf work
 git init -q -b develop repo
 git -C repo -c user.name=QA -c user.email=qa@example.invalid commit -qm Initial --allow-empty
 node /agent.cjs --code-config /tmp/conf/code.json --code-grant sample --repository /tmp/repo --branch develop --worktrees /tmp/work
 test "$(stat -c %a conf/code.json)" = 600
 node /agent.cjs --code-config /tmp/conf/code.json --code-revoke sample
 node -e 'if(Object.keys(require("/tmp/conf/code.json").grants).length)process.exit(1)'
 echo "Grant and revoke passed."
 `,
      ],
      { stdio: 'inherit', timeout: 60000, windowsHide: true },
    );
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
