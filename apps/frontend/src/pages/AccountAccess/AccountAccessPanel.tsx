import type { ReactNode } from 'react';
import { useTheme } from '../../hooks/useTheme';
import '../LoginPage/LoginPage.css';
import './AccountAccessPanel.css';

interface AccountAccessPanelProps {
  title: string;
  message: string;
  children?: ReactNode;
}

export default function AccountAccessPanel({ title, message, children }: Readonly<AccountAccessPanelProps>) {
  const { theme } = useTheme();

  return (
    <main className={`login-page login-page--${theme} account-access-page`}>
      <section className="login-page__content login-panel" aria-labelledby="account-access-title">
        <div className="account-access-page__brand">
          <img src={`${import.meta.env.BASE_URL}gaia-mark.svg`} alt="" />
          <span>GAIA</span>
        </div>
        <h1 id="account-access-title">{title}</h1>
        <output className="login-panel__lede">{message}</output>
        <div className="login-actions gaia-themed-actions">{children}</div>
      </section>
    </main>
  );
}
