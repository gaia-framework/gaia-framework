import { editedRoot, type Edits, type Scene } from './layerDocument';

// Sample the rendered alpha rather than bounding boxes. Overlapping or transparent raster
// layers, masks, gradients, text and transformed <use> instances retain the SVG renderer's semantics.
export async function pickLayer(scene: Scene, edits: Edits, x: number, y: number, signal: AbortSignal, visibleInstance = false): Promise<number | undefined> {
  if (x < 0 || y < 0 || x >= 1 || y >= 1) return;
  const root = editedRoot(scene, edits);
  const elements = Array.from(root.querySelectorAll('*'));
  const indices = new Map(elements.map((el, index) => [el, index]));
  const leaves = elements.filter(el => el.localName !== 'g' && el.localName !== 'tspan' &&
    !el.closest('defs, mask, filter, clipPath, linearGradient, radialGradient') &&
    ['path','rect','ellipse','circle','image','text','line','polygon','polyline','use'].includes(el.localName));
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || !leaves.length) return;
  async function painted(start: number, end: number) {
    signal.throwIfAborted();
    leaves.forEach((leaf, i) => {
      if (i < start || i >= end) leaf.setAttribute('display','none');
      else leaf.removeAttribute('display');
    });
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(root)], { type: 'image/svg+xml' }));
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      signal.throwIfAborted();
      ctx!.clearRect(0, 0, 1, 1);
      ctx!.drawImage(image, Math.floor(x * image.naturalWidth), Math.floor(y * image.naturalHeight), 1, 1, 0, 0, 1, 1);
      return ctx!.getImageData(0,0,1,1).data[3] >= 8;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  let lo = 0, hi = leaves.length;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (await painted(mid, hi)) lo = mid;
    else hi = mid;
  }
  if (!await painted(lo, hi)) return;
  const leaf = leaves[lo];
  if (leaf.localName === 'text') {
    const text = leaf.querySelector('tspan') ?? leaf;
    return indices.get(text);
  }
  if (!visibleInstance && leaf.localName === 'use') {
    const targetId = leaf.getAttribute('href')?.slice(1);
    const ref = targetId ? elements.find(element => element.id === targetId) : undefined;
    const texts = ref?.querySelectorAll('text');
    if (ref?.localName === 'text' || texts?.length === 1 && !ref?.querySelector('image,path,rect,polygon')) {
      const text = ref?.localName === 'text' ? ref : texts![0];
      return indices.get(text.querySelector('tspan') ?? text);
    }
  }
  // Select the object (for example the whole pendant), not just one of its painted parts.
  let object = leaf;
  for (let parent = leaf.parentElement; parent && parent !== root; parent = parent.parentElement) {
    if (parent.localName === 'g' && parent.id && parent.parentElement &&
        Array.from(parent.parentElement.children).some(sibling => sibling !== parent && !['defs','filter','mask','clipPath'].includes(sibling.localName))) {
      object = parent;
    }
  }
  return indices.get(object);
}
