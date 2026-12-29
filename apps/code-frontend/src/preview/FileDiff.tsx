import { scrollRegion } from '@gaia-framework/code-preview-client/react';
import { useMemo } from 'react';
import { createTwoFilesPatch } from 'diff';
import { parseDiff, type Patch } from '@gaia-framework/code-preview-client';
import type { EditBuffer } from '../state/drafts';
import { FileChanges, Stats } from '../components/review/Changes';

type Props = { file: EditBuffer['file']; text: string; patch?: Patch; changed: boolean; truncated: boolean };

export default function FileDiff({ file, text, patch, changed, truncated }: Props) {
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
    <div className="document-diff" role="region" aria-label="File changes" ref={scrollRegion}>
      <div className="file-heading">
        {changed ? 'Unsaved edits' : 'Saved branch changes'}
        {current && <Stats files={[current]} />}
      </div>
      {!changed && truncated && <p role="status">Only part of this comparison is available.</p>}
      {current ? (
        <FileChanges file={current} />
      ) : (
        <p role="status">
          {changed
            ? 'This comparison is too large. Open Source to review your edits.'
            : 'No changes in this view.'}
        </p>
      )}
    </div>
  );
}
