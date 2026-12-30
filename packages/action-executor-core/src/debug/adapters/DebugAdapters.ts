import { guestStorage } from './GuestStorage.js';
import { allowedPath, field, requireCode } from '../Guard.js';

const common = ['threads', 'variables', 'watches', 'conditional'];
const managed = [...common, 'exceptions'];
const definitions = [
  ['node', 'Node.js', ['.js', '.mjs', '.cjs'], managed, true],
  ['python', 'Python', ['.py'], managed, true],
  ['typescript', 'TypeScript', ['.ts', '.tsx', '.mts', '.cts'], managed, true],
  [
    'browser',
    'Chromium',
    ['.tsx', '.jsx', '.js', '.ts', '.html'],
    [...managed, 'browser', 'browserInput', 'browserViewport'],
    false,
  ],
  ['dotnet', '.NET · Debug', ['.csproj', '.dll', '.cs'], managed, true],
  ['dotnet-release', '.NET · Release', ['.csproj', '.cs'], managed, true],
  ['go', 'Go', ['.go'], common, true],
  ['cpp', 'C and C++', ['.c', '.cpp', '.cc', '.cxx'], common, false],
  ['rust', 'Rust', ['.rs'], common, true],
  ['java', 'Java', ['.java'], ['threads', 'variables', 'watches'], false],
] as const;

export type AdapterId = (typeof definitions)[number][0];

export function catalog() {
  return definitions.flatMap(([id, label, extensions, features, tests]) => {
    const legacy = id === 'node' || id === 'python';
    const family =
      (
        {
          'dotnet-release': 'dotnet',
          cpp: 'native',
          rust: 'native',
          go: 'native',
          typescript: 'web',
          browser: 'web',
          java: 'jvm',
        } as Record<string, string>
      )[id] ?? id;
    const image =
      (id === 'typescript' && process.env.GAIA_CODE_DEBUG_TYPESCRIPT_IMAGE) ||
      process.env['GAIA_CODE_DEBUG_' + family.toUpperCase() + '_IMAGE'] ||
      (legacy ? process.env.GAIA_CODE_DEBUG_IMAGE : undefined);
    if (!image) return [];
    requireCode(/^(?:[\w./:-]+@)?sha256:[a-f0-9]{64}$/.test(image), 'Invalid adapter image', 503);
    const descriptor = {
      id,
      label,
      extensions,
      features: tests ? [...features, 'tests'] : [...features],
      modes: tests ? ['run', 'test'] : ['run'],
    };
    return [{ descriptor, image }];
  });
}

export function launchSettings(input: Record<string, unknown>) {
  const path = field(input.path, 511);
  const runtime = field(input.runtime, 24);
  const mode = input.mode ?? 'run';
  const spec = definitions.find(([id]) => id === runtime);
  requireCode(
    spec &&
      allowedPath(path) &&
      spec[2].some((suffix) => path.endsWith(suffix)) &&
      (mode === 'run' || (mode === 'test' && spec[4])),
    'Choose a compatible debugger and entry file',
    422,
  );
  return { runtime: spec[0], mode, path };
}

export function adapterArgs(runtime: string, port: number, child: boolean, bridge: string) {
  if (runtime === 'browser') return ['node', '/opt/web/browser.cjs'];
  if (runtime.startsWith('dotnet')) return ['/opt/netcoredbg/netcoredbg', '--interpreter=vscode'];
  if (runtime === 'cpp' || runtime === 'rust') return ['lldb-dap-19'];
  if (runtime === 'java') return ['java', '-cp', '/opt/java/*:/opt/java', 'Server'];
  if (runtime === 'go') return ['node', '-e', bridge, String(port), 'go'];
  if (port) return ['node', '-e', bridge, String(port), child ? 'attach' : 'launch'];
  return ['python3', '-Xfrozen_modules=off', '-P', '-m', 'debugpy.adapter'];
}

export function configuration(runtime: string, path: string, test: boolean, assembly?: string) {
  const program = '/work/' + path;
  const common = {
    request: 'launch',
    name: runtime,
    program,
    cwd: '/work',
    console: 'internalConsole',
    stopOnEntry: true,
  };
  switch (runtime) {
    case 'dotnet-release':
    case 'dotnet':
      return {
        ...common,
        type: 'coreclr',
        justMyCode: runtime !== 'dotnet-release',
        program: path.endsWith('.dll') ? program : guestStorage.dotnet + '/' + (assembly ?? 'Program.dll'),
        ...(test ? { args: ['--no-progress'] } : {}),
      };
    case 'go':
      return { ...common, type: 'go', mode: 'exec', program: '/build/program' };
    case 'rust':
    case 'cpp':
      return {
        ...common,
        type: 'lldb',
        program: '/build/program',
        disableASLR: false,
        initCommands: ['settings set target.disable-aslr false'],
      };
    case 'java':
      return {
        ...common,
        type: 'java',
        mainClass: path.slice(0, -5).replaceAll('/', '.'),
        classPaths: [guestStorage.java],
        sourcePaths: ['/work'],
        encoding: 'UTF-8',
      };
    case 'browser':
      return { ...common, type: 'browser', path };
    case 'python':
      return {
        ...common,
        type: 'debugpy',
        subProcess: false,
        justMyCode: true,
        redirectOutput: true,
        ...(test ? { program: undefined, module: 'unittest', args: [path] } : {}),
      };
    default:
      return {
        ...common,
        type: 'pwa-node',
        outputCapture: 'std',
        sourceMaps: true,
        autoAttachChildProcesses: false,
        ...(test ? { runtimeArgs: ['--test', '--test-isolation=none'] } : {}),
        ...(runtime === 'typescript'
          ? {
              program: guestStorage.typescript + '/' + path.replace(/\.([mc])?tsx?$/, '.$1js'),
              outFiles: ['js', 'mjs', 'cjs'].map((ext) => guestStorage.typescript + '/**/*.' + ext),
              resolveSourceMapLocations: [guestStorage.typescript + '/**'],
            }
          : {}),
      };
  }
}

// Arguments are passed directly to guest processes. No project command is run on the host.
export function buildArgs(runtime: string, path: string, test: boolean): string[] | undefined {
  const source = '/work/' + path;
  switch (runtime) {
    case 'typescript':
      return ['node', '/opt/web/transpile.cjs', path];
    case 'dotnet-release':
    case 'dotnet':
      return [
        'node',
        '/opt/compile.cjs',
        path,
        runtime === 'dotnet-release' ? 'Release' : 'Debug',
        test ? 'test' : 'run',
      ];
    case 'cpp':
      return [path.endsWith('.c') ? 'clang-19' : 'clang++-19', '-O0', '-g', source, '-o', '/build/program'];
    case 'rust':
      return ['rustc', '--edition=2021', '-g', ...(test ? ['--test'] : []), source, '-o', '/build/program'];
    case 'go':
      return [
        'go',
        ...(test ? ['test', '-c'] : ['build']),
        '-gcflags=all=-N -l',
        '-o',
        '/build/program',
        source,
      ];
    case 'java':
      return ['javac', '-g', '-d', guestStorage.java, '-sourcepath', '/work', source];
    default:
      return undefined;
  }
}
