import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { SettingsProvider } from '../../../contexts/SettingsProvider';
import { ThemeProvider } from '../../../contexts/ThemeProvider';
import GeneralSettings from './GeneralSettings';

const settings = () => <SettingsProvider><ThemeProvider><GeneralSettings /></ThemeProvider></SettingsProvider>;

describe('General display settings', () => {
  beforeEach(() => localStorage.clear());

  it('saves and restores the Run status and duration switch alongside existing preferences', async () => {
    localStorage.setItem('userSettings', JSON.stringify({ showReasoningText: false, showToolInvocations: false }));
    const user = userEvent.setup();
    const view = render(settings());
    const toggle = screen.getByRole('checkbox', { name: 'Show run status and duration' });
    expect(toggle).toBeChecked();

    await user.click(toggle);
    await waitFor(() => expect(JSON.parse(localStorage.getItem('userSettings')!)).toMatchObject({
      showRunStatusAndDuration: false, showReasoningText: false, showToolInvocations: false,
    }));
    view.unmount();
    const reloaded = render(settings());
    expect(screen.getByRole('checkbox', { name: 'Show run status and duration' })).not.toBeChecked();

    await user.click(screen.getByRole('checkbox', { name: 'Show run status and duration' }));
    reloaded.unmount();
    render(settings());
    expect(screen.getByRole('checkbox', { name: 'Show run status and duration' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Show Reasoning Summaries' })).not.toBeChecked();
  });
});
