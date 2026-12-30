import fs from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";

interface ReleaseInput {
    refName: unknown;
    refType?: unknown;
    semVer: unknown;
    majorMinorPatch: unknown;
}

interface ReleaseResult {
    version: string;
    channel: string;
    publishImages: boolean;
    baseImageTag: string;
}

export function resolveGaiaReleaseChannel({ refName, refType = "branch", semVer, majorMinorPatch }: ReleaseInput): ReleaseResult {
    requireValue("refName", refName);
    requireValue("refType", refType);
    // A fork can contain only a feature branch. It needs no release history or tags.
    if (refType === "fork") return validationResult("0.0.0-fork");
    if (refType === "pull_request") {
        const mergeRef = /^([1-9]\d*)\/merge$/.exec(refName);
        if (!mergeRef) {
            throw new Error(`Expected a pull request merge ref, got '${refName}'.`);
        }
        return validationResult(`0.0.0-pr.${mergeRef[1]}`);
    }
    requireValue("semVer", semVer);
    requireValue("majorMinorPatch", majorMinorPatch);
    if (refType === "tag") {
        requireStableVersion(semVer, majorMinorPatch);
        if (refName !== `v${semVer}`) {
            throw new Error(`Stable tag '${refName}' must exactly match GitVersion '${semVer}'.`);
        }
        return releaseResult("latest", semVer);
    }
    if (refType !== "branch") {
        throw new Error(`Unsupported Git ref type '${refType}'.`);
    }
    if (refName === "develop") {
        requirePrerelease(semVer, "alpha", "Develop");
        return validationResult(semVer);
    }
    if (refName.startsWith("release/") || refName.startsWith("hotfix/")) {
        requirePrerelease(semVer, "beta", "Release and hotfix branches");
        requireBranchVersion(refName, majorMinorPatch);
        return releaseResult("beta", semVer);
    }
    if (refName === "main") {
        requireStableVersion(semVer, majorMinorPatch);
        return validationResult(semVer);
    }
    if (["feature/", "bugfix/", "codex/", "deps/"].some(prefix => refName.startsWith(prefix))) {
        return validationResult(semVer);
    }
    throw new Error(`Branch '${refName}' is not a supported GAIA build channel.`);
}

function validationResult(version: string): ReleaseResult {
    return {
        version,
        channel: "ci",
        publishImages: false,
        baseImageTag: "latest",
    };
}

function releaseResult(channel: string, version: string): ReleaseResult {
    return {
        version,
        channel,
        publishImages: true,
        baseImageTag: version,
    };
}

function requirePrerelease(version: string, label: string, branchDescription: string) {
    if (!version.includes(`-${label}.`)) {
        const article = /^[aeiou]/i.test(label) ? "an" : "a";
        throw new Error(`${branchDescription} must produce ${article} ${label} prerelease, got '${version}'.`);
    }
}

function requireStableVersion(semVer: string, majorMinorPatch: string) {
    if (semVer !== majorMinorPatch) {
        throw new Error(`Stable releases must produce X.Y.Z without a prerelease suffix, got '${semVer}'.`);
    }
}

function requireBranchVersion(refName: string, majorMinorPatch: string) {
    const branchVersion = /^(?:release|hotfix)\/(\d+\.\d+\.\d+)$/.exec(refName)?.[1];
    if (!branchVersion) {
        throw new Error(`Branch '${refName}' must use the exact release/X.Y.Z or hotfix/X.Y.Z form.`);
    }
    if (majorMinorPatch !== branchVersion) {
        throw new Error(`Branch '${refName}' targets ${branchVersion}, but GitVersion calculated ${majorMinorPatch}. `
            + "Synchronize main back into develop before creating the next release branch.");
    }
}

function requireValue(name: string, value: unknown): asserts value is string {
    if (typeof value !== "string" || value.length === 0) {
        throw new Error(`${name} is required.`);
    }
}

function appendGitHubOutputs(outputPath: string, result: ReleaseResult) {
    const entries = {
        version: result.version,
        channel: result.channel,
        publish_images: String(result.publishImages),
        base_image_tag: result.baseImageTag,
    };
    const content = Object.entries(entries)
        .map(([name, value]) => `${name}=${value}`)
        .join("\n");
    fs.appendFileSync(outputPath, `${content}\n`, "utf8");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    const result = resolveGaiaReleaseChannel({
        refName: process.env.REF_NAME,
        refType: process.env.REF_TYPE,
        semVer: process.env.SEMVER,
        majorMinorPatch: process.env.MAJOR_MINOR_PATCH,
    });
    const outputPath = process.env.GITHUB_OUTPUT;
    if (!outputPath) {
        throw new Error("GITHUB_OUTPUT is required when resolving a workflow release channel.");
    }
    appendGitHubOutputs(outputPath, result);
    console.log(`GAIA release version ${result.version} uses channel ${result.channel}.`);
}
