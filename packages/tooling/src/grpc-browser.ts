import { readFileSync, realpathSync, statSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ModuleResolver } from "@hesperia/compiler/tooling";
import type { ProjectConfiguration } from "./configuration.ts";
import { checkBrowserInputs, type DependencyInput, resolverInput } from "./graphql-browser.ts";
import { isMissingFile, sourceKey } from "./utils.ts";

const specifier = "@hesperia/grpc/browser-build";
const grpc = "@hesperia/grpc";
const protobuf = "@bufbuild/protobuf";
const connect = "@connectrpc/connect";
const protobufInputs = ["registry.js", "from-binary.js", "proto-int64.js"] as const;

interface BrowserBuild {
  readonly name: typeof specifier;
  readonly prepareBrowserInputs: (application: string) => Promise<{
    readonly files: readonly DependencyInput[];
    readonly connectManifest: string;
    readonly protobufManifest: string;
  }>;
}

interface PackageOwner {
  readonly filename: string;
  readonly source: string;
}

export interface GrpcBrowserInputs {
  readonly files: ReadonlyMap<string, DependencyInput>;
  readonly manifests: ReadonlyMap<string, PackageOwner>;
}

// Resolve the package owner independently of a particular ESM or CommonJS entry.
async function packageManifest(
  entry: string,
  name: string,
  version: string,
): Promise<PackageOwner> {
  let directory = dirname(await realpath(entry));

  for (;;) {
    const filename = resolve(directory, "package.json");
    const source = await readFile(filename, "utf8").catch((error: unknown) => {
      if (!isMissingFile(error)) throw error;

      return undefined;
    });

    if (source !== undefined) {
      const manifest = JSON.parse(source) as { readonly name?: string; readonly version?: string };

      if (manifest.name !== undefined) {
        if (
          manifest.name !== name ||
          manifest.version !== version ||
          (await realpath(filename)) !== filename
        )
          throw new TypeError("Unexpected gRPC browser package owner: " + name);

        return Object.freeze({ filename, source });
      }
    }

    const parent = dirname(directory);

    if (parent === directory) throw new TypeError("Missing gRPC browser package owner: " + name);

    directory = parent;
  }
}

/** Select the application's own opt-in adapter and the package owners used by its browser graph. */
export async function selectGrpcBrowserInputs(
  root: string,
  plugins: ProjectConfiguration["plugins"],
): Promise<GrpcBrowserInputs | undefined> {
  const selections = plugins?.filter((plugin) => plugin.name === specifier);

  if (!selections?.length) return undefined;
  if (selections.length !== 1) throw new TypeError("Select the gRPC browser build only once");

  const resolved = Bun.resolveSync(specifier, root);

  if (!isAbsolute(resolved)) throw new TypeError("Expected an absolute gRPC adapter entry");

  const entry = await realpath(resolved);
  const windows = process.platform === "win32";
  const applicationURL = pathToFileURL(windows ? resolved : entry).href;
  const checkEntry = async () => {
    if ((await realpath(fileURLToPath(applicationURL))) !== entry)
      throw new TypeError("The gRPC browser adapter entry changed");
  };

  await checkEntry();

  const adapter = (await import(applicationURL)) as { readonly grpcBrowser: () => BrowserBuild };

  await checkEntry();

  const selected = adapter.grpcBrowser();

  if (selected !== selections[0] || !Object.isFrozen(selected))
    throw new TypeError("The gRPC browser build must come from the application's adapter");

  const physicalRoot = await realpath(root);
  const prepared = await selected.prepareBrowserInputs(resolve(root, "hesperia.config.ts"));

  await checkEntry();

  const adapterManifest = await packageManifest(entry, grpc, "1.0.0-alpha.3");
  const connectManifest = await packageManifest(prepared.connectManifest, connect, "2.2.0");
  const protobufManifest = await packageManifest(prepared.protobufManifest, protobuf, "2.16.0");

  if (
    !Object.isFrozen(prepared) ||
    !Object.isFrozen(prepared.files) ||
    prepared.connectManifest !== connectManifest.filename ||
    prepared.protobufManifest !== protobufManifest.filename
  )
    throw new TypeError("Changed gRPC browser package identity");

  const files = new Map<string, DependencyInput>();
  const names = new Set<string>(protobufInputs);

  for (const file of prepared.files) {
    if (
      !isAbsolute(file.filename) ||
      !Object.isFrozen(file) ||
      typeof file.original !== "string" ||
      typeof file.browser !== "string" ||
      file.original === file.browser ||
      !names.delete(basename(file.filename)) ||
      sourceKey(await realpath(resolve(dirname(file.filename), "../../package.json"))) !==
        sourceKey(protobufManifest.filename)
    )
      throw new TypeError("Invalid gRPC browser dependency");

    const aligned = windows ? await resolverInput(root, physicalRoot, file, "gRPC") : file;
    const key = sourceKey(aligned.filename);

    if (files.has(key)) throw new TypeError("Duplicate gRPC browser input");

    files.set(key, aligned);
  }

  if (names.size || (await realpath(root)) !== physicalRoot)
    throw new TypeError("Incomplete or changed gRPC browser inputs");

  return Object.freeze({
    files,
    manifests: new Map<string, PackageOwner>([
      [grpc, adapterManifest],
      [connect, connectManifest],
      [protobuf, protobufManifest],
    ]),
  });
}

function physicalDirectoryRelation(expected: string, captured: string): string {
  const expectedDirectory = dirname(expected);
  const capturedDirectory = dirname(captured);

  try {
    const left = statSync(expectedDirectory, { bigint: true });
    const right = statSync(capturedDirectory, { bigint: true });

    if (!left.isDirectory() || !right.isDirectory()) return "unavailable";

    if (left.dev !== 0n && right.dev !== 0n && left.ino !== 0n && right.ino !== 0n)
      return left.dev === right.dev && left.ino === right.ino ? "same" : "distinct";

    if (realpathSync.native(expectedDirectory) === realpathSync.native(capturedDirectory))
      return "same";
  } catch {
    return "unavailable";
  }

  return "unavailable";
}

function packagePathKey(filename: string): string {
  return process.platform === "win32"
    ? resolve(filename).replaceAll("\\", "/")
    : sourceKey(filename);
}

function sameWindowsPackageManifest(expected: string, captured: string): boolean {
  if (process.platform !== "win32" || physicalDirectoryRelation(expected, captured) !== "same")
    return false;

  try {
    const manifest = realpathSync.native(expected);

    return (
      manifest === realpathSync.native(captured) &&
      dirname(manifest) === realpathSync.native(dirname(expected))
    );
  } catch {
    return false;
  }
}

/** Reuse the selected input only for a verified Windows relative request inside its package. */
export function selectGrpcBrowserRelativeAlias(
  inputs: GrpcBrowserInputs,
  from: string,
  specifier: string,
  candidate: string,
): DependencyInput | undefined {
  if (
    process.platform !== "win32" ||
    !specifier.startsWith(".") ||
    candidate !== resolve(dirname(from), specifier)
  )
    return undefined;

  const name = basename(candidate);

  if (!protobufInputs.some((input) => input === name)) return undefined;

  const input = [...inputs.files.values()].find((file) => basename(file.filename) === name);

  if (!input || sourceKey(candidate) === sourceKey(input.filename)) return undefined;

  const owner = inputs.manifests.get(protobuf);

  if (!owner) return undefined;

  const selected = input.physicalFilename ?? input.filename;
  let physical: string;

  try {
    physical = realpathSync.native(selected);
  } catch {
    throw new TypeError("The gRPC browser relative alias lost its pinned original");
  }

  try {
    if (realpathSync.native(candidate) !== physical) return undefined;
  } catch {
    return undefined;
  }

  const root = resolve(dirname(candidate), "../..");
  const manifest = resolve(root, "package.json");
  const issuer = relative(root, from).replaceAll("\\", "/");
  const request = relative(dirname(from), candidate).replaceAll("\\", "/");
  const expectedRequest = request.startsWith("../") ? request : "./" + request;
  let sameIssuer = false;
  let sameOriginal = false;

  try {
    const physicalRoot = dirname(realpathSync.native(owner.filename));

    sameIssuer =
      candidate === resolve(root, "dist/esm", name) &&
      physical === resolve(physicalRoot, "dist/esm", name) &&
      issuer.startsWith("dist/esm/") &&
      issuer.endsWith(".js") &&
      specifier === expectedRequest &&
      sameWindowsPackageManifest(owner.filename, manifest) &&
      realpathSync.native(from) === resolve(physicalRoot, issuer) &&
      readFileSync(manifest, "utf8") === owner.source;

    sameOriginal =
      sameIssuer &&
      statSync(physical).isFile() &&
      readFileSync(candidate).equals(Buffer.from(input.original)) &&
      realpathSync.native(candidate) === physical &&
      realpathSync.native(selected) === physical;
  } catch {
    // An unavailable identity or capture cannot authorize the alias.
  }

  if (!sameIssuer) throw new TypeError("The gRPC browser relative alias changed issuer or package");

  if (!sameOriginal)
    throw new TypeError("The gRPC browser relative alias changed its pinned original");

  return input;
}

/** Install the selected adapter's alias proof on its browser resolver before any requests. */
export function bindGrpcBrowserRelativeAliases(
  inputs: GrpcBrowserInputs,
  resolution: ModuleResolver,
): void {
  if (process.platform !== "win32") return;

  resolution.pinBrowserRelativeSources((from, specifier, candidate) => {
    const input = selectGrpcBrowserRelativeAlias(inputs, from, specifier, candidate);

    return input && { filename: input.filename, source: input.browser };
  });
}

function packageIssuer(filename: string): string {
  const from = sourceKey(filename);
  const marker = "/node_modules/";
  const boundary = from.lastIndexOf(marker);

  if (boundary === -1) return "non-package";

  const packagePath = from.slice(boundary + marker.length);
  const owner = [grpc, connect, protobuf].find((name) => packagePath.startsWith(name + "/"));

  return owner ?? "other-package";
}

function targetRelation(expected: string, captured: string): string {
  try {
    const expectedPath = realpathSync.native(expected);
    const capturedPath = realpathSync.native(captured);
    const left = statSync(expectedPath, { bigint: true });
    const right = statSync(capturedPath, { bigint: true });

    if (!left.isFile() || !right.isFile()) return "unavailable";
    if (expectedPath === capturedPath) return "same-path";

    if (left.dev === 0n || right.dev === 0n || left.ino === 0n || right.ino === 0n)
      return "distinct-path";

    return left.dev === right.dev && left.ino === right.ino ? "same-file" : "distinct-file";
  } catch {
    return "unavailable";
  }
}

function duplicateOwnerDiagnostic(
  name: string,
  expected: string,
  manifest: string,
  resolution: ModuleResolver,
): string {
  const directory = physicalDirectoryRelation(expected, manifest);
  const filename = packagePathKey(manifest);
  const edge = resolution.capturedEdges.find(
    (edge) =>
      edge.outcome === "resolved" &&
      edge.provenance.packageManifest !== undefined &&
      packagePathKey(edge.provenance.packageManifest) === filename,
  );

  if (!edge) return `directory=${directory} issuer=unobserved request=unobserved`;

  const issuer = packageIssuer(edge.from);
  let request = "other";

  if (edge.specifier === name) request = "root";
  else if (edge.specifier === protobuf + "/codegenv2") request = "codegenv2";
  else if (edge.specifier === protobuf + "/wkt") request = "wkt";
  else if (edge.specifier.startsWith(name + "/")) request = "other-subpath";
  else if (edge.specifier.startsWith(".")) request = "relative";

  return `directory=${directory} issuer=${issuer} request=${request}`;
}

/** Verify the captured bytes and actual package decisions, including issuer-relative requests. */
export function checkGrpcBrowserInputs(
  inputs: GrpcBrowserInputs,
  resolution: ModuleResolver,
): void {
  checkBrowserInputs(inputs.files, resolution, "browser", "gRPC");

  const owners = new Map(
    [...inputs.manifests].map(([name, selected]) => {
      const directories = new Set([packagePathKey(dirname(selected.filename))]);

      return [name, { selected, manifests: new Set<string>(), directories }] as const;
    }),
  );

  for (const manifest of resolution.capturedManifests) {
    const filename = packagePathKey(manifest.filename);

    for (const [name, { selected: owner, manifests, directories }] of owners) {
      if (filename !== packagePathKey(owner.filename)) {
        if (manifest.packageName !== name) continue;

        if (!sameWindowsPackageManifest(owner.filename, manifest.filename))
          throw new TypeError(
            "Duplicate gRPC browser package owner: " +
              name +
              " [" +
              duplicateOwnerDiagnostic(name, owner.filename, manifest.filename, resolution) +
              "]",
          );
      }

      if (manifest.packageName !== name || manifest.source !== owner.source)
        throw new TypeError("Changed gRPC browser package manifest: " + name);

      manifests.add(filename);
      directories.add(packagePathKey(dirname(manifest.filename)));
    }
  }

  const withinOwner = (directories: ReadonlySet<string>, filename: string) => {
    for (const directory of directories) {
      if (filename.startsWith(directory + "/")) return true;

      if (
        process.platform === "win32" &&
        filename.toLowerCase().startsWith(directory.toLowerCase() + "/")
      ) {
        try {
          const physical = packagePathKey(realpathSync.native(filename));
          const root = packagePathKey(realpathSync.native(directory));

          if (physical.startsWith(root + "/")) return true;
        } catch {
          // A case-folded string match alone does not establish containment.
        }
      }
    }

    return false;
  };
  const aliasedPins = new Map<string, DependencyInput>();
  const protobufOwner = owners.get(protobuf);

  if (protobufOwner && protobufOwner.directories.size > 1) {
    const physicalRoot = packagePathKey(
      dirname(realpathSync.native(protobufOwner.selected.filename)),
    );

    for (const input of inputs.files.values()) {
      const physical = packagePathKey(
        realpathSync.native(input.physicalFilename ?? input.filename),
      );

      if (!physical.startsWith(physicalRoot + "/"))
        throw new TypeError("Invalid gRPC browser dependency");

      const suffix = physical.slice(physicalRoot.length + 1);

      for (const directory of protobufOwner.directories)
        aliasedPins.set(sourceKey(resolve(directory, suffix)), input);
    }
  }

  const packages = [...owners.keys()];

  for (const edge of resolution.capturedEdges) {
    const requested = packages.find(
      (name) => edge.specifier === name || edge.specifier.startsWith(name + "/"),
    );

    if (
      requested &&
      (edge.outcome !== "resolved" ||
        edge.provenance.packageName !== requested ||
        edge.provenance.packageSubpath !== "." + edge.specifier.slice(requested.length))
    )
      throw new TypeError("The gRPC browser package request changed owner: " + requested);

    if (edge.outcome !== "resolved") continue;

    const owner = edge.provenance.packageName;
    const captured = owner && owners.get(owner);
    const ownerPath = packagePathKey(edge.resolvedFilename);
    const filename = sourceKey(edge.resolvedFilename);

    if (
      captured &&
      (!edge.provenance.packageManifest ||
        !captured.manifests.has(packagePathKey(edge.provenance.packageManifest)) ||
        !withinOwner(captured.directories, ownerPath))
    )
      throw new TypeError("The gRPC browser dependency selected another package: " + owner);

    for (const [name, { directories }] of owners) {
      if (filename.includes("/node_modules/" + name + "/") && !withinOwner(directories, ownerPath))
        throw new TypeError("The gRPC browser graph contains another package copy: " + name);
    }

    if (edge.specifier.startsWith(".")) {
      const requestedPath = resolve(dirname(edge.from), edge.specifier);
      const requestedFile = sourceKey(requestedPath);
      const selected = inputs.files.get(requestedFile);
      const resolvedName = basename(edge.resolvedFilename);
      const resolvedPin =
        process.platform === "win32" && protobufInputs.some((input) => input === resolvedName)
          ? inputs.files.get(filename)
          : undefined;
      const pinned = selected ?? aliasedPins.get(requestedFile) ?? resolvedPin;

      if (
        pinned &&
        (filename !== sourceKey(pinned.filename) ||
          (!selected &&
            resolvedPin === pinned &&
            selectGrpcBrowserRelativeAlias(inputs, edge.from, edge.specifier, requestedPath) !==
              pinned))
      ) {
        const input = protobufInputs.find((name) => name === basename(pinned.filename)) ?? "other";
        const expected = pinned.physicalFilename ?? pinned.filename;
        const actual = resolution.capturedSources.find(
          (file) => file.filename === edge.resolvedFilename && file.digest === edge.resolvedDigest,
        );
        let capture = "unobserved";

        if (actual) {
          if (actual.source === pinned.browser) capture = "browser";
          else if (actual.source === pinned.original) capture = "original";
          else capture = "other";
        }

        const issuer = packageIssuer(edge.from);
        const lookup = selected ? "selected" : "owner-alias";
        const request = targetRelation(expected, requestedPath);
        const target = targetRelation(expected, edge.resolvedFilename);
        const route = edge.conditionPath[0];
        const resolutionKind = route === "override" || route === "bun-require" ? route : "relative";

        throw new TypeError(
          "The gRPC browser dependency request changed target " +
            `[input=${input} issuer=${issuer} lookup=${lookup} request=${request} ` +
            `target=${target} capture=${capture} resolution=${resolutionKind}]`,
        );
      }
    }
  }
}
