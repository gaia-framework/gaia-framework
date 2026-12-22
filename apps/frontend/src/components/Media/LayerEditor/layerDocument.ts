const ns = 'http://www.w3.org/2000/svg';
const draw = new Set('g rect circle ellipse line polygon polyline path image text use'.split(' '));
const allowed = new Set([...draw, ...'defs clipPath mask tspan linearGradient radialGradient stop filter feGaussianBlur feOffset feFlood feComposite feMerge feMergeNode feColorMatrix feBlend'.split(' ')]);
const idPattern = /^[a-zA-Z_][\w.-]{0,127}$/;
const reference = /^url\(#[a-zA-Z_][\w.-]{0,127}\)$/;
const scalar = /^[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?(?:px|%)?$/i;
const numeric = new Set('x y x1 y1 x2 y2 cx cy fx fy r rx ry width height dx dy opacity fill-opacity stroke-opacity stroke-width font-size letter-spacing offset stop-opacity flood-opacity stdDeviation'.split(' '));
const names = new Set('font-weight font-style text-anchor dominant-baseline gradientUnits gradientTransform maskUnits maskContentUnits clipPathUnits filterUnits primitiveUnits preserveAspectRatio fill-rule clip-rule stroke-linejoin stroke-linecap in in2 result operator mode type'.split(' '));
const paints = new Set(['fill', 'stroke', 'stop-color', 'flood-color', 'color']);
const resources = new Set(['mask', 'filter', 'clip-path']);
const color = /^(?:#[\da-f]{3,8}|[a-z]+|rgba?\([\d.,%\s]+\))$/i;

function accept(tag: string, key: string, value: string): boolean {
  if (key === 'href') {
    if (tag === 'image') return /^data:image\/(?:png;base64,iVBORw0KGgo|jpeg;base64,\/9j\/)[a-zA-Z\d+/=\s]+$/.test(value);
    return ['use', 'linearGradient', 'radialGradient'].includes(tag) && value.startsWith('#') && idPattern.test(value.slice(1));
  }
  if (value.length > (key === 'd' || key === 'points' ? 500_000 : 1000)) return false;
  if (key === 'textLength') return (tag === 'text' || tag === 'tspan') && Number(value) > 0 && Number(value) <= 16384 && scalar.test(value);
  if (key === 'lengthAdjust') return (tag === 'text' || tag === 'tspan') && ['spacing', 'spacingAndGlyphs'].includes(value);
  if (key === 'id') return idPattern.test(value);
  if (paints.has(key)) return color.test(value) || reference.test(value);
  if (resources.has(key)) return reference.test(value);
  if (numeric.has(key)) return scalar.test(value);
  if (key === 'transform' || key === 'gradientTransform') return /^(?:(?:matrix|translate|scale|rotate|skewX|skewY)\([+\-\d.eE,\s]+\)\s*)+$/.test(value);
  if (names.has(key)) return /^[\w. -]+$/.test(value);
  if (key === 'font-family') return /^[\w ,"'-]+$/.test(value);
  if (key === 'd') return /^[MmLlHhVvCcSsQqTtAaZz+\-\d.eE,\s]+$/.test(value);
  return ['points', 'values', 'stroke-dasharray'].includes(key) && /^[+\-\d.eE,\s]+$/.test(value);
}

export type Layer = { index: number; label: string; text?: string; paint?: string; paintAttribute?: string };
export type LayerEdit = { text?: string; color?: string; x?: number; y?: number; link?: number };
export type Edits = Record<number, LayerEdit>;
export type Scene = { root: Element; elements: readonly Element[]; layers: Layer[]; width: number; height: number };

// Rebuild a passive SVG in a detached XML document. Neither the provider markup nor the result is mounted as DOM.
export function readScene(xml: string): Scene {
  if (xml.length > 18 * 1024 ** 2 || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('Unsupported SVG document.');
  const original = new DOMParser().parseFromString(xml, 'image/svg+xml').documentElement;
  if (original.localName !== 'svg' || original.namespaceURI !== ns) throw new Error('The provider returned invalid SVG.');
  const doc = document.implementation.createDocument(ns, 'svg');
  const root = doc.documentElement;
  let view = (original.getAttribute('viewBox') || '').trim().split(/[ ,]+/).map(Number);
  if (view.length !== 4) view = [0, 0, Number(original.getAttribute('width')), Number(original.getAttribute('height'))];
  const [,,width,height] = view;
  if (!view.every(Number.isFinite) || width < 1 || height < 1 || Math.max(width,height) > 16384 || width * height > 32e6) throw new Error('Unsupported SVG dimensions.');
  root.setAttribute('viewBox', view.join(' '));
  root.setAttribute('width', String(width));
  root.setAttribute('height', String(height));
  let nodes = 0;
  function copy(from: Element, parent: Element, depth: number) {
    const tag = from.localName;
    if (!allowed.has(tag) || from.namespaceURI !== ns) return;
    if (++nodes > 6000 || depth > 48) throw new Error('This layer document is too complex.');
    const el = doc.createElementNS(ns, tag);
    parent.append(el);
    for (const a of Array.from(from.attributes)) {
      if ((!a.namespaceURI || a.namespaceURI === 'http://www.w3.org/1999/xlink' && a.localName === 'href')
          && accept(tag, a.localName, a.value)) el.setAttribute(a.localName, a.value);
    }
    for (const decl of (from.getAttribute('style') || '').split(';')) {
      const [key, val] = decl.split(':').map(s => s.trim());
      if (val && (paints.has(key) || numeric.has(key) || key.startsWith('font-')) && accept(tag,key,val)) el.setAttribute(key,val);
    }
    for (const child of Array.from(from.childNodes)) {
      if (child.nodeType === 1) copy(child as Element, el, depth + 1);
      else if (child.nodeType === 3 && (tag === 'text' || tag === 'tspan')) el.append(doc.createTextNode(child.textContent ?? ''));
    }
  }
  for (const child of Array.from(original.children)) copy(child, root, 0);
  const layers: Layer[] = [];
  const all = Array.from(root.querySelectorAll('*'));
  // A visible <use> often points to the only editable title inside <defs>.
  const definitions = new Map(all.filter(el => el.id).map(el => [el.id, el]));
  const instanced = new Set<Element>();
  const visitUse = (use: Element, chain: Set<Element>) => {
    const target = definitions.get((use.getAttribute('href') || '').slice(1));
    if (!target) return;
    if (chain.has(target) || chain.size > 16) throw new Error('Unsupported recursive SVG reference.');
    if (instanced.has(target)) return;
    const next = new Set([...chain, target]);
    if (target.localName === 'use') visitUse(target,next);
    target.querySelectorAll('use').forEach(child => visitUse(child,next));
    instanced.add(target);
    target.querySelectorAll('*').forEach(child => instanced.add(child));
  };
  root.querySelectorAll('use').forEach(use => { if (!use.closest('defs')) visitUse(use,new Set()); });
  all.forEach((el,index) => {
    const tag = el.localName;
    if ((!draw.has(tag) && tag !== 'tspan') || el.closest('mask,clipPath,filter') || el.closest('defs') && !instanced.has(el)) return;
    const text = (tag === 'text' || tag === 'tspan') && !el.children.length ? el.textContent ?? '' : undefined;
    const paintAttribute = ['fill','stroke'].find(key => {
      const v = el.getAttribute(key);
      return v && v !== 'none' && color.test(v);
    }) ?? (text !== undefined ? 'fill' : undefined);
    const label = text?.trim() || el.id.replace(/[-_]/g, ' ') || (tag === 'g' ? 'Group' : tag) + ' ' + (layers.length + 1);
    layers.push({index,label,text,paintAttribute,paint: paintAttribute ? el.getAttribute(paintAttribute) ?? '#000000' : undefined});
  });
  if (!layers.length) throw new Error('The provider returned no editable layers.');
  return {root,elements:all,layers,width,height};
}

function replaceText(element: Element, original: string, text: string) {
  const replacement = text.slice(0, 4000);
  element.textContent = replacement;

  // Preserve the source alignment and cap longer titles at the detected bounds.
  // Stretching a short replacement to the old width distorts individual glyphs.
  const width = Number(element.getAttribute('textLength'));
  if (!width || !original) return;

  const count = Array.from(replacement).length;
  const originalCount = Array.from(original).length;
  if (!count) element.removeAttribute('textLength');
  else if (count < originalCount) element.setAttribute('textLength', String(width * count / originalCount));
}

export function editedRoot(scene: Scene, edits: Edits): Element {
  const root = scene.root.cloneNode(true) as Element;
  const elements = root.querySelectorAll('*');
  for (const layer of scene.layers) {
    const edit = edits[layer.index];
    if (!edit) continue;
    const el = elements[layer.index];
    if (layer.text !== undefined && typeof edit.text === 'string') replaceText(el, layer.text, edit.text);
    if (layer.paintAttribute && edit.color && /^#[\da-f]{6}$/i.test(edit.color)) el.setAttribute(layer.paintAttribute, edit.color);
    const {x = 0,y = 0} = edit;
    if ((x || y) && Number.isFinite(x) && Number.isFinite(y)) {
      el.setAttribute('transform', ('translate(' + x + ' ' + y + ') ' + (el.getAttribute('transform') || '')).trim());
    }
  }
  return root;
}

export function renderScene(scene: Scene, edits: Edits): string {
  return new XMLSerializer().serializeToString(editedRoot(scene, edits));
}
