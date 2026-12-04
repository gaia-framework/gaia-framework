import { describe, expect, it } from 'vitest';
import { fittedImage, fitView, wheelZoomFactor, zoomView } from './imageMaskDrawing';

describe('painted image coordinates', () => {
  const image = { width: 1600, height: 900 };
  const frame = { width: 400, height: 600 };
  it('zooms smoothly in both directions across pixel, line and page wheel units', () => {
    const lineTick = wheelZoomFactor(-3, 1, 96);
    expect(lineTick).toBeGreaterThan(1);
    expect(wheelZoomFactor(-48, 0, 96)).toBeCloseTo(lineTick);
    expect(wheelZoomFactor(-0.5, 2, 96)).toBeCloseTo(lineTick);
    expect(wheelZoomFactor(48, 0, 96) * lineTick).toBeCloseTo(1);
    expect(wheelZoomFactor(0, 0, 96)).toBe(1);
    expect(wheelZoomFactor(-1200, 0, 96)).toBeLessThan(2);
  });
  it('fits a landscape source inside a portrait viewport without stretching it', () => {
    expect(fittedImage(image, frame, fitView)).toEqual({ width: 400, height: 225, scale: 0.25, left: 0, top: 187.5 });
  });
  it('keeps the original pixel under the moving pinch midpoint', () => {
    const from = { x: 150, y: 300 }, to = { x: 180, y: 310 };
    const before = fittedImage(image, frame, fitView);
    const after = fittedImage(image, frame, zoomView(image, frame, fitView, 4, from, to));
    expect((to.x - after.left) / after.scale).toBe((from.x - before.left) / before.scale);
    expect((to.y - after.top) / after.scale).toBe((from.y - before.top) / before.scale);
  });
  it('prevents panning the picture offscreen and restores its frame when zooming out', () => {
    const center = { x: 200, y: 300 };
    const zoomed = zoomView(image, frame, fitView, 2, center, { x: 5000, y: 5000 });
    expect(zoomed).toEqual({ zoom: 2, x: 200, y: 0 });
    expect(fittedImage(image, frame, zoomView(image, frame, zoomed, 0.5, center, center))).toEqual(fittedImage(image, frame, fitView));
  });
});
