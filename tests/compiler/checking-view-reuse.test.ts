import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseAuthoredSyntax } from "../../packages/compiler/src/authored-syntax.ts";
import { checkingView, createCheckingViewPair } from "../../packages/compiler/src/checking-view.ts";
import {
  createConfiguredCheckingViewPair,
  openCheckingProject,
} from "../../packages/compiler/src/checking.ts";

test("paired checking views reuse detached syntax only for identical authored input", () => {
  const source =
    'import { value } from "fixture-input"; export const view = <strong>{value}</strong>;';
  const edited = source.replaceAll("strong", "span");
  const invalid = "export const value = ;";
  const first = "first.tsx";
  const second = "second.tsx";
  const matching = "matching.tsx";
  const other = "other.tsx";
  const broken = "broken.ts";
  const reads: [string, string][] = [];
  const originals: ReturnType<typeof parseAuthoredSyntax>[] = [];
  const parse = (text: string, filename: string) => {
    reads.push([filename, text]);

    const parsed = parseAuthoredSyntax(text, filename);

    if (!originals.length) originals.push(parsed);

    return parsed;
  };
  const pair = createCheckingViewPair(parse);
  const firstView = pair.capture(source, first, false, {
    importReplacements: { "fixture-input": "./before.ts" },
  });

  pair.capture(source, second, false);
  pair.capture(source, matching, false);
  pair.capture(invalid, broken, false);

  const original = originals[0];

  if (!original) throw new Error("Expected the original parser result");

  expect(Reflect.set(original.program, "body", [])).toBe(true);
  expect(original.program.body).toEqual([]);

  const options = { importReplacements: { "fixture-input": "./after.ts" } };
  const finalView = pair.reuse(source, first, false, options);
  const independent = checkingView(source, first, false, options);

  expect(firstView.source).toContain("./before.ts");
  expect(finalView.source).toContain("./after.ts");
  expect(finalView.source).toBe(independent.source);
  expect(finalView.diagnostics).toEqual(independent.diagnostics);

  const authored = source.indexOf("strong");

  expect(finalView.generatedOffset(authored)).toBe(independent.generatedOffset(authored));

  expect(pair.reuse(source, matching, false).source).toBe(
    checkingView(source, matching, false).source,
  );

  const lateView = pair.reuse(edited, second, false);

  expect(lateView.source).toBe(checkingView(edited, second, false).source);
  expect(lateView.source).not.toBe(checkingView(source, second, false).source);
  expect(pair.reuse(source, other, false).source).toBe(checkingView(source, other, false).source);

  const refused = pair.reuse(invalid, broken, false);

  expect(refused.diagnostics).toEqual(checkingView(invalid, broken, false).diagnostics);
  expect(refused.diagnostics).toContainEqual(
    expect.objectContaining({ code: "HES-OXC", severity: "error" }),
  );

  pair.reuse(source, first, false);
  createCheckingViewPair(parse).reuse(source, first, false);

  expect(reads).toEqual([
    [first, source],
    [second, source],
    [matching, source],
    [broken, invalid],
    [second, edited],
    [other, source],
    [broken, invalid],
    [first, source],
    [first, source],
  ]);
});

test("paired checking sessions keep distinct input populations and diagnose late edits", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-checking-view-pair-"));
  const stable = join(root, "stable.ts");
  const late = join(root, "late.ts");
  const originalOnly = join(root, "original-only.ts");
  const finalOnly = join(root, "final-only.ts");
  const declaration = join(root, "config.d.ts");
  const stableSource = "export const value: string = configuredValue;";
  const earlySource = 'export const value: string = "early";';
  const changedSource = "export const value: string = 2;";
  const pair = createConfiguredCheckingViewPair();
  const originalOptions = {
    root,
    additionalFiles: [{ filename: declaration, source: "declare const configuredValue: string;" }],
  };
  const finalOptions = {
    root,
    additionalFiles: [{ filename: declaration, source: "declare const configuredValue: number;" }],
  };
  let original: Awaited<ReturnType<typeof openCheckingProject>> | undefined;
  let final: Awaited<ReturnType<typeof openCheckingProject>> | undefined;

  try {
    await writeFile(late, earlySource);

    pair.capture(originalOptions);
    original = await openCheckingProject(
      [
        { filename: stable, source: stableSource },
        { filename: late, source: await readFile(late, "utf8") },
        { filename: originalOnly, source: "export const original = true;" },
      ],
      originalOptions,
    );

    await writeFile(late, changedSource);

    pair.reuse(finalOptions);
    final = await openCheckingProject(
      [
        { filename: stable, source: stableSource },
        { filename: late, source: await readFile(late, "utf8") },
        { filename: finalOnly, source: "export const replacement = true;" },
      ],
      finalOptions,
    );

    if (!original.project || !final.project) throw new Error("Expected two native Projects");

    expect(original.project).not.toBe(final.project);
    expect(original.result.modules.map((module) => module.filename)).toEqual([
      stable,
      late,
      originalOnly,
    ]);
    expect(final.result.modules.map((module) => module.filename)).toEqual([
      stable,
      late,
      finalOnly,
    ]);
    expect(original.result.modules.flatMap((module) => module.diagnostics)).toEqual([]);
    const diagnostics = final.result.modules.flatMap((module) =>
      module.diagnostics.map((diagnostic) => [module.filename, diagnostic.code]),
    );

    expect(diagnostics).toContainEqual([stable, "TS2322"]);
    expect(diagnostics).toContainEqual([late, "TS2322"]);
  } finally {
    try {
      await final?.dispose();
    } finally {
      try {
        await original?.dispose();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  }
});
