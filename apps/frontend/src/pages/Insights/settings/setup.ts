import type { InsightPreferences, InsightSource, InsightStatus } from '@gaia-framework/browser-sdk';

export function focusSection(form: HTMLFormElement | null, section: string) {
  const panel = form?.querySelector<HTMLElement>('[data-section="' + section + '"]');
  if (!panel) return false;
  panel.focus({ preventScroll: true });
  panel.scrollIntoView({ block: 'start' });
  return true;
}

export function automaticSources(ids: string[], catalog: InsightSource[] = []) {
  const unavailable = new Set(catalog.filter((s) => s.kind === 'unavailable').map((s) => s.id));
  return ids.filter(
    (id) =>
      id !== 'recall' && !id.startsWith('project:') && !id.startsWith('assistant:') && !unavailable.has(id),
  );
}

export function deliveryLabel(p: InsightPreferences, status: InsightStatus) {
  if (!status.available) return 'Unavailable';
  if (p.paused) return 'Paused';
  if (p.shadow || (status.serverShadow ?? status.shadow)) return 'Preview only';
  if (Date.parse(p.focusUntil ?? '') > Date.now()) return 'Focus mode';
  const notifications = status.notificationsEnabled !== false && (p.push || p.toast);
  const voice = status.voiceEnabled !== false && p.voice;
  if (!p.dailyLimit) return 'Inbox only';
  if (p.level === 'minimal') return notifications && p.briefingTime ? 'Daily briefing' : 'Inbox only';
  return notifications || voice ? 'Up to ' + p.dailyLimit + ' per day' : 'Inbox only';
}
