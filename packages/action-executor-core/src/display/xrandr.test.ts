import assert from "node:assert/strict";
import test from "node:test";
import { parseXrandrMonitors } from "./xrandr.js";

test("reads pixel and physical dimensions from actual xrandr monitor records", () => {
  assert.deepEqual(parseXrandrMonitors("Monitors: 2\n 0: +*eDP-1 1920/309x1080/174+0+0  eDP-1\n 1: +HDMI-1 1280/340x1024/270-1280+56 HDMI-1\n"), [
    { id: "display-1", deviceName: "eDP-1", primary: true, x: 0, y: 0, width: 1920, height: 1080 },
    { id: "display-2", deviceName: "HDMI-1", primary: false, x: -1280, y: 56, width: 1280, height: 1024 },
  ]);
});

test("preserves legacy geometry, negative origins and grouped output names", () => {
  assert.deepEqual(parseXrandrMonitors("0: +*screen 1280x720+-1280+-720 screen HDMI-1"), [
    { id: "display-1", deviceName: "screen HDMI-1", primary: true, x: -1280, y: -720, width: 1280, height: 720 },
  ]);
});

test("reads real X11 split monitors with a spaced name and no attached output", () => {
  const listing = "Monitors: 2\n 0: Desk Left 800/200x900/230+0+0 \n 1: Right 800/200x900/230+800+0  screen\n";
  assert.deepEqual(parseXrandrMonitors(listing), [
    { id: "display-1", deviceName: "Desk Left", primary: false, x: 0, y: 0, width: 800, height: 900 },
    { id: "display-2", deviceName: "screen", primary: false, x: 800, y: 0, width: 800, height: 900 },
  ]);
});

test("recognizes a named primary monitor with legacy geometry and no output", () => {
  assert.deepEqual(parseXrandrMonitors("0: *Desk Left 1280x720+-1280+5"), [
    { id: "display-1", deviceName: "Desk Left", primary: true, x: -1280, y: 5, width: 1280, height: 720 },
  ]);
});

test("lets the backend fall back if one numbered monitor cannot be read", () => {
  const listing = "Monitors: 2\n 0: +*screen 800x900+0+0 screen\n 1: Desk Right not-geometry other\n";
  assert.deepEqual(parseXrandrMonitors(listing), []);
});

test("rejects malformed records without prefix backtracking", () => {
  for (const line of ["0: 1280x720+0+0", "0: +*screen not-geometry output", "0: +*screen 1280/339x720/190+0+0junk output", "0: " + "+*".repeat(500_000)]) {
    assert.deepEqual(parseXrandrMonitors(line), []);
  }
});
