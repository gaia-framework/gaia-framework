const assert = require('node:assert/strict');
const { test } = require('node:test');
const { projectPath } = require('./paths.cjs');

test('preview and transpiler accept repository-relative files on the guest', () => {
  assert.equal(projectPath('app/a b/index.tsx'), '/work/app/a b/index.tsx');
  assert.equal(projectPath('src/.well-known/index.html'), '/work/src/.well-known/index.html');
});

test('project paths must be canonical and inside the guest checkout', () => {
  for (const input of [undefined, '', '..', '../a', 'src/../a', 'a//b', '/a', 'a\\b', 'C:/a', 'a\nb']) {
    assert.throws(() => projectPath(input), /Invalid project file/);
  }
});
