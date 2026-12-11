import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { IdentityChoicePicker } from './IdentityChoicePicker';

it('opens from the keyboard, marks the saved option and skips unavailable choices', async () => {
  const updated = vi.fn();
  function Screen() {
    const [value, setValue] = useState('personal');
    return (
      <IdentityChoicePicker
        id="scope"
        label="Destination"
        value={value}
        choices={[
          { value: 'personal', label: 'Personal' },
          { value: 'blocked', label: 'Unavailable', disabled: true },
          { value: 'project', label: 'Project' },
        ]}
        onChange={(next) => {
          setValue(next);
          updated(next);
        }}
      />
    );
  }
  render(<Screen />);
  const trigger = screen.getByRole('button', { name: 'Destination Personal' });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  const current = await screen.findByRole('menuitemradio', { name: 'Personal', checked: true });
  expect(screen.getByRole('menuitemradio', { name: 'Unavailable' }).getAttribute('aria-disabled')).toBe(
    'true',
  );
  fireEvent.keyDown(current, { key: 'ArrowDown' });
  const available = screen.getByRole('menuitemradio', { name: 'Project' });
  await waitFor(() => expect(document.activeElement).toBe(available));
  fireEvent.click(available);
  expect(updated).toHaveBeenCalledWith('project');
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(trigger.textContent).toContain('Project');
});
