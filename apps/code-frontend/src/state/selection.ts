// Match the task ID accepted by the Code session routes. The empty string opens New task.
export function selectionId(value: string | null) {
  return value && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : '';
}

// Default only on first load. A revoked grant must never redirect an existing draft.
export function repositorySelection(previous: string | undefined, targets: readonly { id: string }[]) {
  if (previous === undefined) return targets[0]?.id;
  return targets.some((item) => item.id === previous) ? previous : '';
}

export function initialSelection() {
  const requested = new URLSearchParams(location.search).get('session');
  if (requested !== null) return selectionId(requested);
  try {
    return selectionId(sessionStorage.getItem('code-selection'));
  } catch {
    return '';
  }
}

export function rememberSelection(value: string) {
  const id = selectionId(value);
  try {
    const device = sessionStorage.getItem('code-device');
    if (device) localStorage.setItem('code-last-' + device, id);
    if (id) sessionStorage.setItem('code-selection', id);
    else sessionStorage.removeItem('code-selection');
  } catch {
    // The current selection can still be used when session storage is disabled.
  }
}
