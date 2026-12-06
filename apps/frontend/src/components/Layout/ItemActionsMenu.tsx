import { useId, useState } from 'react';
import { Menu, MenuItem } from '@mui/material';
import MoreHorizIcon from '@mui/icons-material/MoreHoriz';
import { useTheme } from '../../hooks/useTheme';

interface Action {
  label: string;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}

export default function ItemActionsMenu({ name, actions }: Readonly<{ name: string; actions: Action[] }>) {
  const { theme } = useTheme();
  const id = useId();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  return (
    <>
      <button type="button" className="btn btn-outline-secondary" style={{ minWidth: 44, minHeight: 44 }}
        aria-label={`More actions for ${name}`} aria-haspopup="menu" aria-expanded={Boolean(anchor)}
        aria-controls={anchor ? id : undefined} onClick={event => setAnchor(event.currentTarget)}>
        <MoreHorizIcon fontSize="small" />
      </button>
      <Menu container={anchor?.closest<HTMLElement>('.App') ?? undefined} data-bs-theme={theme} anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{
          paper: {
            sx: {
              backgroundImage: 'none',
              bgcolor: 'var(--shell-elevated, var(--bs-body-bg))',
              color: 'var(--shell-text, var(--bs-body-color))',
              border: '1px solid var(--shell-border-strong, var(--bs-border-color))',
              borderRadius: '10px',
            },
          },
          list: { id, 'aria-label': `Actions for ${name}` },
        }}>
        {actions.map(action => (
          <MenuItem key={action.label} disabled={action.disabled}
            sx={{ minHeight: 44, color: action.danger ? 'var(--shell-danger, var(--bs-danger-text-emphasis))' : 'inherit',
              '&:hover, &.Mui-focusVisible': { bgcolor: 'var(--shell-hover, var(--bs-tertiary-bg))' } }}
            onClick={() => { setAnchor(null); action.onSelect(); }}>
            {action.label}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
