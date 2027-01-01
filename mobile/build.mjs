/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Builds the plugins and the repository that Valenced installs them from: node build.mjs [--dev]

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildSync } from "esbuild";
import { zipSync } from "fflate";

import { toOldSyntax } from "./oldSyntax.mjs";

const REPOSITORY = "https://raw.githubusercontent.com/secretnarwhal/PrivateCord/claude/dreamy-gates-gyzzmo/mobile/repo";
// The same files have to result in the same ZIP
const ZIP_DATE = "2026-01-01T00:00:00";

const root = import.meta.dirname;
const isDev = process.argv.includes("--dev");
const outDir = join(root, isDev ? "build/dev" : "repo");

function bundle(directory) {
    const { outputFiles, metafile } = buildSync({
        entryPoints: [join(directory, "index.tsx")],
        bundle: true,
        write: false,
        metafile: true,
        format: "cjs",
        target: "es2020",
        minifySyntax: !isDev
    });
    // Libraries use syntax that not every version of Discord's JS engine has
    const hasLibraries = Object.keys(metafile.inputs).some(path => path.includes("node_modules/"));
    const code = hasLibraries ? toOldSyntax(outputFiles[0].text) : outputFiles[0].text;
    // Valenced evaluates this as an expression
    return `(() => { const module = {};\n${code}\nreturn module.exports; })()`;
}

function dex(directory) {
    execFileSync(join(root, "gradlew"), ["-q", `:plugins:${directory}:bundleLibRuntimeToJarRelease`, `:plugins:${directory}:copyLibraries`], { cwd: root, stdio: "inherit" });

    const sdk = process.env.ANDROID_HOME;
    const newest = folder => readdirSync(join(sdk, folder)).sort().at(-1);
    const build = join(root, "plugins", directory, "build");
    const libraries = join(build, "libraries");
    const out = mkdtempSync(join(tmpdir(), "privatecord-"));
    execFileSync(join(sdk, "build-tools", newest("build-tools"), "d8"), [
        "--release",
        "--min-api", "24",
        "--lib", join(sdk, "platforms", newest("platforms"), "android.jar"),
        "--output", out,
        join(build, "intermediates/runtime_library_classes_jar/release/bundleLibRuntimeToJarRelease/classes.jar"),
        // Doesn't exist without libraries
        ...existsSync(libraries) ? readdirSync(libraries).map(file => join(libraries, file)) : []
    ], { stdio: "inherit" });

    const classes = readFileSync(join(out, "classes.dex"));
    rmSync(out, { recursive: true });
    return zipSync({ "classes.dex": classes }, { mtime: ZIP_DATE });
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const plugins = {};
for (const directory of readdirSync(join(root, "plugins"))) {
    const path = join(root, "plugins", directory);
    const manifest = readFileSync(join(path, "manifest.json"));
    const { id, name, description, author, icon, version, dependencies } = JSON.parse(manifest);

    const files = { "manifest.json": manifest, "index.js": Buffer.from(bundle(path)) };
    if (existsSync(join(path, "src"))) files["plugin.jar"] = dex(directory);

    const zip = zipSync(files, { mtime: ZIP_DATE });
    const fileName = `${id}@${version}.zip`;
    writeFileSync(join(outDir, fileName), zip);

    plugins[id] = {
        name, description, author, icon,
        channels: { latest: version },
        versions: {
            [version]: {
                url: `${REPOSITORY}/${fileName}`,
                sha256: createHash("sha256").update(zip).digest("hex"),
                size: zip.length,
                dependencies
            }
        }
    };
    console.log(`Built ${fileName}`);
}

const index = { format: 1, name: "PrivateCord", description: "PrivateCord's plugins for Android", plugins };
writeFileSync(join(outDir, "index.json"), JSON.stringify(index, null, 4) + "\n");
