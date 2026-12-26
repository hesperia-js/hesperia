import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join } from "node:path";

type BrowserDependencyRole =
  | "apollo-global"
  | "apollo-writer"
  | "graphql-diagnostics"
  | "apollo-client";

const browserDependencyInputs = {
  "apollo-global": {
    package: "@apollo/client",
    version: "4.3.5",
    path: "utilities/internal/globals/global.js",
    sha256: "4ecbd20a164dfb3678c14cf7a8eb8458e5b2805038f1a3ab762a9c566e705003",
  },
  "apollo-writer": {
    package: "@apollo/client",
    version: "4.3.5",
    path: "cache/inmemory/writeToStore.js",
    sha256: "79faa2a57917eb22cd70d764805f94c2b8be8fa7c64b943c3c8df12bd194d634",
  },
  "graphql-diagnostics": {
    package: "graphql",
    version: "17.0.2",
    path: "diagnostics.mjs",
    sha256: "785834564162047f0c63f49ee1d507af03ccad7d66628336fabb4850ab65a5c5",
  },
  "apollo-client": {
    package: "@apollo/client",
    version: "4.3.5",
    path: "core/ApolloClient.js",
    sha256: "13f97b58cca45957cab0c190be512a498efe7857b5878333d20fbbc95d2e19d5",
  },
} as const satisfies Record<
  BrowserDependencyRole,
  { package: string; version: string; path: string; sha256: string }
>;

function replaceOnce(source: string, before: string, after: string): string {
  const start = source.indexOf(before);

  if (start < 0 || source.indexOf(before, start + before.length) !== -1)
    throw new Error("Browser dependency transform did not match exactly once");

  return source.slice(0, start) + after + source.slice(start + before.length);
}

function replaceSection(
  source: string,
  startMarker: string,
  endMarker: string,
  replacement: string,
): string {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);

  if (start < 0 || end < 0 || source.indexOf(startMarker, start + startMarker.length) !== -1)
    throw new Error("Browser dependency section did not match exactly once");

  return source.slice(0, start) + replacement + source.slice(end);
}

/** Transform only a previously authenticated, version-pinned browser dependency. */
function transformBrowserDependency(role: BrowserDependencyRole, input: Uint8Array): Uint8Array {
  const expected = browserDependencyInputs[role]?.sha256;
  const digest = createHash("sha256").update(input).digest("hex");

  if (expected === undefined || digest !== expected)
    throw new Error(`Unrecognized browser dependency source: ${role}`);

  const source = new TextDecoder("utf-8", { fatal: true }).decode(input);
  let output: string;

  switch (role) {
    case "apollo-writer":
      output = replaceOnce(
        source,
        "writeToStore(store, { query, result, dataId, variables, overwrite, extensions, [handleIncrementalSymbol]: incrementalInfo, }) {",
        "writeToStore(store, inputOptions) {\n        let { query, result, dataId, variables, overwrite, extensions, [handleIncrementalSymbol]: incrementalInfo, } = inputOptions;",
      );
      break;
    case "apollo-global":
      output = replaceSection(
        source,
        "export default",
        "//# sourceMappingURL=",
        "export default maybe(() => globalThis) || maybe(() => window) || maybe(() => self);\n",
      );
      break;
    case "graphql-diagnostics":
      output = replaceSection(
        source,
        "function resolveDiagnosticsChannel()",
        "export const parseChannel",
        "const dc = undefined;\n",
      );
      break;
    case "apollo-client":
      output = replaceSection(
        source,
        "    connectToDevTools() {",
        "    /**\n     * The `DocumentTransform` used to modify",
        '    connectToDevTools() {\n        throw new Error("Apollo DevTools are unavailable in this browser build");\n    }\n',
      );
      break;
  }

  return new TextEncoder().encode(output);
}

async function dependencyRoots(
  entry: string,
): Promise<Record<"@apollo/client" | "graphql", string>> {
  const resolve = createRequire(entry).resolve;
  const apollo = await realpath(resolve("@apollo/client/package.json"));
  const directory = dirname(await realpath(resolve("graphql")));

  // GraphQL's development entry sits one level below its owning manifest.
  const graphql =
    basename(directory) === "__dev__" &&
    !lstatSync(join(directory, "package.json"), { throwIfNoEntry: false })
      ? dirname(directory)
      : directory;

  return { "@apollo/client": dirname(apollo), graphql };
}

/** One dependency source selected for GraphQL browser compilation. */
export interface GraphQLBrowserDependencyInput {
  /** The original, canonical dependency filename. */
  readonly filename: string;
  /** The exact original dependency source. */
  readonly original: string;
  /** The source selected for browser checking and emission. */
  readonly browser: string;
}

/** The first-party GraphQL browser build selection. */
export interface GraphQLBrowserBuild {
  /** The identity used by Hesperia to recognize this selection. */
  readonly name: "@hesperia/graphql/browser-build";
  /** Prepare the pinned dependency sources from the application configuration. */
  readonly prepareBrowserInputs: (
    application: string,
  ) => Promise<readonly GraphQLBrowserDependencyInput[]>;
}

async function prepareBrowserInputs(
  application: string,
): Promise<readonly GraphQLBrowserDependencyInput[]> {
  if (!isAbsolute(application) || basename(application) !== "hesperia.config.ts")
    throw new TypeError("GraphQL browser preparation requires an absolute hesperia.config.ts path");

  const anchor = await realpath(application);

  if (!(await stat(anchor)).isFile())
    throw new TypeError("GraphQL browser preparation requires an authored configuration file");

  const adapter = await realpath(createRequire(anchor).resolve("@hesperia/graphql/client"));
  const appRoots = await dependencyRoots(anchor);
  const adapterRoots = await dependencyRoots(adapter);
  const apolloRoots = await dependencyRoots(join(appRoots["@apollo/client"], "core", "index.js"));
  const seen = new Set<string>();
  const inputs: {
    readonly filename: string;
    readonly original: string;
    readonly browser: string;
  }[] = [];
  const roles = Object.keys(browserDependencyInputs) as BrowserDependencyRole[];

  for (const role of roles) {
    const spec = browserDependencyInputs[role];
    const root = appRoots[spec.package];

    if (adapterRoots[spec.package] !== root || apolloRoots[spec.package] !== root)
      throw new Error(`The app and adapter must share one ${spec.package} installation`);

    const manifest = join(root, "package.json");

    if ((await realpath(manifest)) !== manifest)
      throw new Error(`Unexpected browser dependency manifest: ${manifest}`);

    const pkg = JSON.parse(await readFile(manifest, "utf8")) as {
      name?: unknown;
      version?: unknown;
    } | null;

    if (
      pkg === null ||
      typeof pkg !== "object" ||
      pkg.name !== spec.package ||
      pkg.version !== spec.version
    )
      throw new Error(`Unsupported browser dependency ${spec.package}@${String(pkg?.version)}`);

    const filename = join(root, spec.path);

    if ((await realpath(filename)) !== filename || seen.has(filename))
      throw new Error(`Unexpected browser dependency path: ${filename}`);

    seen.add(filename);

    const bytes = await readFile(filename);
    const original = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const transformed = transformBrowserDependency(role, bytes);
    const browser = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
      .decode(transformed)
      .replace(/^\/\/# sourceMappingURL=.*$/gm, "");

    inputs.push(Object.freeze({ filename, original, browser }));
  }

  return Object.freeze(inputs);
}

const browserBuild: GraphQLBrowserBuild = Object.freeze({
  name: "@hesperia/graphql/browser-build",
  prepareBrowserInputs,
});

/**
 * Select the first-party GraphQL browser build for a Hesperia project.
 * @returns The shared GraphQL browser build selection.
 */
export function graphqlBrowser(): GraphQLBrowserBuild {
  return browserBuild;
}
