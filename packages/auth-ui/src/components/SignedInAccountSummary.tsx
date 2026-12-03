import React from 'react';
import './SignedInAccountSummary.css';

export interface SignedInAccountSummaryProps {
  name?: string | null;
  email?: string | null;
  className?: string;
}

const normalize = (value?: string | null): string | undefined => {
  const normalized = value?.trim();
  return normalized || undefined;
};

const initialsFor = (name?: string, email?: string): string => {
  const source = name ?? email ?? 'GAIA';
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length > 1) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
};

export const SignedInAccountSummary: React.FC<SignedInAccountSummaryProps> = ({ name, email, className }) => {
  const resolvedName = normalize(name);
  const resolvedEmail = normalize(email);
  const classes = ['gaia-signed-in-account', className].filter(Boolean).join(' ');

  return (
    <section className={classes} aria-label="Current signed-in GAIA account">
      <span className="gaia-signed-in-account__avatar" aria-hidden="true">
        {initialsFor(resolvedName, resolvedEmail)}
      </span>
      <div className="gaia-signed-in-account__content">
        <span className="gaia-signed-in-account__label">Current GAIA account</span>
        <p className="gaia-signed-in-account__name">{resolvedName ?? 'Name not set'}</p>
        <p className="gaia-signed-in-account__email">{resolvedEmail ?? 'Email unavailable'}</p>
      </div>
    </section>
  );
};
