import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { SpokenSettings } from './Horizon';

const prefs = { voice: true, level: 'balanced' as const, dailyLimit: 3 };

it('allows opting out while the server has paused voice offers', () => {
  const change = vi.fn();
  const options = { available: false, prefs, change, busy: false };
  const view = render(<SpokenSettings {...options} data={{ spokenBriefings: true }} />);
  expect(screen.getByText(/disabled on this server/)).toBeInTheDocument();
  expect(screen.getByLabelText('Briefing length')).toBeDisabled();
  fireEvent.click(screen.getByLabelText('Spoken briefings'));
  expect(change).toHaveBeenCalledWith({ action: 'settings', spokenBriefings: false });
  view.rerender(<SpokenSettings {...options} data={{ spokenBriefings: false }} />);
  expect(screen.getByLabelText('Spoken briefings')).toBeDisabled();
});

it('explains why enabled briefings may be silent', () => {
  render(
    <SpokenSettings
      available
      prefs={{ ...prefs, dailyLimit: 0 }}
      change={vi.fn()}
      busy={false}
      data={{ spokenBriefings: true }}
    />,
  );
  expect(screen.getByText(/daily limit is zero/)).toBeInTheDocument();
});
