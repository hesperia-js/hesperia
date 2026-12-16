import { realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ModuleResolver } from "@hesperia/compiler/tooling";
import type { ProjectConfiguration } from "./configuration.ts";
import { sourceKey } from "./utils.ts";

const specifier = "@hesperia/graphql/browser-build";

interface DependencyInput {
  readonly filename: string;
  readonly original: string;
  readonly browser: string;
}

interface BrowserBuild {
  readonly name: typeof specifier;
  readonly prepareBrowserInputs: (application: string) => Promise<readonly DependencyInput[]>;
}

/** Compare resolution only after refusal. Never load another module or disclose its location. */
async function selectionEvidence(root: string, entry: string): Promise<string> {
  const installed = resolve(root, "node_modules/@hesperia/graphql/dist");
  const canonical = async (filename: string): Promise<string | undefined> => {
    try {
      return sourceKey(await realpath(filename));
    } catch {
      return undefined;
    }
  };
  const standard = await canonical(resolve(installed, "browser-build.js"));
  const development = await canonical(resolve(installed, "development/browser-build.js"));
  const selected = sourceKey(entry);
  const profile = (key: string): string =>
    key === standard ? "default" : key === development ? "development" : "other";
  const probe = async (config: boolean): Promise<string> => {
    try {
      const anchor = pathToFileURL(resolve(root, "hesperia.config.ts")).href;
      const url = config ? import.meta.resolve(specifier, anchor) : import.meta.resolve(specifier);
      const key = await canonical(fileURLToPath(url));

      if (!key) return "unavailable";
      if (key !== selected) return "different-" + profile(key);
      return url === pathToFileURL(entry).href ? "same-url" : "same-file";
    } catch {
      return "unavailable";
    }
  };

  // The runtime may ignore the parent URL. This probe cannot identify the loaded module.
  const configProbe = await probe(true);

  return `selected=${profile(selected)} configProbe=${configProbe} worker=${await probe(false)}`;
}

/** Use the config's bare request only when it identifies the application's exact file. */
async function matchesAppEntry(entry: string, applicationURL: string): Promise<boolean> {
  try {
    const workerURL = import.meta.resolve(specifier);

    if (workerURL !== applicationURL) return false;

    return (await realpath(fileURLToPath(workerURL))) === entry;
  } catch {
    return false;
  }
}

/** Select the configured adapter from the application's own package graph. */
export async function selectGraphQLBrowserInputs(
  root: string,
  plugins: ProjectConfiguration["plugins"],
): Promise<ReadonlyMap<string, DependencyInput> | undefined> {
  const selections = plugins?.filter((plugin) => plugin.name === specifier);

  if (!selections?.length) return undefined;
  if (selections.length !== 1) throw new TypeError("Select the GraphQL browser build only once");

  const entry = await realpath(Bun.resolveSync(specifier, root));
  const applicationURL = pathToFileURL(entry).href;
  const bare = process.platform === "win32" && (await matchesAppEntry(entry, applicationURL));
  const adapter = (
    bare ? await import("@hesperia/graphql/browser-build") : await import(applicationURL)
  ) as {
    readonly graphqlBrowser: () => BrowserBuild;
  };
  const selected = adapter.graphqlBrowser();

  const same = selected === selections[0];
  let frozen: boolean | "skipped" | "unavailable" = "skipped";

  if (same) {
    try {
      frozen = Object.isFrozen(selected);
    } catch {
      frozen = "unavailable";
    }
  }

  if (!same || frozen !== true) {
    const request = bare ? "bare" : "application-url";
    const evidence = await selectionEvidence(root, entry).catch(() => "resolution=unavailable");

    throw new TypeError(
      "The GraphQL browser build must come from the application's adapter " +
        `(same=${same} frozen=${frozen} request=${request} ${evidence})`,
    );
  }

  const files = await selected.prepareBrowserInputs(resolve(root, "hesperia.config.ts"));
  const inputs = new Map<string, DependencyInput>();

  for (const file of files) {
    const key = sourceKey(file.filename);

    if (
      !isAbsolute(file.filename) ||
      !Object.isFrozen(file) ||
      typeof file.original !== "string" ||
      typeof file.browser !== "string" ||
      file.browser === file.original ||
      inputs.has(key)
    )
      throw new TypeError("Invalid GraphQL browser dependency: " + file.filename);

    inputs.set(key, file);
  }

  if (inputs.size !== 4) throw new TypeError("Incomplete GraphQL browser dependency selection");

  return inputs;
}

/** Replace only the original package files pinned by the selected adapter. */
export function seedGraphQLBrowserInputs(
  sources: Map<string, string>,
  inputs: ReadonlyMap<string, DependencyInput>,
): void {
  for (const [filename, source] of sources) {
    const selected = inputs.get(sourceKey(filename));

    if (selected && (selected.filename !== filename || selected.original !== source))
      throw new TypeError("A GraphQL dependency conflicts with another project input: " + filename);
  }

  for (const file of inputs.values()) sources.set(file.filename, file.browser);
}

/** Keep the original bytes when a native resolver inherits a browser snapshot. */
export function nativeDependencySource(
  input: { readonly filename: string; readonly source: string },
  inputs: ReadonlyMap<string, DependencyInput> | undefined,
): string {
  const file = inputs?.get(sourceKey(input.filename));

  if (!file) return input.source;

  if (file.filename !== input.filename || file.browser !== input.source)
    throw new TypeError("GraphQL browser dependency changed: " + input.filename);

  return file.original;
}

/** Rebuilt and forked resolvers must preserve the actual selected input for their own target. */
export function checkGraphQLBrowserInputs(
  inputs: ReadonlyMap<string, DependencyInput>,
  resolution: ModuleResolver,
  role: "browser" | "original",
): void {
  const selected = new Map(
    resolution.capturedSources.map((file) => [sourceKey(file.filename), file]),
  );

  for (const [key, input] of inputs) {
    const file = selected.get(key);

    if (!file || file.filename !== input.filename || file.source !== input[role])
      throw new TypeError(
        "GraphQL dependency changed in the " + role + " capture: " + input.filename,
      );
  }
}
