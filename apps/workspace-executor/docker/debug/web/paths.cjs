const { posix } = require('node:path');

// The checkout archive contains only regular files with repository-relative names.
// Reject invalid paths before handing them to the compiler or the preview server.
function projectPath(file) {
  if (
    typeof file !== 'string' ||
    file.length > 511 ||
    /[\\:]/.test(file) ||
    Array.from(file).some((ch) => ch.charCodeAt(0) < 32) ||
    file.split('/').some((part) => !part || part === '.' || part === '..')
  ) {
    throw Error('Invalid project file');
  }
  return posix.join('/work', file);
}

module.exports = { projectPath };
