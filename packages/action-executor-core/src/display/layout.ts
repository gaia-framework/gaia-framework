import { DisplayBounds, DisplayInfo, DisplayLayout } from "./types.js";

export function normalizeDisplayLayout(raw: any): DisplayLayout {
  const rawDisplays = Array.isArray(raw?.displays)
    ? raw.displays
    : (raw?.displays ? [raw.displays] : []);
  const displays: DisplayInfo[] = rawDisplays.map((display: any, index: number): DisplayInfo => ({
    id: String(display.id ?? `display-${index + 1}`),
    deviceName: display.deviceName,
    primary: Boolean(display.primary ?? index === 0),
    bounds: {
      x: Number(display.x ?? display.bounds?.x ?? 0),
      y: Number(display.y ?? display.bounds?.y ?? 0),
      width: Number(display.width ?? display.bounds?.width ?? 0),
      height: Number(display.height ?? display.bounds?.height ?? 0),
    },
  })).filter((display: DisplayInfo) => display.bounds.width > 0 && display.bounds.height > 0);

  const virtualScreen = raw?.virtualScreen
    ? {
        x: Number(raw.virtualScreen.x ?? 0),
        y: Number(raw.virtualScreen.y ?? 0),
        width: Number(raw.virtualScreen.width ?? 0),
        height: Number(raw.virtualScreen.height ?? 0),
      }
    : displays.reduce((bounds: DisplayBounds, display: DisplayInfo): DisplayBounds => {
        const right = Math.max(bounds.x + bounds.width, display.bounds.x + display.bounds.width);
        const bottom = Math.max(bounds.y + bounds.height, display.bounds.y + display.bounds.height);
        const left = Math.min(bounds.x, display.bounds.x);
        const top = Math.min(bounds.y, display.bounds.y);
        return {
          x: left,
          y: top,
          width: right - left,
          height: bottom - top,
        };
      }, displays[0]?.bounds ?? { x: 0, y: 0, width: 0, height: 0 });

  return { displays, virtualScreen };
}

export async function resolveDisplayPoint(
  payload: any,
  getDisplayLayout: () => Promise<DisplayLayout>,
): Promise<{ x: number; y: number }> {
  const x = Number(payload?.x);
  const y = Number(payload?.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error("Expected numeric x and y coordinates");
  }

  if (!payload?.displayId) {
    return { x, y };
  }

  const layout = await getDisplayLayout();
  const display = layout.displays.find((candidate) => (
    candidate.id === payload.displayId || candidate.deviceName === payload.displayId
  ));
  if (!display) {
    throw new Error(`Unknown displayId: ${payload.displayId}`);
  }

  return {
    x: display.bounds.x + x,
    y: display.bounds.y + y,
  };
}
