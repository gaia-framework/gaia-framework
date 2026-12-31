import { scrollRegion } from '@gaia-framework/code-preview-client/react';
import { useMemo } from 'react';
import { createTwoFilesPatch } from 'diff';
import { parseDiff, type Patch } from '@gaia-framework/code-preview-client';
import type { EditBuffer } from '../state/drafts';
import { FileChanges, Stats } from '../components/review/Changes';

type Props = { file: EditBuffer['file']; text: string; patch?: Patch; changed: boolean; truncated: boolean };

export default function FileDiff({ file, text, patch, changed, truncated }: Readonly<Props>) {
  const current = useMemo(() => {
    if (!changed) return patch;
    const diff = createTwoFilesPatch('before', 'after', file.content, text, undefined, undefined, {
      timeout: 120,
    });
    if (diff === undefined) return;
    return parseDiff({
      revision: file.revision,
      diff,
      checks: [],
      truncated: false,
      files: [{ path: file.path, status: file.revision === 'new' ? 'A' : 'M' }],
    })[0];
  }, [file, text, patch, changed]);
  return (
    <section className="document-diff" aria-label="File changes" ref={scrollRegion}>
      <div className="file-heading">
        {changed ? 'Unsaved edits' : 'Saved branch changes'}
        {current && <Stats files={[current]} />}
      </div>
      {!changed && truncated && (
        <p><output>Only part of this comparison is available.</output></p>
      )}
      {current ? (
        <FileChanges file={current} />
      ) : (
        <p>
          <output>
            {changed
              ? 'This comparison is too large. Open Source to review your edits.'
              : 'No changes in this view.'}
          </output>
        </p>
      )}
    </section>
  );
}
