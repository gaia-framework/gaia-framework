// Chrome serializes this function into the isolated world of the shared document.
// A rejected input leaves the share intact. Withhold the entire frame if the
// document or a sensitive field makes it unsafe to continue.
export type Input =
  | { op: 'read' }
  | { op: 'click'; x: number; y: number }
  | { op: 'scroll'; x: number; y: number; deltaX: number; deltaY: number }
  | { op: 'text'; text: string }
  | { op: 'key'; key: string };

type Field = HTMLInputElement | HTMLTextAreaElement;
type Candidate = Element | null | undefined;

export function interact(input: Input, origin: string) {
  if (location.origin !== origin || !document.body) return;

  const sensitive = [
    'input[type="password"]',
    'input[type="file"]',
    '[autocomplete*="password" i]',
    '[autocomplete*="cc-" i]',
    '[autocomplete~="one-time-code" i]',
  ].join(',');
  const controls = 'button, a[href], input, select, textarea, [role=button], [tabindex="0"]';
  const editable = 'textarea, input[type="text"], input:not([type]), input[type="search"]';

  function visible(node: Element) {
    const { width, height, left, top } = node.getBoundingClientRect();
    return (
      width &&
      height &&
      left < innerWidth &&
      top < innerHeight &&
      left + width > 0 &&
      top + height > 0 &&
      getComputedStyle(node).visibility === 'visible'
    );
  }

  function restricted() {
    return [...document.querySelectorAll(sensitive)].some(
      (node) => node === document.activeElement || visible(node),
    );
  }

  function available(node: Candidate): node is HTMLElement {
    return (
      node instanceof HTMLElement &&
      !node.matches(sensitive) &&
      !node.matches(':disabled') &&
      !node.closest('[inert], [aria-disabled="true" i]') &&
      !!visible(node)
    );
  }

  const submitControls = 'button,input[type=submit],input[type=image]';
  const inputActions = 'input[type=submit],input[type=button],input[type=image]';

  // Leave declared transfers and recognizable commitments to the person in
  // Chrome. Site-provided labels are an extra precaution, not a trust signal.
  function needsOwner(node: Element) {
    if (!(node instanceof HTMLElement)) return true;
    if (node.closest('a[download]')) return true;
    const labels = [node.getAttribute('aria-label'), node.title, node.innerText];
    if (
      node instanceof HTMLInputElement &&
      node.matches(inputActions)
    ) {
      labels.push(node.value, node.alt);
    }
    return labels.some((label) => {
      const text = label?.trim().replace(/\s+/g, ' ');
      if (!text) return false;
      return (
        /^(?:buy now|place (?:my |your )?order|confirm (?:purchase|order|payment)|complete purchase)\b/i.test(
          text,
        ) ||
        /^pay(?:$| (?:now\b|with\b|[$€£]|\d))/i.test(text) ||
        /^(?:(?:delete|close) (?:my |your |this )?account|(?:change|reset) password)\b/i.test(text)
      );
    });
  }

  function needsOwnerForSubmit(form: HTMLFormElement) {
    return Array.from(form.elements).some(
      (field) =>
        field.matches('input[type=file]') ||
        (field.matches(submitControls) && needsOwner(field)),
    );
  }

  function canActivate(node: Candidate): node is HTMLElement {
    if (!available(node) || needsOwner(node)) return false;
    if (!(node instanceof HTMLButtonElement || node instanceof HTMLInputElement)) return true;
    return !node.form || !['submit', 'image'].includes(node.type) || !needsOwnerForSubmit(node.form);
  }

  function activate(node: Candidate) {
    if (!canActivate(node)) return false;
    node.focus({ preventScroll: true });
    if (!node.isConnected || !canActivate(node)) return false;
    node.click();
    return true;
  }

  function cycleFocus(active: Element | null, backwards: boolean) {
    const items = [...document.querySelectorAll<HTMLElement>(controls)]
      .filter((node) => node.tabIndex >= 0 && available(node))
      .sort((a, b) => (a.tabIndex || Infinity) - (b.tabIndex || Infinity));
    if (!items.length) return false;

    const index = active instanceof HTMLElement ? items.indexOf(active) : -1;
    const previous = index <= 0 ? items.length - 1 : index - 1;
    const next = backwards ? previous : (index + 1) % items.length;
    items[next].focus({ preventScroll: true });
    return document.activeElement === items[next];
  }

  function scroll(start: Candidate, deltaX: number, deltaY: number) {
    if (!start) return false;
    const scrollable = (value: string) => ['scroll', 'auto', 'overlay'].includes(value);
    for (let node: Element | null = start; node; node = node.parentElement) {
      if (node === document.scrollingElement) break;
      const style = getComputedStyle(node);
      const left = scrollable(style.overflowX) ? deltaX : 0;
      const top = scrollable(style.overflowY) ? deltaY : 0;
      if (!left && !top) continue;

      const { scrollLeft, scrollTop } = node;
      node.scrollBy({ left, top, behavior: 'instant' });
      if (node.scrollLeft !== scrollLeft || node.scrollTop !== scrollTop) return true;
    }
    const { scrollX, scrollY } = window;
    window.scrollBy({ left: deltaX, top: deltaY, behavior: 'instant' });
    return window.scrollX !== scrollX || window.scrollY !== scrollY;
  }

  function isField(node: Candidate): node is Field {
    return (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) && node.matches(editable);
  }

  function replace(field: Candidate, text: string, type: string, first?: number, last?: number) {
    if (!isField(field)) return false;
    const start = first ?? field.selectionStart;
    const end = last ?? field.selectionEnd;
    if (start === null || end === null) return false;
    if (!available(field) || field.readOnly) return false;
    if (start === end && !text) return false;
    const value = field.value;
    const expected = value.slice(0, start) + text + value.slice(end);
    if (text && field.maxLength >= 0 && expected.length > field.maxLength) return false;

    const change = { bubbles: true, composed: true, inputType: type, data: text || null };
    if (!field.dispatchEvent(new InputEvent('beforeinput', { ...change, cancelable: true }))) return false;
    if (
      field !== document.activeElement ||
      !available(field) ||
      field.readOnly ||
      !field.matches(editable) ||
      field.value !== value
    )
      return false;

    field.setRangeText(text, start, end, 'end');
    field.dispatchEvent(new InputEvent('input', change));
    return field.value === expected;
  }

  function enter(field: Field) {
    if (field instanceof HTMLTextAreaElement) return replace(field, '\n', 'insertLineBreak');
    if (!field.form || field.form.matches(':invalid') || needsOwnerForSubmit(field.form)) return false;
    field.form.requestSubmit();
    return true;
  }

  function editKey(field: Field, key: string) {
    const { selectionStart: start, selectionEnd: end, value } = field;
    if (start === null || end === null) return false;
    if (key === 'Space') return replace(field, ' ', 'insertText');
    if (key === 'Enter') return enter(field);

    // Use grapheme boundaries so a single Delete cannot leave half an emoji.
    const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value);
    const previous = segments.containing(start - 1)?.index ?? 0;
    const following = segments.containing(end);
    const next = following ? following.index + following.segment.length : value.length;
    if (key === 'Backspace') {
      return replace(field, '', 'deleteContentBackward', start === end ? previous : start, end);
    }
    if (key === 'Delete') {
      return replace(field, '', 'deleteContentForward', start, start === end ? next : end);
    }

    const position = {
      ArrowLeft: start === end ? previous : start,
      ArrowRight: start === end ? next : end,
      Home: 0,
      End: value.length,
    }[key];
    if (position === undefined) return false;
    field.setSelectionRange(position, position);
    return true;
  }

  function selectOption(field: HTMLSelectElement, key: string) {
    if (!available(field) || field.multiple) return false;
    const options = [...field.options].filter((option) => !option.matches(':disabled') && !option.hidden);
    const index = options.indexOf(field.selectedOptions[0]);
    const target = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      Home: 0,
      End: options.length - 1,
    }[key];
    if (target === undefined || !options[target] || index === target) return false;
    field.selectedIndex = options[target].index;
    field.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    return field.selectedOptions[0] === options[target];
  }

  function keyPress(key: string) {
    const active = document.activeElement;
    if (key === 'Tab' || key === 'Shift+Tab') return cycleFocus(active, key === 'Shift+Tab');
    if (key === 'Escape') {
      if (!(active instanceof HTMLElement) || active === document.body) return false;
      active.blur();
      return document.activeElement !== active;
    }
    if (isField(active)) return available(active) && editKey(active, key);
    if (active instanceof HTMLSelectElement) return selectOption(active, key);
    if (key === 'Enter' && active?.matches('button, a[href], [role=button]')) return activate(active);
    if (
      key === 'Space' &&
      active?.matches('button, [role=button], input[type=checkbox], input[type=radio]')
    ) {
      return activate(active);
    }

    const movement = {
      ArrowUp: [0, -40],
      ArrowDown: [0, 40],
      ArrowLeft: [-40, 0],
      ArrowRight: [40, 0],
      PageUp: [0, -innerHeight],
      PageDown: [0, innerHeight],
      Space: [0, innerHeight],
      Home: [0, -document.documentElement.scrollHeight],
      End: [0, document.documentElement.scrollHeight],
    }[key];
    return movement && scroll(active, movement[0], movement[1]);
  }

  function perform() {
    switch (input.op) {
      case 'read':
        return true;
      case 'click':
        return activate(document.elementFromPoint(input.x, input.y)?.closest(controls));
      case 'scroll':
        return scroll(document.elementFromPoint(input.x, input.y), input.deltaX, input.deltaY);
      case 'text':
        return replace(document.activeElement, input.text, 'insertText');
      case 'key':
        return keyPress(input.key);
      default:
        return false;
    }
  }

  if (restricted()) return;
  const accepted = perform();
  if (input.op !== 'read' && (!document.body || restricted())) return;
  if (!accepted) return { rejected: true as const };

  const elements = [];
  for (const node of document.querySelectorAll<HTMLElement>(controls)) {
    if (elements.length === 48) break;
    if (!available(node)) continue;
    const rect = node.getBoundingClientRect();
    const x = Math.floor((Math.max(0, rect.left) + Math.min(innerWidth, rect.right)) / 2);
    const y = Math.floor((Math.max(0, rect.top) + Math.min(innerHeight, rect.bottom)) / 2);
    if (document.elementFromPoint(x, y)?.closest(controls) !== node) continue;
    const name =
      node.getAttribute('aria-label') ||
      node.getAttribute('placeholder') ||
      node.innerText ||
      node.title ||
      '';
    elements.push({
      x,
      y,
      name: name.slice(0, 100),
      role: node.getAttribute('role') || node.tagName.toLowerCase(),
    });
  }
  return { width: innerWidth, height: innerHeight, page: document.body.innerText.slice(0, 4000), elements };
}
