import React, { useState } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { AuthService } from '../../services/AuthService';
import { toast } from 'react-toastify';
import './ResetPasswordPage.css';

const ResetPasswordPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [loading, setLoading] = useState(false);

  const token = searchParams.get('token');

  if (!token) {
    return (
      <main className="reset-password-page">
        <section className="reset-password-form">
          <img src={`${import.meta.env.BASE_URL}gaia-mark.svg`} width="48" height="48" alt="GAIA" />
          <h1>Incomplete reset link</h1>
          <p>Open the full link in your password reset email to choose a new password.</p>
          <a href="/login">Go to sign in</a>
        </section>
      </main>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || password.length < 8) {
      toast.error('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirm) {
      toast.error('Passwords do not match.');
      return;
    }

    setLoading(true);

    try {
      await new AuthService().resetPassword(token, password);
      toast.success('Password reset! You can now log in.');
      navigate('/');
    } catch (error: any) {
      toast.error(error?.message || 'Failed to reset password.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="reset-password-page">
      <form className="reset-password-form" onSubmit={handleSubmit}>
        <img src={`${import.meta.env.BASE_URL}gaia-mark.svg`} width="48" height="48" alt="GAIA" />
        <h1>Reset Password</h1>
        <p id="password-help">Use at least 8 characters for your new password.</p>
        <label htmlFor="new-password">New password</label>
        <input
          type="password"
          autoComplete="new-password"
          id="new-password"
          aria-describedby="password-help"
          placeholder="New password"
          value={password}
          minLength={8}
          onChange={e => setPassword(e.target.value)}
          required
        />
        <label htmlFor="confirm-password">Confirm new password</label>
        <input
          type="password"
          autoComplete="new-password"
          id="confirm-password"
          placeholder="Confirm new password"
          value={confirm}
          minLength={8}
          onChange={e => setConfirm(e.target.value)}
          required
        />
        <button type="submit" disabled={loading}>
          {loading ? 'Resetting...' : 'Reset Password'}
        </button>
        <a href="/">Back to Home</a>
      </form>
    </main>
  );
};

export default ResetPasswordPage;
