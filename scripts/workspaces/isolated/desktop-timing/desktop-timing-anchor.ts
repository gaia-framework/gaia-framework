export interface TimingAnchor {
  x: number;
  y: number;
  scale: number;
  w: number;
  h: number;
}
export type Point = [number, number];
interface Pixels {
  getImageData(x: number, y: number, width: number, height: number): Pick<ImageData, 'data'>;
}

// Runs in the synthetic viewer page. The magenta square locates the fixed HTML header.
export function installDesktopTimingAnchor() {
  const pink = (data: Uint8ClampedArray, i: number) => data[i] > 200 && data[i + 1] < 55 && data[i + 2] > 200;
  function matches(canvas: HTMLCanvasElement | null, anchor?: TimingAnchor) {
    if (!anchor || !canvas || anchor.w !== canvas.width || anchor.h !== canvas.height) return false;
    const size = Math.round(24 * anchor.scale);
    const width = size + 7;
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    const data = ctx.getImageData(anchor.x - 3, anchor.y - 3, width, width).data;
    const at = (x: number, y: number) => pink(data, 4 * (y * width + x));
    const mid = 3 + Math.floor(size / 2);
    if (!(
      at(6, mid) &&
      at(mid, 6) &&
      at(size, mid) &&
      at(mid, size) &&
      !at(0, mid) &&
      !at(mid, 0) &&
      !at(size + 6, mid) &&
      !at(mid, size + 6)
    ))
      return false;
    // A slight zoom can leave the little square intact while moving the stamp cells.
    // Check the far edge of the fixed double-click indicator for the same scale.
    const edge = Math.round(anchor.x + (496 - 16) * anchor.scale);
    const row = Math.round(anchor.y + (37 - 16) * anchor.scale);
    const strip = ctx.getImageData(edge - 4, row, 9, 1).data;
    const solid = (i: number) => Math.max(strip[i + 1], strip[i + 2]) > strip[i] + 55;

    return solid(0) && !solid(32);
  }
  function buttonScale(data: Uint8ClampedArray, width: number, x: number, y: number) {
    // Calibrate scale from the 180 CSS-pixel blue or green button beside the square.
    const solid = (xx: number) => {
      const i = 4 * ((y + 5) * width + xx);
      return (
        (data[i + 2] > data[i] + 70 && data[i + 2] > data[i + 1] + 50) ||
        (data[i + 1] > data[i] + 70 && data[i + 1] > data[i + 2] + 50)
      );
    };
    let left = x + 18;
    while (left < width && !solid(left)) left++;
    let right = left;
    while (right < width && solid(right)) right++;
    const scale = (right - left) / 180;
    return scale >= 0.65 && scale <= 2 && Math.abs(left - x - 48 * scale) <= 4 ? scale : undefined;
  }

  function locate(canvas: HTMLCanvasElement | null, previous?: TimingAnchor) {
    if (!canvas?.width || !canvas.height) return;
    if (matches(canvas, previous)) return previous;
    const width = Math.min(canvas.width, 600),
      height = Math.floor(canvas.height / 2);
    if (width < 64 || height < 65) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const data = ctx.getImageData(0, 0, width, height).data;
    for (let y = 50; y + 12 < height; y++)
      for (let x = 4; x < Math.min(100, width - 12); x++) {
        if (!pink(data, 4 * (y * width + x)) || !pink(data, 4 * ((y + 12) * width + x + 12))) continue;
        const scale = buttonScale(data, width, x, y);
        if (scale === undefined) continue;
        const anchor = { x, y, scale, w: canvas.width, h: canvas.height };
        if (matches(canvas, anchor)) return anchor;
      }
  }
  // Compression can shift the first detected magenta edge by one pixel. Accept an event at
  // the original points only when the newly located points independently give identical evidence.
  function equivalentEvidence(
    ctx: Pixels,
    previous: TimingAnchor,
    observed: TimingAnchor,
    probe: Point,
    marks: Point[],
  ) {
    const dx = observed.x - previous.x,
      dy = observed.y - previous.y;
    if (
      Math.abs(dx) > 2 ||
      Math.abs(dy) > 2 ||
      previous.scale !== observed.scale ||
      previous.w !== observed.w ||
      previous.h !== observed.h ||
      marks.length !== 34
    )
      return false;
    function color(x: number, y: number) {
      const [r, g, b] = ctx.getImageData(x, y, 1, 1).data;
      if (g > r + 55 && g > b + 50) return 'green';
      if (b > r + 70 && b > g + 50) return 'blue';
    }
    const original = color(...probe);
    if (!original || original !== color(probe[0] + dx, probe[1] + dy)) return false;
    function bits(shiftX: number, shiftY: number) {
      const [left, y] = marks[0];
      const data = ctx.getImageData(left + shiftX, y + shiftY, marks[33][0] - left + 1, 1).data;
      return marks.map(([x]) => {
        const r = data[(x - left) * 4];
        if (r <= 60) return 0;
        if (r >= 195) return 1;
        return undefined;
      });
    }
    const a = bits(0, 0),
      b = bits(dx, dy);

    return a[0] === 0 && a[33] === 1 && a.every((bit, i) => bit !== undefined && bit === b[i]);
  }
  // The guest encodes only the low 32 bits of its clock in the displayed pixels.
  // Select the nearest signed interval, including when the interval crosses a wrap.
  function stampDelta(end: number, start: number) {
    const period = 2 ** 32;
    const delta = end - start;
    return delta - period * Math.floor((delta + period / 2) / period);
  }
  const reader = { locate, matches, equivalentEvidence, stampDelta };
  window.gaiaTimingAnchor = reader;
  return reader;
}
