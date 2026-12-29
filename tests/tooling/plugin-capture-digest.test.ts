import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digestPluginCapture } from "../../packages/tooling/src/plugin-capture-digest.ts";
import type { PluginCaptureUseV1 } from "../../packages/tooling/src/plugin-pipeline.ts";

test("plugin capture digest preserves ordered consumers and their optional evidence", () => {
  const root = join(tmpdir(), "plugin-capture", "project");
  const importer = join(root, "src", "app.tsx");
  const filename = join(root, "src", "theme.css");
  const digest = `sha256-${"a".repeat(64)}`;
  const importerDigest = `sha256-${"b".repeat(64)}`;
  const inputDigest = "c".repeat(64);
  const outputDigest = "d".repeat(64);
  const files = [
    { filename, digest },
    { filename: importer, digest: importerDigest },
  ];
  const observed = {
    version: 1,
    kind: "plugin-transform-source",
    pluginName: "styling",
    importer,
    inputDigest,
    outputDigest,
    outcome: "returned",
    filename,
    digest,
  } as const satisfies PluginCaptureUseV1;
  const received = {
    version: 1,
    kind: "plugin-transform-source",
    filename,
    digest,
    pluginName: "styling",
    importer,
    inputDigest,
    outputDigest,
    outcome: "returned",
  } as const satisfies PluginCaptureUseV1;
  const stylesheet = {
    version: 1,
    kind: "stylesheet-import",
    filename,
    digest,
    importer,
    specifier: "./theme.css",
  } as const satisfies PluginCaptureUseV1;

  expect(JSON.stringify(observed)).not.toBe(JSON.stringify(received));

  const expected = digestPluginCapture(root, files, [observed, stylesheet]);

  expect(digestPluginCapture(root, [...files].reverse(), [received, stylesheet])).toBe(expected);
  expect(digestPluginCapture(root, files, [stylesheet, received])).not.toBe(expected);
  expect(digestPluginCapture(root, files, [received])).not.toBe(expected);
  expect(
    digestPluginCapture(root, files, [received, { ...stylesheet, specifier: "./other.css" }]),
  ).not.toBe(expected);
  expect(
    digestPluginCapture(root, files, [{ ...received, outputDigest: "e".repeat(64) }, stylesheet]),
  ).not.toBe(expected);
  expect(
    digestPluginCapture(root, files, [{ ...received, outcome: "no-result" }, stylesheet]),
  ).not.toBe(expected);
  expect(
    digestPluginCapture(
      root,
      [
        { filename, digest },
        { filename: importer, digest },
      ],
      [received, stylesheet],
    ),
  ).not.toBe(expected);
});
