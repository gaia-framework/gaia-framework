import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Outlet, useLocation, useParams } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AppRouter from './AppRouter';
// Load the real page during setup; route assertions should not time module compilation.
import './pages/Knowledge/KnowledgePage';

const auth = vi.hoisted(() => ({ loggedIn: true, authResolved: true }));
const integrationsModule = vi.hoisted(() => Promise.withResolvers<void>());
const embeddingService = vi.hoisted(() => ({
  listImports: vi.fn().mockResolvedValue({ items: [], hasMore: false }),
}));

vi.mock('./hooks', () => ({
  useAuth: () => auth,
}));
vi.mock('./hooks/useServices', () => ({ useServices: () => ({ embeddingService }) }));
vi.mock('./hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));

vi.mock('./pages/LoginPage/LoginPage', () => ({
  default: () => <div>Selected native sign-in</div>,
}));
vi.mock('./pages/Code/CodePage', () => ({ default: () => <h1>Code</h1> }));
vi.mock('./pages/HomePage/AppShell', () => ({ default: () => <Outlet /> }));
vi.mock('./components/Modals/Settings/integrations/IntegrationsSettings', async () => {
  await integrationsModule.promise;
  return { default: () => <h1>Integrations</h1> };
});
vi.mock('./pages/Computers/ComputersPage', () => ({ default: () => <h1>Computers</h1> }));
vi.mock('./pages/Desk/DeskPage', () => ({ default: () => <h1>Desk</h1> }));
vi.mock('./pages/Speech/SpeechPage', () => ({
  default: function MockSpeechPage() {
    return <div>Speech tool: {useParams().mode}</div>;
  },
}));

beforeEach(() => {
  auth.loggedIn = true;
  auth.authResolved = true;
  embeddingService.listImports.mockClear();
});

afterEach(cleanup);

describe('Route loading', () => {
  it.each(['/login', '/integrations/google'])('shows progress while resolving the session at %s', path => {
    auth.authResolved = false;
    render(<MemoryRouter initialEntries={[path]}><AppRouter /></MemoryRouter>);

    expect(screen.getByRole('status')).toHaveTextContent('Checking your session…');
    expect(screen.queryByText('Selected native sign-in')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });

  it('keeps progress visible while the integrations page loads and clears it once ready', async () => {
    render(<MemoryRouter initialEntries={['/integrations/google']}><AppRouter /></MemoryRouter>);

    expect(await screen.findByText('Loading page…')).toHaveRole('status');
    integrationsModule.resolve();
    expect(await screen.findByRole('heading', { name: 'Integrations' })).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});

describe('Knowledge route', () => {
  it('opens the document workspace directly inside the authenticated app', async () => {
    render(<MemoryRouter initialEntries={['/knowledge']}><AppRouter /></MemoryRouter>);

    expect(await screen.findByRole('heading', { name: 'Knowledge', level: 1 })).toBeInTheDocument();
    expect(await screen.findByText('No knowledge imported yet.')).toBeInTheDocument();
    expect(screen.getByLabelText('Document')).toBeInTheDocument();
    expect(embeddingService.listImports).toHaveBeenCalledWith(0, expect.any(AbortSignal), undefined);
  });

  it('requires sign-in before loading personal documents', async () => {
    auth.loggedIn = false;

    render(<MemoryRouter initialEntries={['/knowledge']}><AppRouter /></MemoryRouter>);

    expect(await screen.findByText('Selected native sign-in')).toBeInTheDocument();
    expect(embeddingService.listImports).not.toHaveBeenCalled();
  });
});

it.each(['/desk', '/desk/81815bb0-b388-4f38-8d08-c0b664e3cf68'])('labels the tab for %s without disclosing the review identifier', async path => {
  render(<MemoryRouter initialEntries={[path]}><AppRouter /></MemoryRouter>);

  expect(await screen.findByRole('heading', { name: 'Desk' })).toBeInTheDocument();
  expect(document.title).toBe('Desk · GAIA');
});

it('labels the Code tab without displaying task references', async () => {
  render(<MemoryRouter initialEntries={['/code?session=private-reference']}><AppRouter /></MemoryRouter>);

  expect(await screen.findByRole('heading', { name: 'Code' })).toBeInTheDocument();
  expect(document.title).toBe('Code · GAIA');
});

it('sets the Computers tab title when its route opens', async () => {
  render(<MemoryRouter initialEntries={['/computers']}><AppRouter /></MemoryRouter>);

  expect(await screen.findByRole('heading', { name: 'Computers' })).toBeInTheDocument();
  expect(document.title).toBe('Computers · GAIA');
});

describe('Speech route compatibility', () => {
  it.each([['/translation', 'translation'], ['/transcription', 'transcription'], ['/speech', 'transcription']])('opens %s in the shared workspace', async (path, mode) => {
    render(<MemoryRouter initialEntries={[path]}><AppRouter /></MemoryRouter>);
    expect(await screen.findByText(`Speech tool: ${mode}`)).toBeInTheDocument();
  });
});

describe('AppRouter native OAuth login', () => {
  it('renders the selected login method even when the browser already has a GAIA session', async () => {
    render(
      <MemoryRouter initialEntries={['/login?native_oauth=1&login_method=msentra&redirect=example']}>
        <AppRouter />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Selected native sign-in')).toBeInTheDocument();
  });

  it('renders the account chooser for a fresh native login even when the browser has a GAIA session', async () => {
    render(
      <MemoryRouter initialEntries={['/login?native_oauth=1&prompt=login&redirect=example']}>
        <AppRouter />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Selected native sign-in')).toBeInTheDocument();
  });
});

describe('integration returns while signed out', () => {
  function LoginDestination() {
    const { search } = useLocation();
    return <output>{new URLSearchParams(search).get('redirect')}</output>;
  }

  it.each([
    ['/#settings/integrations/spotify', '/integrations/spotify'],
    [
      '/?integrationProvider=google&integrationTxnId=example%2Btransaction#settings/integrations',
      '/integrations/google?integrationProvider=google&integrationTxnId=example%2Btransaction',
    ],
    ['/#settings/integrations', '/integrations'],
    ['/?redirect=%2Fwatchers#settings/integrations/spotify', '/watchers'],
  ])('preserves the post-login destination for %s', async (callback, expected) => {
    auth.loggedIn = false;
    render(
      <MemoryRouter initialEntries={[callback]}>
        <AppRouter />
        <LoginDestination />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Selected native sign-in')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(expected);
  });
});
