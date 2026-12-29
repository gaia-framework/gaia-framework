import type { ReactNode } from 'react';
import { Tooltip } from '@mui/material';

export function AdminPageHeader({ title, description, count, actions }: Readonly<{
  title: string; description: string; count?: string; actions?: ReactNode;
}>) {
  return (
    <header className="admin-page-header">
      <div className="admin-page-header__intro">
        <div className="admin-page-header__title"><h1>{title}</h1>{count && <span className="admin-count">{count}</span>}</div>
        <p>{description}</p>
      </div>
      {actions && <div className="admin-page-header__actions">{actions}</div>}
    </header>
  );
}

export function AdminSectionCard({ title, description, actions, children }: Readonly<{
  title: string; description?: string; actions?: ReactNode; children: ReactNode;
}>) {
  return (
    <section className="admin-section-card">
      <header className="admin-section-card__header">
        <div><h2>{title}</h2>{description && <p>{description}</p>}</div>
        {actions && <div className="admin-section-card__actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

export function AdminCellValue({ value, mono = false, hasFocus = false }: Readonly<{ value: unknown; mono?: boolean; hasFocus?: boolean }>) {
  const text = value == null || value === '' ? '—' : String(value);
  return (
    <Tooltip title={text}>
      <span tabIndex={hasFocus ? 0 : -1} className={`admin-cell-value${mono ? ' admin-cell-value--mono' : ''}`}>{text}</span>
    </Tooltip>
  );
}

export function AdminStatusBadge({ value }: Readonly<{ value: unknown }>) {
  const label = String(value || '—');
  const tone = ['active', 'enabled', 'completed', 'succeeded'].includes(label.toLowerCase()) ? 'success'
    : ['revoked', 'failed', 'error'].includes(label.toLowerCase()) ? 'danger' : 'neutral';
  return <span className={`admin-status admin-status--${tone}`}>{label}</span>;
}

export function AdminEmptyState({ title, description }: Readonly<{ title: string; description: string }>) {
  return <div className="admin-empty-state"><strong>{title}</strong><span>{description}</span></div>;
}
