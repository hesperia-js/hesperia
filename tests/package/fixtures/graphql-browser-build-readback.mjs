import assert from "node:assert/strict";
import { resolve } from "node:path";
import { readTargetedBuild } from "@hesperia/hosting";

const capture = await readTargetedBuild(resolve(".hesperia", "build"));

assert.ok("deployment" in capture, "Expected a V4 build capture");
assert.equal(capture.version, 4);
assert.equal(capture.control.kind, "server");
assert.deepEqual(capture.control.productionTarget.declaration, {
  version: 1,
  runtime: "bun",
  profile: "hono",
});
assert.ok("serverFiles" in capture.inventory, "Expected separately captured server assets");

const marker = "Apollo DevTools are unavailable in this browser build";

/** @param {ReadonlyMap<string, Blob>} files */
async function hasBrowserAdapterOutput(files) {
  for (const [path, file] of files)
    if (/\.[mc]?js$/u.test(path) && (await file.text()).includes(marker)) return true;

  return false;
}

assert.ok(
  await hasBrowserAdapterOutput(capture.inventory.files),
  "Expected the Apollo browser adapter output",
);
assert.ok(
  [...capture.inventory.serverFiles.keys()].some((path) => /\.[mc]?js$/u.test(path)),
  "Expected captured native scripts",
);
assert.ok(
  !(await hasBrowserAdapterOutput(capture.inventory.serverFiles)),
  "Browser adapter output leaked into the native capture",
);
