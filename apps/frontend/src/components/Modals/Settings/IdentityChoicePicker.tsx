import { useId, useState } from 'react';
import { Menu, MenuItem } from '@mui/material';
import CheckRounded from '@mui/icons-material/CheckRounded';
import KeyboardArrowDownRounded from '@mui/icons-material/KeyboardArrowDownRounded';

interface Choice {
  value: string;
  label: string;
  disabled?: boolean;
}

interface Props {
  id: string;
  label: string;
  value: string;
  choices: Choice[];
  disabled?: boolean;
  onChange: (value: string) => void;
}

export function IdentityChoicePicker({ id, label, value, choices, disabled, onChange }: Readonly<Props>) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const menuId = useId();
  const selectedLabel = choices.find((choice) => choice.value === value)?.label ?? 'Loading destination…';
  return (
    <>
      <label className="form-label" id={id + '-label'} htmlFor={id}>
        {label}
      </label>
      <button
        id={id}
        type="button"
        className="identity-picker"
        value={value}
        aria-labelledby={id + '-label ' + id + '-value'}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        aria-controls={anchor ? menuId : undefined}
        aria-disabled={disabled || undefined}
        onClick={(e) => {
          if (!disabled) setAnchor(e.currentTarget);
        }}
        onKeyDown={(e) => {
          if (!disabled && !e.repeat && ['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(e.key)) {
            e.preventDefault();
            setAnchor(e.currentTarget);
          }
        }}
      >
        <span id={id + '-value'}>{selectedLabel}</span>
        <KeyboardArrowDownRounded aria-hidden="true" fontSize="small" />
      </button>
      <Menu
        transitionDuration={0}
        anchorEl={anchor}
        open={!!anchor}
        onClose={() => setAnchor(null)}
        container={anchor?.closest<HTMLElement>('.App') ?? undefined}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
        slotProps={{
          paper: { className: 'identity-picker-menu', sx: { width: anchor?.offsetWidth } },
          list: { id: menuId, 'aria-label': label },
        }}
      >
        {choices.map((choice) => (
          <MenuItem
            key={choice.value}
            role="menuitemradio"
            selected={choice.value === value}
            aria-checked={choice.value === value}
            disabled={choice.disabled}
            onClick={() => {
              setAnchor(null);
              if (choice.value !== value) onChange(choice.value);
            }}
          >
            <span>{choice.label}</span>
            {choice.value === value && <CheckRounded aria-hidden="true" fontSize="small" />}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
