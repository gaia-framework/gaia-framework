import type { ReactNode } from 'react';
import './WorkspacePage.css';

export default function WorkspacePageHeader({ title, id, children }: Readonly<{
  title: string;
  id?: string;
  children?: ReactNode;
}>) {
  return (
    <header className="workspace-page-header">
      <h1 id={id}>{title}</h1>
      {children && <div className="workspace-page-actions">{children}</div>}
    </header>
  );
}
