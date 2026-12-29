import { relative } from "node:path";
import type { PluginCaptureUseV1 } from "./plugin-pipeline.ts";
import type { CapturedPluginFile } from "./plugins.ts";

export function digestPluginCapture(
  root: string,
  files: readonly Pick<CapturedPluginFile, "filename" | "digest">[],
  uses: readonly PluginCaptureUseV1[],
): string {
  const recordFilename = (filename: string): string => {
    const local = relative(root, filename).replaceAll("\\", "/");

    return local.startsWith("../") || local === ".." ? filename.replaceAll("\\", "/") : local;
  };
  const normalizedFiles = files
    .map((file) => ({ filename: recordFilename(file.filename), digest: file.digest }))
    .sort((left, right) => left.filename.localeCompare(right.filename));
  const normalizedUses = uses.map((use) => ({
    version: use.version,
    kind: use.kind,
    filename: recordFilename(use.filename),
    digest: use.digest,
    pluginName: use.pluginName,
    importer: use.importer === undefined ? undefined : recordFilename(use.importer),
    specifier: use.specifier,
    inputDigest: use.inputDigest,
    outputDigest: use.outputDigest,
    outcome: use.outcome,
  }));

  return `sha256-${new Bun.CryptoHasher("sha256")
    .update(JSON.stringify({ files: normalizedFiles, uses: normalizedUses }))
    .digest("hex")}`;
}
