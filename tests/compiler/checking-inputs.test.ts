import { expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CheckingInputSnapshot } from "../../packages/compiler/src/checking-inputs.ts";
import { checkProjectModules, openCheckingProject } from "../../packages/compiler/src/checking.ts";
import { ModuleResolver } from "../../packages/compiler/src/module-resolution.ts";
import { normalizeFilename } from "../../packages/compiler/src/utils.ts";

test("captures a declaration on first existence check and keeps its bytes immutable", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-checking-inputs-"));
  const physicalRoot = join(root, "physical");
  const aliasRoot = join(root, "alias");
  const declaration = join(physicalRoot, "node_modules/replacement/types/api.d.ts");
  const aliasedDeclaration = join(aliasRoot, "node_modules/replacement/types/api.d.ts");

  try {
    await mkdir(physicalRoot);
    await symlink(physicalRoot, aliasRoot, process.platform === "win32" ? "junction" : "dir");
    await mkdir(join(physicalRoot, "node_modules/replacement/types"), { recursive: true });

    await writeFile(declaration, "export declare const label: string;", { encoding: "utf8" });

    const snapshot = new CheckingInputSnapshot(new Map());

    expect(snapshot.fileExists(declaration)).toBe(true);

    expect(snapshot.captured).toHaveLength(1);

    const captured = snapshot.captured[0]!;

    expect(captured.filename).toBe(declaration);

    expect(captured.source).toContain("label: string");

    await writeFile(declaration, "export declare const label: number;", { encoding: "utf8" });

    expect(snapshot.readFile(declaration)).toBe(captured.source);

    expect(snapshot.readFile(aliasedDeclaration)).toBe(captured.source);

    expect(snapshot.captured[0]!.digest).toBe(captured.digest);

    await rm(declaration);

    expect(snapshot.fileExists(declaration)).toBe(true);

    expect(snapshot.fileExists(aliasedDeclaration)).toBe(true);

    expect(snapshot.readFile(declaration)).toBe(captured.source);

    expect(snapshot.readFile(aliasedDeclaration)).toBe(captured.source);

    const virtual = new CheckingInputSnapshot(
      new Map([
        [normalizeFilename(aliasedDeclaration), "virtual alias source"],
        [normalizeFilename(declaration), "virtual physical source"],
      ]),
    );

    expect(virtual.readFile(declaration)).toBe("virtual physical source");

    expect(virtual.readFile(aliasedDeclaration)).toBe("virtual alias source");

    const lateFiles = new Map<string, string>();
    const lateVirtual = new CheckingInputSnapshot(lateFiles);

    lateFiles.set(normalizeFilename(aliasedDeclaration), "virtual alias source added later");

    expect(lateVirtual.fileExists(declaration)).toBe(true);

    expect(lateVirtual.readFile(declaration)).toBe("virtual alias source added later");

    const supplied = new CheckingInputSnapshot(new Map());

    supplied.capture(aliasedDeclaration, captured.source);

    expect(supplied.fileExists(declaration)).toBe(true);
    expect(supplied.readFile(declaration)).toBe(captured.source);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("remembers a missing declaration instead of falling back after it appears", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-checking-inputs-"));
  const physicalRoot = join(root, "physical");
  const aliasRoot = join(root, "alias");
  const declaration = join(physicalRoot, "node_modules/replacement/types/api.d.ts");
  const aliasedDeclaration = join(aliasRoot, "node_modules/replacement/types/api.d.ts");

  try {
    await mkdir(physicalRoot);
    await symlink(physicalRoot, aliasRoot, process.platform === "win32" ? "junction" : "dir");

    const snapshot = new CheckingInputSnapshot(new Map());

    expect(snapshot.fileExists(declaration)).toBe(false);

    await mkdir(join(physicalRoot, "node_modules/replacement/types"), { recursive: true });

    await writeFile(declaration, "export declare const label: string;", { encoding: "utf8" });

    expect(snapshot.fileExists(declaration)).toBe(false);

    expect(snapshot.fileExists(aliasedDeclaration)).toBe(false);

    expect(snapshot.readFile(declaration)).toBeNull();

    expect(snapshot.readFile(aliasedDeclaration)).toBeNull();

    expect(snapshot.captured).toStrictEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a toolchain read can fall back until an existence check records the missing file", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-checking-toolchain-"));
  const lib = join(root, "node_modules/typescript/lib");
  const filename = join(lib, "lib.dom.d.ts");

  try {
    await mkdir(lib, { recursive: true });

    const fallback = new CheckingInputSnapshot(new Map());
    const missing = new CheckingInputSnapshot(new Map());

    expect(fallback.readFile(filename)).toBeUndefined();
    expect(missing.readFile(filename)).toBeUndefined();
    expect(missing.fileExists(filename)).toBe(false);

    await writeFile(filename, "export type Available = true;");

    expect(fallback.fileExists(filename)).toBe(true);
    expect(fallback.readFile(filename)).toBe("export type Available = true;");
    expect(fallback.captured).toStrictEqual([]);
    expect(missing.fileExists(filename)).toBe(false);
    expect(missing.readFile(filename)).toBeNull();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("checking captures dependencies of the supplied project without opening an extra workspace project", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-checking-project-"));
  const dependency = join(root, "other-types.d.ts");
  const other = {
    filename: join(root, "other.ts"),
    source: 'import type { Other } from "./other-types.d.ts"; export const other: Other = 1;',
  };
  const entry = { filename: join(root, "entry.ts"), source: "export const value = 1;" };

  try {
    await writeFile(dependency, "export type Other = number;");

    await writeFile(other.filename, other.source);

    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ESNext",
          module: "ESNext",
          moduleResolution: "Bundler",
          types: [],
          skipLibCheck: true,
        },
        include: ["other.ts"],
      }),
    );

    const selected = await checkProjectModules([entry], { root });

    expect(selected.diagnostics).toStrictEqual([]);

    expect(selected.checkingInputs.some((input) => input.filename === dependency)).toBe(false);

    const included = await checkProjectModules([entry, other], { root });

    expect(included.diagnostics).toStrictEqual([]);

    expect(included.checkingInputs.some((input) => input.filename === dependency)).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("repeated checking retains the captured public type target in dependency records", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-reused-checking-inputs-"));
  const library = join(root, "node_modules/replacement");
  const declaration = join(library, "index.d.ts");
  const entry = {
    filename: join(root, "entry.ts"),
    source: 'import { label } from "chosen-library"; export const display: string = label;',
  };
  const original = "export declare const label: string;";
  const updated = "export declare const label: number;";
  const resolutionOverrides = { browser: { "chosen-library": "replacement" } };

  try {
    await mkdir(library, { recursive: true });

    await writeFile(
      join(library, "package.json"),
      JSON.stringify({
        name: "replacement",
        type: "module",
        exports: { ".": { types: "./index.d.ts", default: "./index.js" } },
      }),
    );

    await writeFile(join(library, "index.js"), 'export const label = "initial";');

    await writeFile(declaration, original);

    const sources = new Map([[entry.filename, entry.source]]);
    const resolution = new ModuleResolver(root, sources, "production", resolutionOverrides.browser);
    const options = { root, resolution, resolutionOverrides, browserTarget: true };
    const initial = await checkProjectModules([entry], options);

    const declarationIdentity = normalizeFilename(realpathSync(declaration));
    const dependency = (result: typeof initial) =>
      result.checkingInputs.find(
        (input) => normalizeFilename(realpathSync(input.filename)) === declarationIdentity,
      );

    expect(initial.diagnostics).toStrictEqual([]);

    expect(dependency(initial)?.source).toBe(original);

    await writeFile(declaration, updated);

    const repeated = await checkProjectModules([entry], options);

    expect(repeated.diagnostics).toStrictEqual([]);

    expect(dependency(repeated)).toStrictEqual(dependency(initial));

    const refreshed = await checkProjectModules([entry], {
      ...options,
      resolution: new ModuleResolver(root, sources, "production", resolutionOverrides.browser),
    });

    expect(refreshed.diagnostics.some((item) => item.code === "TS2322")).toBe(true);

    expect(dependency(refreshed)?.source).toBe(updated);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("each checking project keeps the dependency bytes captured for its own revision", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-checking-revisions-"));
  const dependency = join(root, "dependency.d.ts");
  const entry = join(root, "entry.ts");
  const module = {
    filename: entry,
    source: 'import { value } from "./dependency.d.ts"; export const numeric: number = value;',
  };
  let original: Awaited<ReturnType<typeof openCheckingProject>> | undefined;
  let refreshed: Awaited<ReturnType<typeof openCheckingProject>> | undefined;

  try {
    await writeFile(dependency, "export declare const value: string;");

    original = await openCheckingProject([module], { root });
    const originalInput = original.result.checkingInputs.find(
      (input) =>
        input.filename.replaceAll("\\", "/").toLowerCase() ===
        dependency.replaceAll("\\", "/").toLowerCase(),
    );

    expect(originalInput?.source).toBe("export declare const value: string;");

    expect(original.result.diagnostics.some((item) => item.code === "TS2322")).toBe(true);

    await writeFile(dependency, "export declare const value: number;");

    expect(originalInput?.source).toBe("export declare const value: string;");

    refreshed = await openCheckingProject([module], { root });
    const refreshedInput = refreshed.result.checkingInputs.find(
      (input) =>
        input.filename.replaceAll("\\", "/").toLowerCase() ===
        dependency.replaceAll("\\", "/").toLowerCase(),
    );

    expect(refreshedInput?.source).toBe("export declare const value: number;");

    expect(refreshed.result.diagnostics.some((item) => item.code === "TS2322")).toBe(false);
  } finally {
    await Promise.all([original?.dispose(), refreshed?.dispose()]);

    await rm(root, { recursive: true, force: true });
  }
});

test("keeps toolchain bytes without publishing them as project dependencies", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-checking-inputs-"));
  const standard = join(root, "node_modules/typescript/lib/lib.dom.d.ts");
  const native = join(root, "node_modules/@typescript/typescript-linux-x64/lib/lib.es5.d.ts");
  const adapter = join(root, "node_modules/typescript-adapter/api.d.ts");
  const other = join(root, "node_modules/@typescript/helpers/api.d.ts");

  try {
    await mkdir(join(root, "node_modules/typescript/lib"), { recursive: true });

    await writeFile(standard, "");

    const snapshot = new CheckingInputSnapshot(new Map());

    expect(snapshot.fileExists(standard)).toBe(true);

    snapshot.capture(adapter, "export type A = 1;");
    snapshot.capture(native, "export type Internal = 2;");

    const first = snapshot.captured;

    await writeFile(standard, "export type Later = 3;");

    snapshot.capture(native, "replacement");
    snapshot.capture(other, "");
    snapshot.capture(adapter, "later");

    expect(snapshot.readFile(standard)).toBe("");
    expect(snapshot.readFile(native)).toBe("export type Internal = 2;");
    expect(snapshot.readFile(other)).toBe("");
    expect(first.map((item) => item.filename)).toStrictEqual([adapter]);
    expect(snapshot.captured.map((item) => [item.filename, item.source])).toStrictEqual([
      [adapter, "export type A = 1;"],
      [other, ""],
    ]);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first[0])).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
