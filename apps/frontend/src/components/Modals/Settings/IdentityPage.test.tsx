import { useLocation, MemoryRouter, Route, Routes } from 'react-router-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../../../contexts/ThemeProvider';
import { ServicesContext, type ServicesContextValue } from '../../../contexts/ServicesContext';
import IdentityPage from './IdentityPage';
import { IdentityPageLink } from './IdentityPageLink';
import IdentitySummary from './IdentitySummary';

function Url() {
  const location = useLocation();
  return <output aria-label="Current URL">{location.pathname + location.search + location.hash}</output>;
}

function open(path: string) {
  const empty = async () => ({ entries: [] });
  const api = {
    settings: async () => ({ mode: 'learn', available: true, learningAvailable: true, revision: 1 }),
    profile: empty,
    changes: empty,
    journal: empty,
  };
  const identity = vi.fn(() => api);
  const services = {
    memoryService: { identity },
    projectsService: { list: async () => [{ id: 'test', name: 'Calibration' }] },
    assistantService: { getAssistant: async () => ({ name: 'Atlas' }) },
  };
  render(
    <MemoryRouter initialEntries={[path]}>
      <ThemeProvider>
        <ServicesContext.Provider value={services as unknown as ServicesContextValue}>
          <Routes>
            <Route path="/" element={<IdentitySummary />} />
            <Route path="/identity" element={<IdentityPage />} />
            <Route path="/assistants/:assistantId/identity" element={<IdentityPage />} />
            <Route
              path="/chat"
              element={
                <IdentityPageLink assistantId="atlas" projectId="test" fresh>
                  View identity
                </IdentityPageLink>
              }
            />
          </Routes>
          <Url />
        </ServicesContext.Provider>
      </ThemeProvider>
    </MemoryRouter>,
  );
  return identity;
}

describe('identity workspace navigation', () => {
  it('opens the built-in page from the compact Settings summary and restores the original Settings tab', async () => {
    const api = open('/#settings/identity');
    fireEvent.click(await screen.findByRole('link', { name: 'Open identity page' }));
    await screen.findByRole('heading', { name: 'GAIA Identity', level: 1 });
    fireEvent.click(await screen.findByRole('tab', { name: 'Journal' }));
    fireEvent.click(screen.getByLabelText('Destination'));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Calibration' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Current URL').textContent).toBe('/identity?tab=journal&projectId=test'),
    );
    fireEvent.click(screen.getByRole('link', { name: 'Back to Settings' }));
    expect(await screen.findByRole('link', { name: 'Open identity page' })).toBeTruthy();
    expect(api).toHaveBeenCalledWith(undefined);
  });
  it('deep-links a named project journal with Fresh context and restores the chat origin', async () => {
    const api = open('/chat');
    fireEvent.click(await screen.findByRole('link', { name: 'View identity' }));
    await screen.findByRole('heading', { name: 'Atlas identity', level: 1 });
    expect(await screen.findByText(/This is a Fresh chat/)).toBeTruthy();
    expect(((await screen.findByLabelText('Destination')) as HTMLSelectElement).value).toBe('test');
    fireEvent.click(screen.getByRole('tab', { name: 'Changes' }));
    await screen.findByText('No profile changes in this destination yet.');
    expect(screen.getByLabelText('Current URL').textContent).toBe(
      '/assistants/atlas/identity?projectId=test&fresh=1&tab=changes',
    );
    fireEvent.click(screen.getByRole('link', { name: 'Back' }));
    expect(await screen.findByRole('link', { name: 'View identity' })).toBeTruthy();
    expect(api).toHaveBeenCalledWith('atlas');
  });
});
