export const formatConnectedAtShort = (connectedAt?: string | null) => {
  if (!connectedAt) return '—';
  const d = new Date(connectedAt);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: '2-digit' });
};

export const formatConnectedAtFull = (connectedAt?: string | null) => {
  if (!connectedAt) return '';
  const d = new Date(connectedAt);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
};

export const getInitials = (username?: string | null) => {
  const value = (username ?? '').trim();
  if (!value) return 'AC';

  const cleaned = value.includes('@') ? value.split('@')[0] : value;
  const letters = cleaned.replace(/[^a-zA-Z0-9]/g, '');
  if (!letters) return cleaned.slice(0, 2).toUpperCase();
  return letters.slice(0, 2).toUpperCase();
};

export function connectionLabel(authType?: string) {
  switch (authType) {
    case 'app_oauth': return 'User authorization';
    case 'app_installation': return 'App installation';
    default: return 'OAuth account';
  }
}
