import { editedRoot, type Edits, type Scene } from './layerDocument';

export function peers(edits: Edits, index: number): number[] {
  const link = edits[index]?.link;
  return link === undefined ? [index] : Object.keys(edits).map(Number).filter(i => edits[i]?.link === link);
}

export function canLink(scene: Scene, edits: Edits, first: number, second: number): boolean {
  const selected = peers(edits, first);
  const candidates = peers(edits, second);
  const elements = scene.elements;
  return selected.every(a => candidates.every(b => {
    const left = elements[a], right = elements[b];
    return left && right && !left.closest('defs') && !right.closest('defs') &&
      !left.contains(right) && !right.contains(left);
  }));
}

export function joinLayers(scene: Scene, edits: Edits, first: number, second: number): Edits {
  if (!canLink(scene, edits, first, second)) return edits;
  const members = [...peers(edits, first), ...peers(edits, second)];
  const link = Math.min(...members);
  const next = { ...edits };
  for (const i of members) next[i] = { ...edits[i], link };
  return next;
}

export function unlinkLayer(edits: Edits, index: number): Edits {
  const next = { ...edits };
  const remaining = peers(edits, index).filter(i => i !== index);
  for (const i of [index, ...remaining]) {
    next[i] = { ...edits[i] };
    if (i === index || remaining.length < 2) delete next[i].link;
    else next[i].link = Math.min(...remaining);
  }
  return next;
}

// Deltas are vectors, so ancestor translations (including previous manual offsets) cancel.
function parentMatrix(scene: Scene, element: Element): DOMMatrix {
  let matrix = new DOMMatrix();
  for (let parent = element.parentElement; parent && parent !== scene.root; parent = parent.parentElement) {
    const transforms = (parent as unknown as SVGGraphicsElement).transform?.baseVal;
    let local = new DOMMatrix();
    if (transforms) for (let i = 0; i < transforms.numberOfItems; i++) local = local.multiply(transforms.getItem(i).matrix);
    matrix = local.multiply(matrix);
  }
  return matrix;
}

export function moveLayers(scene: Scene, edits: Edits, index: number, dx: number, dy: number, local = false): Edits {
  const elements = scene.elements;
  if (local) {
    const m = parentMatrix(scene, elements[index]);
    [dx,dy] = [m.a * dx + m.c * dy, m.b * dx + m.d * dy];
  }
  const next = { ...edits };
  for (const i of peers(edits, index)) {
    const m = parentMatrix(scene, elements[i]).inverse();
    const x = (edits[i]?.x ?? 0) + m.a * dx + m.c * dy;
    const y = (edits[i]?.y ?? 0) + m.b * dx + m.d * dy;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return edits;
    next[i] = { ...edits[i], x: Number(x.toFixed(5)), y: Number(y.toFixed(5)) };
  }
  return next;
}

// Export adjacent siblings as an ordinary SVG group. Never reorder intervening artwork.
export function exportScene(scene: Scene, edits: Edits): string {
  const root = editedRoot(scene, edits);
  const elements = root.querySelectorAll('*');
  const links = new Map<number, Element[]>();
  for (const layer of scene.layers) {
    const id = edits[layer.index]?.link;
    if (id === undefined) continue;
    const group = links.get(id) ?? [];
    group.push(elements[layer.index]);
    links.set(id, group);
  }
  for (const [id, members] of links) {
    if (members.length < 2) continue;
    if (members.slice(1).every((el, i) => members[i].nextElementSibling === el)) {
      const wrapper = root.ownerDocument.createElementNS(root.namespaceURI, 'g');
      members[0].before(wrapper);
      wrapper.setAttribute('data-gaia-link', String(id));
      wrapper.append(...members);
    } else {
      for (const el of members) el.setAttribute('data-gaia-link', String(id));
    }
  }
  return new XMLSerializer().serializeToString(root);
}
