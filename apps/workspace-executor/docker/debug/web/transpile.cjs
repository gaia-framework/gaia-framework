const ts = require('typescript');
const path = require('node:path');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { projectPath } = require('./paths.cjs');

const entry = projectPath(process.argv[2]);
if (!/\.(?:ts|tsx|mts|cts)$/.test(entry)) throw Error('Expected a TypeScript file');

// One build per disposable guest. Never follow a pre-existing output directory.
const target = path.join(tmpdir(), 'generated');
fs.mkdirSync(target, { mode: 0o700 });

const program = ts.createProgram([entry], {
  sourceMap: true,
  jsx: ts.JsxEmit.ReactJSX,
  inlineSources: true,
  noCheck: true,
  skipLibCheck: true,
  rootDir: '/work',
  outDir: target,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
});
if (program.emit().emitSkipped) throw Error('TypeScript compilation failed');
const pkg = fs.existsSync('/work/package.json')
  ? JSON.parse(fs.readFileSync('/work/package.json', 'utf8'))
  : {};
fs.writeFileSync(
  path.join(target, 'package.json'),
  JSON.stringify({ type: pkg.type === 'module' ? 'module' : 'commonjs' }),
  { flag: 'wx', mode: 0o600 },
);
fs.symlinkSync(
  fs.existsSync('/work/node_modules') ? '/work/node_modules' : '/opt/web/node_modules',
  path.join(target, 'node_modules'),
);
