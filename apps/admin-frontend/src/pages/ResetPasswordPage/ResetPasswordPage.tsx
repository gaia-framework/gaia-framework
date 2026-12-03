import AdminAuthBrand from '../../components/AdminAuthBrand';
import React, { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'react-toastify';
import { useTheme } from '../../hooks/useTheme';
import { AuthService } from '../../services/AuthService';
import './ResetPasswordPage.css';

const ResetPasswordPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const authService = useMemo(() => new AuthService(), []);
  const { theme } = useTheme();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [loading, setLoading] = useState(false);

  const token = searchParams.get('token');

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();

    if (!token) {
      toast.error('Invalid or missing reset token.');
      return;
    }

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
      await authService.resetPassword(token, password);
      toast.success('Password reset. You can sign in again.');
      navigate('/login', { replace: true });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to reset password.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className={`admin-reset-password-page admin-reset-password-page--${theme}`}>
      <form className={`admin-reset-password-form admin-reset-password-form--${theme}`} onSubmit={handleSubmit}>
        <AdminAuthBrand />
        <div className="admin-reset-password-form__eyebrow">Administrator Password Reset</div>
        <h1>Reset Password</h1>
        <p>Choose a new password for your administrator account.</p>
        {!token && <div className="admin-reset-password-form__notice" role="alert">This link is missing its reset token. Open the password reset link from your email, or return to sign in to request a new one.</div>}

        <div className="admin-reset-password-form__field">
          <label htmlFor="admin-new-password">New password</label>
          <input
            id="admin-new-password"
            type="password"
            placeholder="New password"
            aria-label="New password"
            autoComplete="new-password"
            value={password}
            minLength={8}
            onChange={(event) => setPassword(event.target.value)}
            required
            disabled={loading || !token}
            aria-describedby="admin-reset-password-help"
          />
          <span id="admin-reset-password-help" className="admin-reset-password-form__help">Use at least 8 characters.</span>
        </div>
        <div className="admin-reset-password-form__field">
          <label htmlFor="admin-confirm-password">Confirm new password</label>
          <input
            id="admin-confirm-password"
            type="password"
            placeholder="Confirm new password"
            aria-label="Confirm new password"
            autoComplete="new-password"
            value={confirm}
            minLength={8}
            onChange={(event) => setConfirm(event.target.value)}
            required
            disabled={loading || !token}
          />
        </div>
        <button type="submit" disabled={loading || !token}>
          {loading ? 'Resetting...' : 'Reset Password'}
        </button>
        <div className="admin-reset-password-form__footer">
          <Link to="/login">Back to Admin Sign-In</Link>
        </div>
      </form>
    </main>
  );
};

export default ResetPasswordPage;
