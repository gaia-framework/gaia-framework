import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveGaiaReleaseChannel } from "./resolve-gaia-release-channel.ts";

test("release-channel bootstrap writes workflow outputs with native Node stripping", () => {
    const directory = mkdtempSync(join(tmpdir(), 'gaia-release-bootstrap-'));
    try {
        const output = join(directory, 'outputs');
        const result = spawnSync(process.execPath, [fileURLToPath(new URL('./resolve-gaia-release-channel.ts', import.meta.url))], {
            encoding: 'utf8',
            env: {
                ...process.env,
                NODE_OPTIONS: '',
                REF_NAME: 'v18.1.0',
                REF_TYPE: 'tag',
                SEMVER: '18.1.0',
                MAJOR_MINOR_PATCH: '18.1.0',
                GITHUB_OUTPUT: output,
            },
            timeout: 5000,
        });
        assert.equal(result.status, 0, result.stderr);
        assert.equal(readFileSync(output, 'utf8'), 'version=18.1.0\nchannel=latest\npublish_images=true\nbase_image_tag=18.1.0\n');
    }
    finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("a pull request merge ref gets a validation version without GitVersion", () => {
    const input = { refType: "pull_request", semVer: undefined, majorMinorPatch: undefined };
    assert.deepEqual(resolveGaiaReleaseChannel({ ...input, refName: "42/merge" }), {
        version: "0.0.0-pr.42",
        channel: "ci",
        publishImages: false,
        baseImageTag: "latest",
    });
    for (const refName of ["release/1.2.3", "v1.2.3", "42/head"]) {
        assert.throws(() => resolveGaiaReleaseChannel({ ...input, refName }), /pull request merge ref/);
    }
});

test("develop labels its alpha build for validation without publishing", () => {
    assert.deepEqual(resolveGaiaReleaseChannel({
        refName: "develop",
        semVer: "18.1.0-alpha.42",
        majorMinorPatch: "18.1.0",
    }), {
        version: "18.1.0-alpha.42",
        channel: "ci",
        publishImages: false,
        baseImageTag: "latest",
    });
});

test("fork pushes validate without release history even with a release-shaped ref", () => {
    for (const refName of ["feature/code/test", "main", "release/2.0.0", "v2.0.0"]) {
        const result = resolveGaiaReleaseChannel({
            refType: "fork", refName, semVer: undefined, majorMinorPatch: undefined,
        });
        assert.deepEqual(result, {
            version: "0.0.0-fork",
            channel: "ci",
            publishImages: false,
            baseImageTag: "latest",
        });
    }
});

test("release and hotfix branches publish beta", () => {
    for (const [refName, version] of [
        ["release/18.1.0", "18.1.0"],
        ["hotfix/18.0.1", "18.0.1"],
    ]) {
        const result = resolveGaiaReleaseChannel({
            refName,
            semVer: `${version}-beta.3`,
            majorMinorPatch: version,
        });
        assert.equal(result.channel, "beta");
        assert.equal(result.publishImages, true);
    }
});

test("main validates without publishing before the stable tag exists", () => {
    assert.deepEqual(resolveGaiaReleaseChannel({
        refName: "main",
        semVer: "18.1.0",
        majorMinorPatch: "18.1.0",
    }), {
        version: "18.1.0",
        channel: "ci",
        publishImages: false,
        baseImageTag: "latest",
    });
});

test("a stable tag publishes the main release and latest channel", () => {
    assert.deepEqual(resolveGaiaReleaseChannel({
        refName: "v18.1.0",
        refType: "tag",
        semVer: "18.1.0",
        majorMinorPatch: "18.1.0",
    }), {
        version: "18.1.0",
        channel: "latest",
        publishImages: true,
        baseImageTag: "18.1.0",
    });
});

test("feature, bugfix, Codex and dependency branches validate images without publishing", () => {
    for (const [refName, semVer] of [
        ["feature/multi-instance-support", "18.1.0-multi-instance-support.12"],
        ["bugfix/catalog", "18.1.0-catalog.1"],
        ["codex/android-production-acceptance", "18.1.0-codex-android-production-acceptance.1"],
        ["deps/dependabot-2026-12", "18.1.0-dependabot-2026-12.1"],
    ]) {
        assert.deepEqual(resolveGaiaReleaseChannel({
            refName,
            semVer,
            majorMinorPatch: "18.1.0",
        }), {
            version: semVer,
            channel: "ci",
            publishImages: false,
            baseImageTag: "latest",
        });
    }
});

test("rejects a branch whose GitVersion label contradicts its channel", () => {
    assert.throws(() => resolveGaiaReleaseChannel({
        refName: "develop",
        semVer: "18.1.0-beta.1",
        majorMinorPatch: "18.1.0",
    }), /must produce an alpha prerelease/);
    assert.throws(() => resolveGaiaReleaseChannel({
        refName: "main",
        semVer: "18.1.0-alpha.1",
        majorMinorPatch: "18.1.0",
    }), /Stable releases must produce X.Y.Z/);
});

test("rejects ambiguous or mismatched release branch versions", () => {
    assert.throws(() => resolveGaiaReleaseChannel({
        refName: "release/next",
        semVer: "18.1.0-beta.1",
        majorMinorPatch: "18.1.0",
    }), /exact release\/X\.Y\.Z or hotfix\/X\.Y\.Z form/);
    assert.throws(() => resolveGaiaReleaseChannel({
        refName: "release/18.1.0",
        semVer: "17.2.0-beta.1",
        majorMinorPatch: "17.2.0",
    }), /targets 18\.1\.0, but GitVersion calculated 17\.2\.0/);
});

test("rejects prerelease and mismatched stable tags", () => {
    assert.throws(() => resolveGaiaReleaseChannel({
        refName: "v18.1.0-beta.1",
        refType: "tag",
        semVer: "18.1.0-beta.1",
        majorMinorPatch: "18.1.0",
    }), /Stable releases must produce X.Y.Z/);
    assert.throws(() => resolveGaiaReleaseChannel({
        refName: "v18.1.1",
        refType: "tag",
        semVer: "18.1.0",
        majorMinorPatch: "18.1.0",
    }), /must exactly match GitVersion/);
});
