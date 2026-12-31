import { TurnPopover } from '@gaia-framework/code-preview-client/react';
import type { ReactNode } from 'react';
import { FiChevronDown, FiGitCommit, FiMessageSquare, FiPlay, FiRotateCcw, FiUpload } from 'react-icons/fi';
import { checkAction, type ReviewAction } from './actions';

type Props = {
  primary: Exclude<ReviewAction, 'comment' | 'restore'>;
  canRestore: boolean;
  hasResults: boolean;
  dirty: boolean;
  checksAvailable: boolean;
  choose: (action: ReviewAction) => void;
  children?: ReactNode;
};

export function ReviewActions({
  primary,
  canRestore,
  hasResults,
  dirty,
  checksAvailable,
  choose,
  children,
}: Readonly<Props>) {
  const actions = {
    comment: { label: 'Add note', Icon: FiMessageSquare },
    restore: { label: 'Restore', Icon: FiRotateCcw },
    rerun: { label: checkAction(hasResults), Icon: FiPlay },
    commit: { label: 'Commit', Icon: FiGitCommit },
    push: { label: 'Push', Icon: FiUpload },
  };

  function button(action: ReviewAction) {
    const { Icon, label } = actions[action];
    const blocked = (dirty && action !== 'comment') || (action === 'rerun' && !checksAvailable);
    return (
      <button
        type="button"
        disabled={blocked}
        title={blocked && dirty ? 'Save or discard your edits first' : undefined}
        onClick={(event) => {
          event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover();
          choose(action);
        }}
      >
        <Icon aria-hidden /> {label}
      </button>
    );
  }

  return (
    <fieldset className="review-actions" aria-label="Revision actions">
      {children}
      {primary === 'rerun' && !canRestore ? button('comment') : (
        <TurnPopover
          label="More review actions"
          disabled={false}
          trigger={<>More <FiChevronDown aria-hidden /></>}
        >
          {primary !== 'rerun' && button(primary)}
          {button('comment')}
          {canRestore && button('restore')}
        </TurnPopover>
      )}
      {checksAvailable && button('rerun')}
    </fieldset>
  );
}
