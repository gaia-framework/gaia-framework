import type { ReactNode } from 'react';
import './WorkspacePage.css';

export default function WorkspacePageHeader({ title, id, icon, description, children }: Readonly<{
  title: string;
  id?: string;
  icon?: ReactNode;
  description?: string;
  children?: ReactNode;
}>) {
  return (
    <header className="workspace-page-header">
      {icon ? (
        <div className="workspace-heading">
          <span className="workspace-heading__icon" aria-hidden="true">{icon}</span>
          <div>
            <h1 id={id}>{title}</h1>
            {description && <p>{description}</p>}
          </div>
        </div>
      ) : <h1 id={id}>{title}</h1>}
      {children && <div className="workspace-page-actions">{children}</div>}
    </header>
  );
}
