import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { lstat, open, readFile, rename, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { generatePageDeclarations, PAGE_DECLARATION_MARKER } from "@hesperia/compiler/tooling";
import type { ProjectConfiguration } from "./configuration.ts";
import { projectPublicValues } from "./public-values.ts";
import { isMissingFile } from "./utils.ts";

function sameDeclarationFile(before: BigIntStats, current: BigIntStats): boolean {
  return (
    current.isFile() &&
    current.nlink === 1n &&
    before.dev === current.dev &&
    before.ino === current.ino &&
    before.size === current.size &&
    before.mtimeNs === current.mtimeNs &&
    before.ctimeNs === current.ctimeNs
  );
}

async function matchesPublishedDeclaration(filename: string, source: string): Promise<boolean> {
  const expected = Buffer.from(source, "utf8");

  try {
    const before = await lstat(filename, { bigint: true });

    if (
      !before.isFile() ||
      before.nlink !== 1n ||
      before.ino <= 0n ||
      before.size !== BigInt(expected.byteLength)
    )
      return false;

    const handle = await open(filename, "r");

    try {
      if (!sameDeclarationFile(before, await handle.stat({ bigint: true }))) return false;

      const current = await handle.readFile();

      return (
        current.equals(expected) &&
        sameDeclarationFile(before, await handle.stat({ bigint: true })) &&
        sameDeclarationFile(before, await lstat(filename, { bigint: true }))
      );
    } finally {
      await handle.close();
    }
  } catch {
    // A failed readback cannot establish that publication already succeeded.
    return false;
  }
}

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
  let renameFailed = false;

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
      renameFailed = true;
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

  if (failures.length === 1) {
    const [failure] = failures;

    // An equal publication can win the Windows rename while our staged file is closed.
    if (
      renameFailed &&
      process.platform === "win32" &&
      typeof failure === "object" &&
      failure !== null &&
      "code" in failure &&
      failure.code === "EPERM" &&
      (await matchesPublishedDeclaration(filename, source))
    )
      return filename;

    throw failure;
  }

  if (failures.length > 1)
    throw new AggregateError(failures, "Declaration write, close, or cleanup failed");

  return filename;
}
