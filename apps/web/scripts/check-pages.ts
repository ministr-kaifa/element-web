/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const output = process.argv[2] ?? "webapp";
// A project Pages deployment serves the application under a path, not at the origin root.
const root = new URL("https://example.github.io/element-web/");

function assertFile(relative: string): string {
    const url = new URL(relative, root);
    assert.equal(url.origin, root.origin);
    assert.ok(url.pathname.startsWith(root.pathname), `Asset outside project scope: ${relative}`);
    const path = join(output, decodeURIComponent(url.pathname.slice(root.pathname.length)));
    assert.ok(statSync(path).isFile(), `Missing file: ${path}`);
    return path;
}

const html = readFileSync(assertFile("index.html"), "utf8");
const manifestLink = html.match(/<link rel="manifest" href="([^"]+)"/)?.[1];
assert.ok(manifestLink, "Expected an install manifest.");
const manifest = JSON.parse(readFileSync(assertFile(manifestLink), "utf8"));
assert.equal(new URL(manifest.scope, root).href, root.href);
assertFile(manifest.start_url);
assert.equal(manifest.display, "standalone");
for (const size of [192, 512]) {
    const icon = manifest.icons.find(({ sizes }: { sizes: string }) => sizes === `${size}x${size}`);
    assert.ok(icon, `Missing ${size}px install icon.`);
    const png = readFileSync(assertFile(icon.src));
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
}

assert.match(html, /rel="apple-touch-icon"/);
assertFile("sw.js");
assertFile("config.json");
const assets = [...html.matchAll(/(?:src|href)="([^"]+\.(?:css|js|png|woff2))"/g)];
assert.ok(
    assets.some(([, asset]) => asset.endsWith("/bundle.js")),
    "Expected the production app bundle.",
);
for (const [, asset] of assets) assertFile(asset);
