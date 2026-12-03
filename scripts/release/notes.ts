import { readChangesets } from '@changesets/read';
import { pathToFileURL } from 'node:url';

export async function changesetState() {
  const notes = await readChangesets(process.cwd());
  if (notes.some(note => !note.id.startsWith('pre/'))) return 'pending';
  return notes.length ? 'prerelease' : 'empty';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(await changesetState());
}
