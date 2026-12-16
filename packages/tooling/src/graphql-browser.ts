import { realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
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

/** Select the configured adapter from the application's own package graph. */
export async function selectGraphQLBrowserInputs(
  root: string,
  plugins: ProjectConfiguration["plugins"],
): Promise<ReadonlyMap<string, DependencyInput> | undefined> {
  const selections = plugins?.filter((plugin) => plugin.name === specifier);

  if (!selections?.length) return undefined;
  if (selections.length !== 1) throw new TypeError("Select the GraphQL browser build only once");

  const entry = await realpath(Bun.resolveSync(specifier, root));
  const adapter = (await import(pathToFileURL(entry).href)) as {
    readonly graphqlBrowser: () => BrowserBuild;
  };
  const selected = adapter.graphqlBrowser();

  if (selected !== selections[0] || !Object.isFrozen(selected))
    throw new TypeError("The GraphQL browser build must come from the application's adapter");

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
