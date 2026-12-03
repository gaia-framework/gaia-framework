function trimSlashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === '/') start += 1;
  while (end > start && value[end - 1] === '/') end -= 1;
  return value.slice(start, end);
}

export const normalizeBasePath = (value?: string) => {
  const trimmed = value?.trim() ?? '';

  if (!trimmed || trimmed === '/') {
    return '';
  }

  return `/${trimSlashes(trimmed)}`;
};

export const appBasePath = normalizeBasePath(import.meta.env.BASE_URL);
export const appBaseHref = appBasePath ? `${appBasePath}/` : '/';

export const buildAppUrl = (path = '/') => {
  const normalizedPath = path === '/' ? '' : `/${trimSlashes(path)}`;
  return `${window.location.origin}${appBasePath}${normalizedPath}`;
};