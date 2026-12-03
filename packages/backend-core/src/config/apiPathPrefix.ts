export function withoutTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') {
    end -= 1;
  }

  return value.slice(0, end);
}

/** Prefix for paths under the configured API mount. A root mount contributes no segment. */
export function apiPathPrefix(mount: string): string {
  const path = withoutTrailingSlashes(mount.trim()).replace(/^\/+/, '');
  return path ? `/${path}` : '';
}
