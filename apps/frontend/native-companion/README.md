# Native companion renderer

GAIA's native clients use the same Three.js scene, model, expressions and reaction sequencing as the web voice companion. The host is a small local presentation surface. Native code owns settings, accessibility, activity, authenticated requests, navigation and audio.

## Build

With the framework workspace dependencies installed, run these commands from the repository root. Adjust the sibling checkout locations as needed.

```sh
yarn tsc -p apps/frontend/native-companion/tsconfig.json
yarn node apps/frontend/native-companion/build.mjs \
  ../gaia-android/core/ui/src/main/assets/companion \
  ../gaia-ios/Gaia/CompanionRenderer \
  ../gaia-windows/src/GaiaDesktop.WinUI/Assets/Companion
```

Each output contains the same self-contained `index.html` and `voice-companion/calm.webp`. Replace both when rebuilding. Compare the emitted SHA-256 values. Regenerate the bundle after changing a script or the stylesheet. The content security policy pins both scripts and the stylesheet by SHA-256. Confirm that the canvas appears, the still image takes over with reduced motion, and the page reports no policy violations or external requests. Keep the viewer and Blender projects separate.

## Checking the first typing gesture

Use a fresh renderer and measure the first appearance of the laptop separately from later plays. The laptop uses its own reveal shader. The shared scene prepares it with the body while the loading poster is visible. Check both time to ready and the longest frame interval on the first typing gesture. Aggregate frame rates can hide a single pause.

## Native host contract

1. Use the native poster for a still image or reduced motion. Skip decision requests in those modes. When disabled, omit both the view and its requests.
2. Load the bundled document only. Deny external navigation, new windows, permissions and downloads. Use a noninteractive, accessibility-hidden web surface. Keep labels and actionable controls native.
3. Pass a **complete snapshot** through `window.gaiaCompanion.update(snapshot)` or WebView2 JSON messages. Serialize values as data. Never send chat text, location, audio, credentials, server URLs or user identifiers to the renderer.
4. Wait for `window.gaiaCompanion.status()` to return `ready` before hiding the native poster. Other states are `loading`, `failed`, `paused` and `still`. The scene uses a worker where supported and can render directly in the embedded browser. Handle a load failure with a still image without disrupting a call or chat.
5. Pause hidden surfaces. Dispose the player with `window.gaiaCompanion.dispose()` and release the native view on teardown. Clear pending directions when ownership changes.

| Field | Meaning |
| --- | --- |
| `phase`, `level` | `idle`, `attend`, `busy` or `speaking` with optional normalized speech level |
| `style` | `balanced`, `calm` or `lively` |
| `direction`, `cueId` | Validated GAIA pose and optional sequence. Change the ID once per new direction. Keep the same ID for level updates. |
| `interrupt`, `moodReset` | Increment on interruption or change of conversation respectively. Clear stale directions first. |
| `completed` | Brief soft finish before returning to the ordinary run summary |
| `paused`, `still` | Stop the scene while hidden or when animation is disabled |
| `preview` | Local settings demonstration. No service or microphone access. |

Before distribution check the preview, interruption, background and foreground transitions, disabling, reduced motion, graphics failure and repeated disposal in each native host. Confirm the same assets and no network requests from the viewer. A desktop WebKit check does not verify SwiftUI or WKWebView on an Apple device.
