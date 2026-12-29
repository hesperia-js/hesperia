import { expect, test } from "bun:test";
import { join } from "node:path";

test.each([
  ["complete", "a complete browser frame serves the development document"],
  ["chunk-complete", "a complete body chunk transfer serves the development document"],
  ["chunk-cancel", "owner cancellation after the body header preserves the exact reason"],
  ["chunk-disconnect", "peer disconnect during a body chunk remains visible after owner abort"],
  ["chunk-wrong", "a body chunk with the wrong request identity is rejected"],
  ["chunk-null", "a null body chunk is rejected by the frame decoder"],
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
