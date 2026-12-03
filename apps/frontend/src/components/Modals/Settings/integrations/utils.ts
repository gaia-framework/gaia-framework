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

// --- Color utilities (for readable brand accents on dark theme) ---
const hexToRgb = (hex: string) => {
  const h = hex.replace('#', '').trim();
  if (h.length !== 6) return null;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  if ([r, g, b].some((n) => Number.isNaN(n))) return null;
  return { r, g, b };
};

const relativeLuminance = (rgb: { r: number; g: number; b: number }) => {
  const toLinear = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  const R = toLinear(rgb.r);
  const G = toLinear(rgb.g);
  const B = toLinear(rgb.b);
  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
};

const mixHex = (a: string, b: string, t: number) => {
  const ra = hexToRgb(a);
  const rb = hexToRgb(b);
  if (!ra || !rb) return a;

  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  const r = clamp(ra.r + (rb.r - ra.r) * t);
  const g = clamp(ra.g + (rb.g - ra.g) * t);
  const bb = clamp(ra.b + (rb.b - ra.b) * t);

  const toHex = (n: number) => n.toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(bb)}`;
};

export const getBrandChipColor = (brand: string, theme: string) => {
  const rgb = hexToRgb(brand);
  if (!rgb) return brand;

  const lum = relativeLuminance(rgb);

  if (theme === 'dark') {
    if (lum < 0.20) return mixHex(brand, '#ffffff', 0.78);
    if (lum < 0.35) return mixHex(brand, '#ffffff', 0.60);
    return brand;
  }

  if (lum > 0.82) return mixHex(brand, '#000000', 0.25);
  return brand;
};
