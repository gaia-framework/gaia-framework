export interface Point { x: number; y: number }
export interface Stroke { erase: boolean; width: number; points: Point[] }
export interface ImageView { zoom: number; x: number; y: number }
export interface Size { width: number; height: number }

export const fitView: ImageView = { zoom: 1, x: 0, y: 0 };
export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function fittedImage(image: Size, stage: Size, view: ImageView) {
  const scale = Math.min(stage.width / image.width, stage.height / image.height) * view.zoom;
  const width = image.width * scale;
  const height = image.height * scale;
  const limitX = Math.max(0, (width - stage.width) / 2);
  const limitY = Math.max(0, (height - stage.height) / 2);
  return { width, height, scale, left: (stage.width - width) / 2 + clamp(view.x, -limitX, limitX),
    top: (stage.height - height) / 2 + clamp(view.y, -limitY, limitY) };
}

/** Normalize pixel, line and page wheel events before scaling; bound a single large wheel tick. */
export function wheelZoomFactor(deltaY: number, deltaMode: number, frameHeight: number): number {
  const unit = deltaMode === 1 ? 16 : deltaMode === 2 ? frameHeight : 1;
  return Math.exp(-clamp(deltaY * unit, -240, 240) / 400);
}

/** Keep the source pixel at the zoom anchor stationary within the pan bounds. */
export function zoomView(image: Size, stage: Size, view: ImageView, nextZoom: number, from: Point, to: Point): ImageView {
  const zoom = clamp(nextZoom, 1, 8);
  const previous = fittedImage(image, stage, view);
  const ratio = zoom / view.zoom;
  const width = previous.width * ratio;
  const height = previous.height * ratio;
  const limitX = Math.max(0, (width - stage.width) / 2);
  const limitY = Math.max(0, (height - stage.height) / 2);
  return { zoom, x: clamp(to.x - (from.x - previous.left) * ratio - (stage.width - width) / 2, -limitX, limitX),
    y: clamp(to.y - (from.y - previous.top) * ratio - (stage.height - height) / 2, -limitY, limitY) };
}

export const selectionColor = '#00c9ed';

export function paintSegment(context: CanvasRenderingContext2D, stroke: Stroke, index: number) {
  const point = stroke.points[index];
  context.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over';
  context.fillStyle = context.strokeStyle = selectionColor;
  context.lineWidth = stroke.width;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.beginPath();
  if (index === 0) {
    context.arc(point.x, point.y, stroke.width / 2, 0, Math.PI * 2);
    context.fill();
  } else {
    const previous = stroke.points[index - 1];
    context.moveTo(previous.x, previous.y);
    context.lineTo(point.x, point.y);
    context.stroke();
  }
  context.globalCompositeOperation = 'source-over';
}

/** Convert the display overlay's coverage into an opaque, source-sized grayscale PNG. */
export async function exportMask(layer: HTMLCanvasElement): Promise<Blob> {
  const output = document.createElement('canvas');
  output.width = layer.width;
  output.height = layer.height;
  const context = output.getContext('2d');
  if (!context) throw new Error('The selection could not be saved.');
  try {
    context.drawImage(layer, 0, 0);
    context.globalCompositeOperation = 'source-in';
    context.fillStyle = 'white';
    context.fillRect(0, 0, output.width, output.height);
    context.globalCompositeOperation = 'destination-over';
    context.fillStyle = 'black';
    context.fillRect(0, 0, output.width, output.height);
    // Read narrow bands so checking an erased 4K selection never needs a second full RGBA copy.
    let selected = false;
    for (let y = 0; y < output.height && !selected; y += 64) {
      const { data } = context.getImageData(0, y, output.width, Math.min(64, output.height - y));
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 0) { selected = true; break; }
      }
    }
    if (!selected) throw new Error('Brush over an area to select it.');
    return await new Promise<Blob>((resolve, reject) => output.toBlob(
      blob => blob ? resolve(blob) : reject(new Error('The selection could not be saved.')), 'image/png'));
  } finally { output.width = output.height = 0; }
}

export async function restoreMask(blob: Blob, size: Size): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(blob);
  try {
    if (bitmap.width !== size.width || bitmap.height !== size.height) throw new Error('The selection no longer matches this image.');
    const base = document.createElement('canvas');
    base.width = size.width;
    base.height = size.height;
    const context = base.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('The selection could not be opened.');
    context.drawImage(bitmap, 0, 0);
    for (let y = 0; y < size.height; y += 64) {
      const band = context.getImageData(0, y, size.width, Math.min(64, size.height - y));
      for (let i = 0; i < band.data.length; i += 4) band.data[i + 3] = band.data[i];
      context.putImageData(band, 0, y);
    }
    context.globalCompositeOperation = 'source-in';
    context.fillStyle = selectionColor;
    context.fillRect(0, 0, size.width, size.height);
    return base;
  } finally { bitmap.close(); }
}
