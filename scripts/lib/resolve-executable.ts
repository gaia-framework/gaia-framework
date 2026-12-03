import { accessSync, constants, realpathSync } from "node:fs";
import path from "node:path";
import process from "node:process";

export function resolveExecutable(environmentName: string, executableName: string): string {
    const configured = process.env[environmentName];
    if (configured) {
        if (!path.isAbsolute(configured)) {
            throw new Error(`${environmentName} must be an absolute path`);
        }
        return validateExecutable(configured, environmentName);
    }
    const extensions = process.platform === "win32"
        ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";")
        : [""];
    for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
        if (!path.isAbsolute(directory))
            continue;
        for (const extension of extensions) {
            const candidate = path.resolve(directory, `${executableName}${extension.toLowerCase()}`);
            try {
                return validateExecutable(candidate, executableName);
            }
            catch {
                // Continue to the next PATH entry.
            }
        }
    }
    throw new Error(`${executableName} was not found on PATH`);
}

function validateExecutable(candidate: string, name: string): string {
    accessSync(candidate, constants.X_OK);
    const resolved = realpathSync(candidate);
    if (!path.isAbsolute(resolved))
        throw new Error(`${name} did not resolve to an absolute path`);
    return resolved;
}
