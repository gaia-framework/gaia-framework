import assert from "node:assert/strict";
import test from "node:test";
import { resolveDisplayPoint } from "./layout.js";

test("resolveDisplayPoint rejects missing coordinates", async () => {
  await assert.rejects(
    () => resolveDisplayPoint({}, async () => ({ displays: [], virtualScreen: { x: 0, y: 0, width: 0, height: 0 } })),
    /Expected numeric x and y coordinates/,
  );
});

test("resolveDisplayPoint rejects non-numeric coordinates", async () => {
  await assert.rejects(
    () => resolveDisplayPoint({ x: "left", y: 20 }, async () => ({ displays: [], virtualScreen: { x: 0, y: 0, width: 0, height: 0 } })),
    /Expected numeric x and y coordinates/,
  );
});

test("resolveDisplayPoint resolves coordinates relative to a display", async () => {
  const point = await resolveDisplayPoint({ displayId: "display-2", x: 10, y: 20 }, async () => ({
    displays: [
      { id: "display-1", primary: true, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
      { id: "display-2", primary: false, bounds: { x: 1920, y: 0, width: 1280, height: 720 } },
    ],
    virtualScreen: { x: 0, y: 0, width: 3200, height: 1080 },
  }));

  assert.deepEqual(point, { x: 1930, y: 20 });
});
