import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import ts from 'typescript';

// Commands and paths are fixed. File bytes are always encoded separately.
const broken = 'exports.day = iso => iso.slice(0, 10);\n';
const tests = `const { day } = require('./calendar.js');
const assert = require('node:assert/strict');
const test = require('node:test');
test('New York calendar days across daylight saving', () => {
  assert.equal(day('2026-01-01T04:30:00Z'), '2025-12-31');
  assert.equal(day('2026-07-01T04:30:00Z'), '2026-07-01');
});
`;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const write = (text: string, file: string) =>
  `printf %s '${Buffer.from(text).toString('base64')}' | base64 -d > ${file}`;

const verify = `git rev-parse HEAD
[ -z "$(git remote)" ]
[ "$(git branch --show-current)" = develop ]
git diff --cached --exit-code --quiet
git ls-files
cat calendar.js calendar.test.js
echo '--- tests ---'
node --test calendar.test.js 2>&1 && echo 'CHECK=passed' || echo 'CHECK=failed'
echo '--- diff ---'
git --no-pager diff --no-color HEAD
echo '--- end ---'
git status --short`;

export const reproduce = `set -e
mkdir calendar
cd calendar
git init -q -b develop
${write(broken, 'calendar.js')}
${write(tests, 'calendar.test.js')}
git add calendar.js calendar.test.js
git -c user.name=Fixture -c user.email=fixture@example.test commit -qm "Calendar baseline"
${verify}`;

export const rerun = `set -e
cd calendar
${verify}`;

export const fixturePatch = `exports.day = iso => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'
}).format(new Date(iso));`;

// Require a single pure date-formatting expression in this deliberately narrow
// spike. Never evaluate model-authored JavaScript in the backend process.
export function repair(source: string) {
  assert(typeof source === 'string' && source.length > 0 && source.length <= 1024);
  const file = ts.createSourceFile('calendar.js', source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  assert.equal(file.statements.length, 1);
  const statement = file.statements[0];
  assert(ts.isExpressionStatement(statement));
  const assignment = statement.expression;
  assert(ts.isBinaryExpression(assignment) && assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken);
  assert.equal(assignment.left.getText(file), 'exports.day');
  const fn = assignment.right;
  assert(
    ts.isArrowFunction(fn) &&
      !fn.modifiers &&
      fn.parameters.length === 1 &&
      fn.parameters[0].getText(file) === 'iso',
  );
  const expr = fn.body;
  assert(ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression));
  assert.equal(expr.expression.name.text, 'format');
  assert.equal(expr.arguments.length, 1);
  const date = expr.arguments[0];
  assert(
    ts.isNewExpression(date) &&
      date.expression.getText(file) === 'Date' &&
      date.arguments?.length === 1 &&
      date.arguments[0].getText(file) === 'iso',
  );
  const format = expr.expression.expression;
  assert(
    ts.isNewExpression(format) &&
      format.expression.getText(file) === 'Intl.DateTimeFormat' &&
      format.arguments?.length === 2,
  );
  const [locale, options] = format.arguments;
  assert(ts.isStringLiteral(locale) && ts.isObjectLiteralExpression(options));
  const keys = new Set(['timeZone', 'year', 'month', 'day']);
  for (const property of options.properties) {
    assert(
      ts.isPropertyAssignment(property) &&
        (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)),
    );
    assert(keys.delete(property.name.text) && ts.isStringLiteral(property.initializer));
  }
  assert.equal(keys.size, 0);
  // Emit only the inspected tree. Discard comments, recovery text and trivia.
  const fixed = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed }).printFile(file);
  return String.raw`set -e
cd calendar
printf '%s  calendar.js\n' '${digest(broken)}' | sha256sum -c - >/dev/null
${write(fixed, 'calendar.js')}
${verify}`;
}

export function evidence(stdout: string) {
  const [source, rest] = stdout.split('--- tests ---');
  const [report, changes] = rest?.split('--- diff ---') ?? [];
  const [diff, status] = changes?.split('--- end ---') ?? [];
  const base = source.trim().split(/\s/)[0];
  assert(source.includes('calendar.js') && source.includes('calendar.test.js'));
  assert.match(base, /^[a-f0-9]{40}$/);
  assert(report && diff !== undefined && status !== undefined, 'Incomplete evidence');
  assert.match(report, /CHECK=(passed|failed)/);
  assert.equal(status.trim(), diff.trim() ? 'M calendar.js' : '');
  return {
    base,
    revision: digest(base + diff),
    diff: diff.trim(),
    truncated: false,
    checks: [
      {
        name: 'New York calendar days',
        status: report.includes('CHECK=passed') ? 'passed' : 'failed',
        output: report.trim(),
      },
    ],
  };
}
