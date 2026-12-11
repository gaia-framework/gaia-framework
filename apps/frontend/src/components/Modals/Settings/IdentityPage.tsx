import { useEffect, useRef } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { FaArrowLeft } from 'react-icons/fa';
import { useTheme } from '../../../hooks/useTheme';
import IdentitySettings from './IdentitySettings';
import '../../Layout/WorkspacePage.css';
import './IdentityPage.css';

export default function IdentityPage() {
  const { assistantId } = useParams();
  const [search, setSearch] = useSearchParams();
  const location = useLocation();
  const { theme } = useTheme();
  const main = useRef<HTMLElement>(null);
  const origin = location.state?.identityReturn;
  const returnTo = typeof origin === 'string' && /^\/(?!\/)/.test(origin) ? origin : '/#settings/identity';
  const label = returnTo.includes('#settings/')
    ? 'Back to Settings'
    : returnTo.startsWith('/conversations/')
      ? 'Back to chat'
      : 'Back';
  useEffect(() => {
    main.current?.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true });
    if (main.current) main.current.scrollTop = 0;
  }, [assistantId]);
  return (
    <main ref={main} className={`identity-page workspace-page-scroll ${theme}`} data-bs-theme={theme}>
      <div className="workspace-page-body">
        <Link className="identity-back" to={returnTo}>
          <FaArrowLeft aria-hidden="true" />
          {label}
        </Link>
        <IdentitySettings
          key={assistantId ?? 'builtin'}
          assistantId={assistantId}
          initialProjectId={search.get('projectId') ?? undefined}
          initialView={
            ['journal', 'changes'].includes(search.get('tab') ?? '') ? search.get('tab')! : 'overview'
          }
          onNavigate={(tab, scope) => {
            const next = new URLSearchParams(search);
            if (tab === 'overview') next.delete('tab');
            else next.set('tab', tab);
            if (scope) next.set('projectId', scope);
            else next.delete('projectId');
            setSearch(next, { replace: true, state: location.state, preventScrollReset: true });
          }}
          freshChat={search.get('fresh') === '1'}
        />
      </div>
    </main>
  );
}
