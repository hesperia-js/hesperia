import { randomUUID } from "node:crypto";
import { open, readFile, rename, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { generatePageDeclarations, PAGE_DECLARATION_MARKER } from "@hesperia/compiler/tooling";
import type { ProjectConfiguration } from "./configuration.ts";
import { projectPublicValues } from "./public-values.ts";
import { isMissingFile } from "./utils.ts";

/**
 * Publish the root route declaration from the same source snapshot used for checking.
 *
 * Unchanged output is not rewritten. An existing authored file is never replaced;
 * only a declaration carrying the compiler's generated-file marker may be updated.
 * Generation and filesystem errors reject without publishing partial declarations.
 * @param root - Application project directory.
 * @param sources - Current authored source snapshot, including route file paths.
 * @param configuration - Validated public entries to add to the generated declaration.
 * @returns Absolute filename of the generated root declaration.
 */
export async function writeProjectTypes(
  root: string,
  sources: ReadonlyMap<string, string>,
  configuration?: ProjectConfiguration,
): Promise<string> {
  root = resolve(root);
  const { declaration, routeError } = generatePageDeclarations(
    [...sources].map(([filename, source]) => ({ filename, source })),
    { root },
  );

  if (routeError) throw routeError;

  const filename = declaration.filename;
  const source =
    declaration.source +
    (configuration?.public === undefined
      ? ""
      : projectPublicValues(configuration.public).declaration);
  let previous: string | undefined;

  try {
    previous = await readFile(filename, "utf8");
  } catch (error) {
    if (!isMissingFile(error)) throw error;
  }

  if (previous === source) return filename;

  if (previous !== undefined && !previous.startsWith(PAGE_DECLARATION_MARKER))
    throw new Error(`${filename} contains authored declarations; Hesperia will not overwrite it.`);

  const temporary = `${filename}.${randomUUID()}.tmp`;

  const handle = await open(temporary, "wx");
  const failures: unknown[] = [];
  let closed = false;
  let renamed = false;

  try {
    await handle.writeFile(source);
  } catch (error) {
    failures.push(error);
  }

  try {
    await handle.close();
    closed = true;
  } catch (error) {
    failures.push(error);
  }

  if (failures.length === 0) {
    try {
      await rename(temporary, filename);
      renamed = true;
    } catch (error) {
      failures.push(error);
    }
  }

  if (closed && !renamed) {
    try {
      await unlink(temporary);
    } catch (error) {
      if (!isMissingFile(error)) failures.push(error);
    }
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1)
    throw new AggregateError(failures, "Declaration write, close, or cleanup failed");

  return filename;
}
