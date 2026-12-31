import { useId, useState } from 'react';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import { FiChevronDown, FiFileText } from 'react-icons/fi';

interface Props {
  busy: boolean;
  pinned: boolean;
  retired: boolean;
  inspect: () => void;
  correct: () => void;
  togglePin: () => void;
  toggleRetired: () => void;
  share?: () => void;
  forget: () => void;
}

export function IdentityJournalActions({
  busy,
  pinned,
  retired,
  inspect,
  correct,
  togglePin,
  toggleRetired,
  share,
  forget,
}: Readonly<Props>) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const menuId = useId();
  const select = (action: () => void) => {
    setAnchor(null);
    action();
  };
  return (
    <div className="identity-entry-actions">
      <button type="button" disabled={busy} className="identity-evidence-action" onClick={inspect}>
        <FiFileText aria-hidden="true" /> Evidence and changes
      </button>
      <button
        type="button"
        disabled={busy}
        className="identity-manage-action"
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        aria-controls={anchor ? menuId : undefined}
        onClick={(event) => setAnchor(event.currentTarget)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            setAnchor(event.currentTarget);
          }
        }}
      >
        Manage entry <FiChevronDown aria-hidden="true" />
      </button>
      <Menu
        open={!!anchor}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        transitionDuration={0}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
        slotProps={{
          paper: { className: 'identity-picker-menu identity-manage-menu' },
          list: { id: menuId, 'aria-label': 'Manage entry' },
        }}
      >
        <MenuItem onClick={() => select(correct)}>Correct</MenuItem>
        <MenuItem onClick={() => select(togglePin)}>{pinned ? 'Unpin' : 'Pin'}</MenuItem>
        <MenuItem onClick={() => select(toggleRetired)}>{retired ? 'Restore' : 'Retire'}</MenuItem>
        {share && <MenuItem onClick={() => select(share)}>Share with GAIA</MenuItem>}
        <MenuItem className="identity-forget-action" onClick={() => select(forget)}>
          Forget
        </MenuItem>
      </Menu>
    </div>
  );
}
