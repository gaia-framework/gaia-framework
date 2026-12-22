import { useEffect, useState } from 'react';
import { editedRoot, type Edits, type Scene } from './layerDocument';

type Bounds = { left: number; top: number; width: number; height: number };

/** Measure painted pixels so transparent padding never selects the whole canvas. */
export function paintedBounds(rgba: Uint8ClampedArray, width: number, height: number): Bounds | undefined {
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3] < 8) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }

  if (right < left) return undefined;
  return {
    left: left / width,
    top: top / height,
    width: (right + 1 - left) / width,
    height: (bottom + 1 - top) / height,
  };
}

// A shared text layer is often painted through one or more <use> elements.
// Follow local references back to the canvas without touching the editable document.
function visibleInstances(root: Element, selected: Element) {
  const uses = new Map<string, Element[]>();
  for (const instance of root.querySelectorAll('use')) {
    const href = instance.getAttribute('href');
    if (!href) continue;
    const group = uses.get(href) ?? [];
    group.push(instance);
    uses.set(href, group);
  }

  const visible = new Set<Element>();
  const queue = new Set([selected]);
  for (const item of queue) {
    if (!item.closest('defs')) {
      visible.add(item);
      continue;
    }
    for (let node: Element | null = item; node && node.localName !== 'defs'; node = node.parentElement) {
      if (!node.id) continue;
      for (const instance of uses.get('#' + node.id) ?? []) queue.add(instance);
    }
  }
  return visible;
}

export function isolateLayer(scene: Scene, edits: Edits, index: number) {
  const root = editedRoot(scene, edits);
  const items = root.querySelectorAll('*');
  const selected = items[index];
  const keep = new Set<Element>();
  const targets = selected.closest('defs') ? visibleInstances(root, selected) : [selected];
  for (const target of targets) {
    for (let node: Element | null = target; node && !keep.has(node); node = node.parentElement) keep.add(node);
  }

  for (const { index: other } of scene.layers) {
    const element = items[other];
    if (!keep.has(element) && !selected.contains(element) && !element.closest('defs')) {
      element.setAttribute('display', 'none');
    }
  }
  return root;
}

// Keep SVG markup detached. This extra render is bounded, and never enters drafts or exports.
async function measure(scene: Scene, edits: Edits, index: number, signal: AbortSignal) {
  const root = isolateLayer(scene, edits, index);
  const blob = new Blob([new XMLSerializer().serializeToString(root)], { type: 'image/svg+xml' });
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    signal.throwIfAborted();

    const scale = Math.min(1, 400 / Math.max(scene.width, scene.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(scene.width * scale);
    canvas.height = Math.ceil(scene.height * scale);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return undefined;

    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    return paintedBounds(data, canvas.width, canvas.height);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export default function LayerOutline({ scene, edits, index }: Readonly<{ scene: Scene; edits: Edits; index: number }>) {
  const [bounds, setBounds] = useState<Bounds>();
  useEffect(() => {
    const controller = new AbortController();
    setBounds(undefined);
    // Coalesce typing and repeated key movements before decoding a second copy.
    const timer = window.setTimeout(() => {
      void measure(scene, edits, index, controller.signal)
        .then(value => { if (!controller.signal.aborted) setBounds(value); })
        .catch(() => { /* Layer selection remains available in the inspector. */ });
    }, 110);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [scene, edits, index]);

  if (!bounds) return null;

  return <span className="layer-outline" aria-hidden="true" style={{
    left: bounds.left * 100 + '%',
    top: bounds.top * 100 + '%',
    width: bounds.width * 100 + '%',
    height: bounds.height * 100 + '%',
  }} />;
}
