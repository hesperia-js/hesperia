import { expect, test } from "bun:test";
import { join } from "node:path";

test.each([
  ["complete", "a complete browser frame serves the development document"],
  ["seal-complete", "a complete transfer seals its metadata and serves the document"],
  ["seal-cancel", "owner cancellation while the metadata seal is pending"],
  ["seal-disconnect", "peer disconnect during the metadata seal survives owner abort"],
  ["seal-null", "null metadata seal is rejected without acknowledgment"],
  ["seal-identity", "wrong metadata seal identity is rejected without acknowledgment"],
  ["seal-size", "wrong metadata seal size is rejected without acknowledgment"],
  ["seal-digest", "wrong metadata seal digest is rejected without acknowledgment"],
  ["chunk-complete", "a complete body chunk transfer serves the development document"],
  ["chunk-cancel", "owner cancellation after the body header preserves the exact reason"],
  ["chunk-disconnect", "peer disconnect during a body chunk remains visible after owner abort"],
  ["chunk-wrong", "a body chunk with a valid foreign request identity is rejected"],
  ["chunk-invalid-request", "a body chunk with a malformed request identity is rejected"],
  ["chunk-null", "a null body chunk is rejected by the frame decoder"],
  ["chunk-row", "a body chunk with the wrong body ID is rejected by the frame decoder"],
  [
    "browser-preparation-cancel",
    "owner cancellation retires the exact worker during browser preparation",
  ],
  [
    "browser-peer-disconnect",
    "peer disconnect during browser preparation remains visible after owner abort",
  ],
  ["cancel", "owner cancellation between the frame and body preserves the exact reason"],
  ["watch-cancel", "owner cancellation after an acknowledged watch preserves the exact reason"],
  [
    "watch-frame-cancel",
    "owner cancellation before the frame after an acknowledged watch preserves the exact reason",
  ],
  [
    "watch-frame-disconnect",
    "a preclosed channel after an acknowledged watch preserves the missing-frame failure",
  ],
  ["malformed", "a wrong body after an acknowledged watch survives owner cancellation"],
  ["exit", "an unowned worker exit before the first body remains a failure"],
  ["disconnect", "a disconnected worker fails even when the owner subsequently aborts"],
] as const)(
  "%s: %s",
  async (mode, _description) => {
    const child = Bun.spawn(
      [
        process.execPath,
        "--conditions=development",
        join(import.meta.dir, "development-frame-check.ts"),
        mode,
      ],
      { stdin: "ignore", stdout: "pipe", stderr: "pipe" },
    );
    const [exit, output, errors] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    if (exit !== 0 || child.signalCode !== null)
      throw new Error(`Development frame check failed: ${mode}\n${errors}${output}`);

    expect(output.trim()).toBe("Verified development frame " + mode);
  },
  90_000,
);
