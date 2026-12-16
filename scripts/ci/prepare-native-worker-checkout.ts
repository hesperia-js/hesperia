import { previewArchive, previewLocator, verifyPreviewInstall } from "./aeolia-preview.ts";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decodedMappings, TraceMap, type EncodedSourceMap } from "@jridgewell/trace-mapping";
import { discoverPackageBuildPlan, validatePackageBuildOutputs } from "../build-packages.ts";

const focusedPackages = new Set([
  "@hesperia/tooling",
  "@hesperia/compiler",
  "@hesperia/hosting",
  "hesperia",
]);

function inside(root: string, path: string): boolean {
  const key = relative(root, path);

  return key !== "" && key !== ".." && !key.startsWith(`..${sep}`) && !isAbsolute(key);
}

function required(name: string): string {
  const value = process.env[name];

  if (!value || /[\r\n]/u.test(value)) throw new Error(`Native worker checkout requires ${name}`);

  return value;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function readArchiveRoster(source: string, stage: string, revision: string) {
  const roster = execFileSync("git", ["-C", source, "ls-tree", "-r", "-z", revision]);
  const records = roster.toString("utf8").split("\0").filter(Boolean);
  const seen = new Set<string>();

  return records.map((record) => {
    const tab = record.indexOf("\t");
    const [mode, kind, id] = record.slice(0, tab).split(" ");
    const path = resolve(stage, record.slice(tab + 1));

    if (
      tab < 0 ||
      kind !== "blob" ||
      !id ||
      (mode !== "100644" && mode !== "100755") ||
      !inside(stage, path) ||
      seen.has(process.platform === "win32" ? path.toLowerCase() : path)
    ) {
      throw new Error(`Unapproved Git archive entry for the Native worker: ${record}`);
    }

    seen.add(process.platform === "win32" ? path.toLowerCase() : path);

    return { path, mode, id };
  });
}

function verifyArchivedSources(
  stage: string,
  revision: string,
  records: ReturnType<typeof readArchiveRoster>,
): number {
  const seen = new Set<string>();

  for (const { path, mode, id } of records) {
    const info = lstatSync(path);

    if (
      !info.isFile() ||
      realpathSync(path) !== path ||
      (process.platform !== "win32" && Boolean(info.mode & 0o111) !== (mode === "100755"))
    ) {
      throw new Error(`Native worker archive contains unexpected physical bytes or mode: ${path}`);
    }

    const bytes = readFileSync(path);
    const hash = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

    if (hash !== id) throw new Error(`Native worker archive differs from ${revision}: ${path}`);

    seen.add(path);
  }

  const directories = [stage];
  let files = 0;

  for (const directory of directories) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);

      if (entry.isDirectory()) {
        directories.push(path);
      } else {
        if (!entry.isFile() || !seen.has(path))
          throw new Error(`Unexpected Native worker archive path: ${path}`);

        files++;
      }
    }
  }

  if (files !== records.length || files === 0)
    throw new Error("Native worker archive is incomplete");

  return files;
}

function copyDependencyTrees(source: string, stage: string, roots: readonly string[]) {
  const links: { readonly path: string; readonly target: string }[] = [];
  let files = 0;

  const copy = (path: string) => {
    const destination = resolve(stage, relative(source, path));
    const entry = lstatSync(path);

    if (entry.isSymbolicLink()) {
      const target = realpathSync(path);

      if (!inside(source, target))
        throw new Error(`Installed dependency escapes the verified workspace: ${path}`);

      links.push({ path: destination, target: resolve(stage, relative(source, target)) });
    } else if (entry.isDirectory()) {
      mkdirSync(destination);

      for (const name of readdirSync(path).sort()) copy(join(path, name));
    } else if (entry.isFile()) {
      copyFileSync(path, destination);

      if (!readFileSync(destination).equals(readFileSync(path))) {
        throw new Error(`Installed dependency changed during staging: ${path}`);
      }

      files++;
    } else {
      throw new Error(`Unsupported installed dependency entry: ${path}`);
    }
  };

  for (const path of roots) copy(path);

  for (const { path, target } of links) {
    const directory = statSync(target).isDirectory();

    symlinkSync(
      target,
      path,
      directory ? (process.platform === "win32" ? "junction" : "dir") : "file",
    );

    if (realpathSync(path) !== target)
      throw new Error(`Installed dependency rebound incorrectly: ${path}`);
  }

  return { files, links: links.length };
}

function copyStockDist(source: string, stage: string, dist: string) {
  const files: Record<string, string> = Object.create(null);
  const relocatedMaps: Record<string, { stock: string; stage: string }> = Object.create(null);
  const directories = [dist];

  for (const directory of directories) {
    if (realpathSync(directory) !== directory)
      throw new Error(`Stock dist path is redirected: ${directory}`);

    mkdirSync(resolve(stage, relative(source, directory)));

    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);

      if (entry.isDirectory()) {
        directories.push(path);

        continue;
      }

      if (!entry.isFile() || realpathSync(path) !== path)
        throw new Error(`Invalid stock dist output: ${path}`);

      const name = relative(source, path).split(sep).join("/");
      const destination = resolve(stage, relative(source, path));
      const original = readFileSync(path);

      if (path.endsWith(".js.map")) {
        const map = JSON.parse(original.toString("utf8")) as EncodedSourceMap;
        const mapUrl = pathToFileURL(path).href;
        const scriptPath = path.slice(0, -".map".length);

        if (
          map.version !== 3 ||
          typeof map.file !== "string" ||
          new URL(map.file, mapUrl).href !== pathToFileURL(scriptPath).href ||
          !readFileSync(scriptPath, "utf8")
            .trimEnd()
            .endsWith(`\n//# sourceMappingURL=${basename(path)}`)
        ) {
          throw new Error(`Stock profile map does not name its adjacent JavaScript: ${path}`);
        }

        const trace = new TraceMap(map, mapUrl);

        decodedMappings(trace);

        if (
          trace.resolvedSources.length === 0 ||
          trace.sourcesContent?.length !== trace.resolvedSources.length
        ) {
          throw new Error(`Stock profile map has incomplete authored inputs: ${path}`);
        }

        const sources = trace.resolvedSources.map((url, index) => {
          const originalPath = fileURLToPath(url);
          const authored = trace.sourcesContent?.[index];

          if (
            !inside(source, originalPath) ||
            typeof authored !== "string" ||
            readFileSync(originalPath, "utf8") !== authored
          ) {
            throw new Error(`Stock profile map source drift: ${path} -> ${url}`);
          }

          const isolatedPath = resolve(stage, relative(source, originalPath));

          if (readFileSync(isolatedPath, "utf8") !== authored) {
            throw new Error(
              `Isolated checkout does not match stock profile source: ${isolatedPath}`,
            );
          }

          return pathToFileURL(isolatedPath).href;
        });

        const rebased = JSON.stringify({
          ...map,
          file: basename(scriptPath),
          sources,
          sourceRoot: undefined,
        });

        writeFileSync(destination, rebased, { flag: "wx" });
        relocatedMaps[name] = { stock: sha256(original), stage: sha256(readFileSync(destination)) };
      } else {
        if (path.endsWith(".js") && !lstatSync(`${path}.map`).isFile()) {
          throw new Error(`Stock JavaScript lacks an adjacent physical profile map: ${path}`);
        }

        writeFileSync(destination, original, { flag: "wx" });

        if (!readFileSync(destination).equals(original))
          throw new Error(`Stock dist changed in staging: ${path}`);

        files[name] = sha256(original);
      }
    }
  }

  return { files, relocatedMaps };
}

async function main(): Promise<void> {
  if (process.env.GITHUB_ACTIONS !== "true")
    throw new Error("Native worker checkout is hosted-only");

  const args = Bun.argv.slice(2);

  if (args.length > 1 || (args.length === 1 && args[0] !== "--elysia")) {
    throw new Error("Unsupported Native worker checkout selection");
  }

  const selection = args[0] === "--elysia" ? "elysia" : "project-worker";

  const ordinary = realpathSync(required("GITHUB_WORKSPACE"));
  const temp = realpathSync(required("RUNNER_TEMP"));
  const revision = required("HESPERIA_CI_COVERAGE_REVISION");

  if (
    !/^[0-9a-f]{40}$/u.test(revision) ||
    execFileSync("git", ["-C", ordinary, "rev-parse", "HEAD"], { encoding: "utf8" }).trim() !==
      revision ||
    realpathSync(resolve(import.meta.dir, "../..")) !== ordinary
  ) {
    throw new Error("Native worker checkout did not start from the verified workflow revision");
  }

  execFileSync("git", ["-C", ordinary, "diff", "--quiet", revision, "--"]);

  if (temp === ordinary || inside(ordinary, temp) || inside(temp, ordinary)) {
    throw new Error("Native worker checkout requires RUNNER_TEMP outside the ordinary workspace");
  }

  const container = mkdtempSync(join(temp, "hesperia-native-worker-"));
  const stage = join(container, "checkout");
  const archive = join(container, "source.tar");

  mkdirSync(stage);
  appendFileSync(required("GITHUB_OUTPUT"), `path=${stage}\n`);

  const roster = readArchiveRoster(ordinary, stage, revision);

  execFileSync("git", ["-C", ordinary, "archive", "--format=tar", `--output=${archive}`, revision]);

  if (process.platform === "win32") {
    const tar = resolve(required("SystemRoot"), "System32", "tar.exe");

    execFileSync(tar, ["--options", "tar:hdrcharset=UTF-8", "-xf", archive, "-C", stage]);
  } else {
    execFileSync("tar", ["-xf", archive, "-C", stage]);
  }

  const sourceFiles = verifyArchivedSources(stage, revision, roster);
  const receiptDirectory = join(stage, ".hesperia");

  mkdirSync(receiptDirectory);

  writeFileSync(
    join(receiptDirectory, "native-worker-preflight.json"),
    JSON.stringify({ revision, ordinary, stage, sourceFiles }),
    { flag: "wx" },
  );

  const plans = await discoverPackageBuildPlan(stage);
  const packageNames =
    selection === "elysia" ? new Set([...focusedPackages, "@hesperia/elysia"]) : focusedPackages;
  const selectedPackages = plans.filter(({ name }) => packageNames.has(name));

  if (selectedPackages.length !== packageNames.size) {
    throw new Error("Native worker package closure is incomplete");
  }

  const outputBindings: Record<string, ReturnType<typeof copyStockDist>> = {};
  const dependencyPaths = [resolve(ordinary, "node_modules")];

  for (const target of selectedPackages) {
    const packagePath = resolve(ordinary, target.directory);
    const manifest = readFileSync(join(packagePath, "package.json"));
    const modules = join(packagePath, "node_modules");

    if (!readFileSync(join(target.packageRoot, "package.json")).equals(manifest)) {
      throw new Error(`Stock manifest changed for ${target.name}`);
    }

    outputBindings[target.name] = copyStockDist(ordinary, stage, join(packagePath, "dist"));

    await validatePackageBuildOutputs(target);

    if (existsSync(modules)) dependencyPaths.push(modules);
  }

  const postcssPackage = join("packages", "postcss");

  // The Elysia owner runs analyze-project.test.ts against the workspace source.
  if (selection === "elysia") {
    dependencyPaths.push(join(ordinary, postcssPackage, "node_modules"));
  }

  const dependencies = copyDependencyTrees(ordinary, stage, dependencyPaths);

  if (selection === "elysia") {
    const stockImporter = join(ordinary, postcssPackage, "src");
    const stagedImporter = join(stage, postcssPackage, "src");

    for (const dependency of ["postcss", "@jridgewell/trace-mapping"]) {
      const stockEntry = realpathSync(Bun.resolveSync(dependency, stockImporter));
      const stagedEntry = realpathSync(Bun.resolveSync(dependency, stagedImporter));

      if (
        !inside(ordinary, stockEntry) ||
        stagedEntry !== resolve(stage, relative(ordinary, stockEntry)) ||
        !readFileSync(stagedEntry).equals(readFileSync(stockEntry))
      ) {
        throw new Error(`Isolated Native worker PostCSS dependency changed: ${dependency}`);
      }
    }
  }

  const input = await previewArchive(ordinary, "1.0.0-alpha.2");
  const staged = resolve(stage, previewLocator);

  mkdirSync(dirname(staged));
  copyFileSync(input, staged);
  await previewArchive(stage, "1.0.0-alpha.2");
  await verifyPreviewInstall(stage);

  const expectedService = join(stage, "packages/tooling/dist/project-service.js");

  if (
    realpathSync(Bun.resolveSync("@hesperia/tooling/project-service", stage)) !== expectedService
  ) {
    throw new Error("Native worker checkout did not select its own compiled Tooling service");
  }

  writeFileSync(
    join(receiptDirectory, "native-worker-checkout.json"),
    JSON.stringify({
      revision,
      ordinary,
      stage,
      selection,
      sourceFiles,
      dependencies,
      outputBindings,
    }),
    { flag: "wx" },
  );
  appendFileSync(required("GITHUB_ENV"), `HESPERIA_NATIVE_WORKER_COVERAGE_ROOT=${stage}\n`);

  console.log(`Prepared the isolated Native worker checkout for ${revision}: ${stage}`);
}

if (import.meta.main) await main();
