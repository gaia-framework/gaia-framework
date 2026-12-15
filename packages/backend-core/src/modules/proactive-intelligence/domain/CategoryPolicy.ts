import { categories, type Category, type InsightSettings } from './Insight.js';

export function parseCategories(value: string): readonly Category[] {
  if (value === 'all') return categories;
  if (value === 'none') return [];
  const names = new Set(value.split(',').map((name) => name.trim()));
  const allowed = categories.filter((name) => names.has(name));
  if (allowed.length !== names.size) throw new Error('Invalid proactive intelligence category selection');
  return allowed;
}

export function visible(config: InsightSettings, kind: Category) {
  return config.visibleCategories?.includes(kind) ?? true;
}

export function canInterrupt(config: InsightSettings, kind: Category) {
  return visible(config, kind) && config.interruptionCategories?.includes(kind) === true;
}

export function deliveryOpen(config: InsightSettings) {
  return (
    config.deliveryEnabled !== false &&
    config.dailyNotificationLimit > 0 &&
    categories.some((kind) => canInterrupt(config, kind))
  );
}
