import { cp, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const frameworkRoot = path.resolve(root, "..", "..");

await mkdir(path.join(root, "dist"), { recursive: true });

await cp(path.join(root, "templates"), path.join(root, "dist", "templates"), {
    recursive: true,
    force: true,
});

await cp(path.join(frameworkRoot, "firmware", "gaia-embedded-device-kit", "src"), path.join(root, "dist", "firmware-kit-src"), {
    recursive: true,
    force: true,
});
