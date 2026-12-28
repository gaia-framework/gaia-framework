// Chrome serializes this function into the isolated world of the shared document.
// A rejected input leaves the share intact. Withhold the entire frame if the
// document or a sensitive field makes it unsafe to continue.
export function interact(input, origin) {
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

  function visible(node) {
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

  function available(node) {
    return (
      node instanceof HTMLElement &&
      !node.matches(sensitive) &&
      !node.matches(':disabled') &&
      !node.closest('[inert], [aria-disabled="true" i]') &&
      visible(node)
    );
  }

  // Leave declared transfers and recognizable commitments to the person in
  // Chrome. Site-provided labels are an extra precaution, not a trust signal.
  function needsOwner(node) {
    if (node.closest('a[download]')) return true;
    const labels = [node.getAttribute('aria-label'), node.title, node.innerText];
    if (node.matches('input[type=submit],input[type=button],input[type=image]')) {
      labels.push(node.value, node.alt);
    }
    return labels.some((label) => {
      const text = label?.trim().replace(/\s+/g, ' ');
      if (!text) return false;
      return (
        /^(?:buy now|place (?:my |your )?order|confirm (?:purchase|order|payment)|complete purchase)\b/i.test(text) ||
        /^pay(?:$| (?:now\b|with\b|[$€£]|\d))/i.test(text) ||
        /^(?:(?:delete|close) (?:my |your |this )?account|(?:change|reset) password)\b/i.test(text)
      );
    });
  }

  function needsOwnerForSubmit(form) {
    return Array.from(form.elements).some(
      (field) =>
        field.matches('input[type=file]') ||
        (field.matches('button,input[type=submit],input[type=image]') && needsOwner(field)),
    );
  }

  function canActivate(node) {
    if (!available(node) || needsOwner(node)) return false;
    return !node.form || !['submit', 'image'].includes(node.type) || !needsOwnerForSubmit(node.form);
  }

  function activate(node) {
    if (!canActivate(node)) return false;
    node.focus({ preventScroll: true });
    if (!node.isConnected || !canActivate(node)) return false;
    node.click();
    return true;
  }

  function cycleFocus(active, backwards) {
    const items = [...document.querySelectorAll(controls)]
      .filter((node) => node.tabIndex >= 0 && available(node))
      .sort((a, b) => (a.tabIndex || Infinity) - (b.tabIndex || Infinity));
    if (!items.length) return false;

    const index = items.indexOf(active);
    const next = backwards ? (index <= 0 ? items.length - 1 : index - 1) : (index + 1) % items.length;
    items[next].focus({ preventScroll: true });
    return document.activeElement === items[next];
  }

  function scroll(start, deltaX, deltaY) {
    if (!start) return false;
    const scrollable = (value) => ['scroll', 'auto', 'overlay'].includes(value);
    for (let node = start; node; node = node.parentElement) {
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

  function replace(field, text, type, start = field?.selectionStart, end = field?.selectionEnd) {
    if (!available(field) || field.readOnly || !field.matches(editable)) return false;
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

  function editKey(field, key) {
    const { selectionStart: start, selectionEnd: end, value } = field;
    if (key === 'Space') return replace(field, ' ', 'insertText');
    if (key === 'Enter') {
      if (field instanceof HTMLTextAreaElement) return replace(field, '\n', 'insertLineBreak');
      if (!field.form || field.form.matches(':invalid') || needsOwnerForSubmit(field.form)) return false;
      field.form.requestSubmit();
      return true;
    }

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

  function selectOption(field, key) {
    if (!available(field) || field.multiple) return false;
    const options = [...field.options].filter((option) => !option.matches(':disabled') && !option.hidden);
    const index = options.indexOf(field.selectedOptions[0]);
    const target = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      Home: 0,
      End: options.length - 1,
    }[key];
    if (!options[target] || index === target) return false;
    field.selectedIndex = options[target].index;
    field.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    return field.selectedOptions[0] === options[target];
  }

  function keyPress(key) {
    const active = document.activeElement;
    if (key === 'Tab' || key === 'Shift+Tab') return cycleFocus(active, key === 'Shift+Tab');
    if (key === 'Escape') {
      if (!active || active === document.body) return false;
      active.blur();
      return document.activeElement !== active;
    }
    if (active?.matches(editable)) return available(active) && editKey(active, key);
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
    return movement && scroll(active, ...movement);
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
  if (!accepted) return { rejected: true };

  const elements = [];
  for (const node of document.querySelectorAll(controls)) {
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
