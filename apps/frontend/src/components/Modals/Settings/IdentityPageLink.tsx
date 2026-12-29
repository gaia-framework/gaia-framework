import type { ReactNode } from 'react';
import { FaExternalLinkAlt } from 'react-icons/fa';
import { Link, useInRouterContext, useLocation } from 'react-router-dom';

export function identityPath(assistantId?: string, projectId?: string, fresh?: boolean) {
  const path = assistantId ? '/assistants/' + encodeURIComponent(assistantId) + '/identity' : '/identity';
  const search = new URLSearchParams();
  if (projectId) search.set('projectId', projectId);
  if (fresh) search.set('fresh', '1');
  return path + (search.size ? '?' + search : '');
}

type Props = {
  assistantId?: string;
  projectId?: string;
  fresh?: boolean;
  children: ReactNode;
  editor?: boolean;
  returnTo?: string;
};

export function IdentityPageLink({ assistantId, projectId, fresh, children, editor, returnTo }: Readonly<Props>) {
  const inRouter = useInRouterContext();
  const to = identityPath(assistantId, projectId, fresh);
  const className = 'btn btn-outline-secondary btn-sm';
  if (editor)
    return (
      <a href={to} target="_blank" rel="noopener noreferrer" className={className}>
        {children}
        <FaExternalLinkAlt aria-hidden="true" className="ms-1" size="0.8em" />
        <span className="visually-hidden"> (opens in a new tab, keeping your edits)</span>
      </a>
    );
  if (!inRouter)
    return (
      <a href={to} className={className}>
        {children}
      </a>
    );
  return (
    <RoutedLink to={to} className={className} returnTo={returnTo}>
      {children}
    </RoutedLink>
  );
}

function RoutedLink({
  to,
  children,
  className,
  returnTo,
}: Readonly<{
  to: string;
  children: ReactNode;
  className: string;
  returnTo?: string;
}>) {
  const location = useLocation();
  return (
    <Link
      to={to}
      className={className}
      state={{
        identityReturn: returnTo ?? location.pathname + location.search + location.hash,
      }}
    >
      {children}
    </Link>
  );
}
