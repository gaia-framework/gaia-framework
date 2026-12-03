import { ActionContext } from "../types.js";
import { assertPermission } from "./paths.js";
import { resolveDisplayBackend } from "../display/index.js";
import { createHash } from "node:crypto";

function responseAction(context: ActionContext, fallback: string): string {
  return context.action || fallback;
}

async function sendDisplayResponse(
  context: ActionContext,
  fallbackAction: string,
  run: () => Promise<unknown>,
): Promise<void> {
  const action = responseAction(context, fallbackAction);
  try {
    assertPermission(context.env, "gui");
    const payload = await run();
    context.sendResp({
      id: context.messageId,
      action,
      success: true,
      payload,
    });
  } catch (error: any) {
    context.sendResp({
      id: context.messageId,
      action,
      success: false,
      error: error?.message || String(error),
    });
  }
}

async function getDisplayBackend(context: ActionContext) {
  return context.env.displayBackend ?? resolveDisplayBackend();
}

export async function guiClick(payload: any, context: ActionContext) {
  await sendDisplayResponse(context, "gui_click", async () => {
    const backend = await getDisplayBackend(context);
    return backend.click(payload, context);
  });
}

export async function guiType(payload: any, context: ActionContext) {
  await sendDisplayResponse(context, "gui_type", async () => {
    const backend = await getDisplayBackend(context);
    return backend.typeText(payload, context);
  });
}

export async function guiScreenshot(payload: any, context: ActionContext) {
  await sendDisplayResponse(context, "gui_screenshot", async () => {
    const backend = await getDisplayBackend(context);
    const result = await backend.screenshot(payload, context);
    return context.artifacts ? publishScreenshotArtifacts(result, context) : result;
  });
}

async function publishScreenshotArtifacts(result: unknown, context: ActionContext): Promise<unknown> {
  if (!isRecord(result) || !Array.isArray(result.screenshots)) return result;
  const screenshots = [];
  for (const candidate of result.screenshots) {
    if (!isRecord(candidate) || typeof candidate.image !== "string") continue;
    const bytes = Buffer.from(candidate.image, "base64");
    if (bytes.length === 0) continue;
    const artifact = await context.artifacts!.publish({
      purpose: "screenshot",
      contentType: "image/png",
      data: bytes,
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      parent: { type: "command", id: context.messageId },
    });
    const { image: _image, ...metadata } = candidate;
    screenshots.push({ ...metadata, mediaId: artifact.mediaId, mimeType: artifact.contentType, fileSize: artifact.size });
  }
  if (screenshots.length === 0) throw new Error("Screenshot artifact could not be published");
  return {
    ...result,
    image: undefined,
    mediaId: screenshots[0].mediaId,
    screenshots,
  };
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function guiDisplayInfo(payload: any, context: ActionContext) {
  await sendDisplayResponse(context, "gui_display_info", async () => {
    const backend = await getDisplayBackend(context);
    return backend.displayInfo(payload, context);
  });
}

export async function guiDoubleClick(payload: any, context: ActionContext) {
  await sendDisplayResponse(context, "gui_double_click", async () => {
    const backend = await getDisplayBackend(context);
    return backend.doubleClick(payload, context);
  });
}

export async function guiDrag(payload: any, context: ActionContext) {
  await sendDisplayResponse(context, "gui_drag", async () => {
    const backend = await getDisplayBackend(context);
    return backend.drag(payload, context);
  });
}

export async function guiMove(payload: any, context: ActionContext) {
  await sendDisplayResponse(context, "gui_move", async () => {
    const backend = await getDisplayBackend(context);
    return backend.move(payload, context);
  });
}

export async function guiKeypress(payload: any, context: ActionContext) {
  await sendDisplayResponse(context, "gui_keypress", async () => {
    const backend = await getDisplayBackend(context);
    return backend.keypress(payload, context);
  });
}

export async function guiWait(payload: any, context: ActionContext) {
  await sendDisplayResponse(context, "gui_wait", async () => {
    const backend = await getDisplayBackend(context);
    return backend.wait(payload, context);
  });
}

export async function guiScroll(payload: any, context: ActionContext) {
  await sendDisplayResponse(context, "gui_scroll", async () => {
    const backend = await getDisplayBackend(context);
    return backend.scroll(payload, context);
  });
}
