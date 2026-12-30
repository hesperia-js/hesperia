import { realpathSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ModuleResolver } from "@hesperia/compiler/tooling";
import type { ProjectConfiguration } from "./configuration.ts";
import { sourceKey } from "./utils.ts";

const specifier = "@hesperia/graphql/browser-build";

export interface DependencyInput {
  readonly filename: string;
  readonly physicalFilename?: string;
  readonly original: string;
  readonly browser: string;
}

interface BrowserBuild {
  readonly name: typeof specifier;
  readonly prepareBrowserInputs: (application: string) => Promise<readonly DependencyInput[]>;
}

/** Verify the application URL still identifies the file selected before loading. */
async function checkAppEntry(
  url: string,
  entry: string,
  spelling: "alias" | "canonical",
  phase: "before" | "after",
): Promise<void> {
  const current = await realpath(fileURLToPath(url)).catch(() => undefined);

  if (current !== entry) {
    const coherence = current === undefined ? "unavailable" : "changed";

    throw new TypeError(
      `GraphQL browser adapter refused (spelling=${spelling} phase=${phase} coherence=${coherence})`,
    );
  }
}

// Mirror canonicalModuleFilename for existing Windows inputs only. Missing files must fail.
function resolverSpelling(absolute: string): string {
  if (/^[A-Za-z]:\\/u.test(absolute)) {
    try {
      if (realpathSync.native(absolute) === absolute) return absolute;
    } catch {
      // The resolver next checks the regular realpath.
    }
  }

  return realpathSync(absolute);
}

/** Match the resolver's issuer spelling only for a verified alias of a pinned input. */
export async function resolverInput(
  root: string,
  physicalRoot: string,
  file: DependencyInput,
  label = "GraphQL",
): Promise<DependencyInput> {
  const suffix = relative(physicalRoot, file.filename);

  if (!suffix.startsWith("node_modules" + sep)) return file;

  const absolute = resolve(root, suffix);
  const filename = resolverSpelling(absolute);

  if (filename === file.filename) return file;

  if (
    (await realpath(absolute)) !== file.filename ||
    resolverSpelling(filename) !== filename ||
    (await realpath(filename)) !== file.filename ||
    !(await readFile(filename)).equals(Buffer.from(file.original)) ||
    (await realpath(filename)) !== file.filename ||
    resolverSpelling(absolute) !== filename
  )
    throw new TypeError(label + " browser input alias changed (phase=align)");

  if (sourceKey(filename) === sourceKey(file.filename)) return Object.freeze({ ...file, filename });

  return Object.freeze({ ...file, filename, physicalFilename: file.filename });
}

/** Select the configured adapter from the application's own package graph. */
export async function selectGraphQLBrowserInputs(
  root: string,
  plugins: ProjectConfiguration["plugins"],
): Promise<ReadonlyMap<string, DependencyInput> | undefined> {
  const selections = plugins?.filter((plugin) => plugin.name === specifier);

  if (!selections?.length) return undefined;
  if (selections.length !== 1) throw new TypeError("Select the GraphQL browser build only once");

  const resolved = Bun.resolveSync(specifier, root);

  if (!isAbsolute(resolved)) throw new TypeError("Expected an absolute GraphQL adapter entry");

  const entry = await realpath(resolved);
  const windows = process.platform === "win32";
  const spelling = windows && resolved !== entry ? "alias" : "canonical";
  const applicationURL = pathToFileURL(spelling === "alias" ? resolved : entry).href;

  if (windows) await checkAppEntry(applicationURL, entry, spelling, "before");

  const adapter = (await import(applicationURL)) as {
    readonly graphqlBrowser: () => BrowserBuild;
  };

  if (windows) await checkAppEntry(applicationURL, entry, spelling, "after");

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
    const coherence = windows ? "stable" : "unchecked";

    throw new TypeError(
      "The GraphQL browser build must come from the application's adapter " +
        `(same=${same} frozen=${frozen} spelling=${spelling} coherence=${coherence})`,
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

  if (!windows) return inputs;

  const physicalRoot = await realpath(root);

  const aligned = new Map<string, DependencyInput>();

  for (const file of inputs.values()) {
    const selectedInput = await resolverInput(root, physicalRoot, file);
    const key = sourceKey(selectedInput.filename);

    if (aligned.has(key) || (inputs.has(key) && inputs.get(key) !== file))
      throw new TypeError("Duplicate GraphQL browser input alias (phase=align)");

    aligned.set(key, selectedInput);
  }

  if ((await realpath(root)) !== physicalRoot)
    throw new TypeError("GraphQL application root changed (phase=align)");

  return aligned;
}

/** Replace only the original package files pinned by the selected adapter. */
export function seedBrowserInputs(
  sources: Map<string, string>,
  inputs: ReadonlyMap<string, DependencyInput>,
  label = "GraphQL",
): void {
  const physical = new Set<string>();

  for (const file of inputs.values()) {
    if (file.physicalFilename) physical.add(sourceKey(file.physicalFilename));
  }

  for (const [filename, source] of sources) {
    if (physical.has(sourceKey(filename)))
      throw new TypeError(
        "A " + label + " dependency has conflicting project spellings (phase=seed)",
      );

    const selected = inputs.get(sourceKey(filename));

    if (selected && (selected.filename !== filename || selected.original !== source))
      throw new TypeError(
        "A " + label + " dependency conflicts with another project input: " + filename,
      );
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
    throw new TypeError("Browser dependency changed: " + input.filename);

  return file.original;
}

/** Rebuilt and forked resolvers must preserve the actual selected input for their own target. */
export function checkBrowserInputs(
  inputs: ReadonlyMap<string, DependencyInput>,
  resolution: ModuleResolver,
  role: "browser" | "original",
  label = "GraphQL",
): void {
  const selected = new Map(
    resolution.capturedSources.map((file) => [sourceKey(file.filename), file]),
  );

  for (const [key, input] of inputs) {
    if (input.physicalFilename && selected.has(sourceKey(input.physicalFilename)))
      throw new TypeError(
        "Duplicate " + label + " dependency spelling (phase=capture role=" + role + ")",
      );

    const file = selected.get(key);

    if (!file || file.filename !== input.filename || file.source !== input[role])
      throw new TypeError(
        label + " dependency changed in the " + role + " capture: " + input.filename,
      );
  }
}
