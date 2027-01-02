import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { types } from "node:util";
import * as activeHostingRuntime from "hesperia/runtime";
import type {
  DevelopmentSsrFrameworkSourceV1,
  DevelopmentSsrNamespaceReferenceV1,
} from "./development-ssr-capture.ts";

function executingRuntimeFilename(): string {
  const runtimeURL = new URL(import.meta.resolve("hesperia/runtime"));

  if (runtimeURL.protocol !== "file:" || runtimeURL.search || runtimeURL.hash)
    throw new TypeError("The executing Hosting Runtime route is not a plain file URL");

  return realpathSync(fileURLToPath(runtimeURL));
}

/** Check the live Runtime against the executing Hosting package route and the captured source row. */
export function assertDevelopmentRuntimeReference(
  reference: { readonly filename: string; readonly moduleURL: string; readonly namespace: unknown },
  source: DevelopmentSsrFrameworkSourceV1 | undefined,
): asserts reference is DevelopmentSsrNamespaceReferenceV1 {
  if (
    !source ||
    source.packageName !== "hesperia" ||
    source.filename !== reference.filename ||
    source.moduleURL !== reference.moduleURL ||
    !isAbsolute(reference.filename) ||
    pathToFileURL(reference.filename).href !== reference.moduleURL
  )
    throw new TypeError("Development SSR Runtime reference differs from its canonical source row");

  const runtimeFilename = executingRuntimeFilename();

  if (
    realpathSync(reference.filename) !== runtimeFilename ||
    createHash("sha256").update(readFileSync(runtimeFilename)).digest("hex") !== source.sha256
  )
    throw new TypeError(
      "Development SSR Runtime source is not the executing Hosting package entry",
    );

  if (reference.namespace !== activeHostingRuntime || Object.isExtensible(activeHostingRuntime))
    throw new TypeError(
      "Development SSR Runtime reference is not the exact live Hosting namespace",
    );
}

type DevelopmentRuntimeLeaf = "Owner" | "native-owner";

/** Check a selected Runtime leaf without treating an ordinary data object as a namespace. */
export function assertDevelopmentRuntimeLeafNamespace(
  value: unknown,
  role: DevelopmentRuntimeLeaf,
): asserts value is object {
  const tag = types.isModuleNamespaceObject?.(value)
    ? Object.getOwnPropertyDescriptor(value, Symbol.toStringTag)
    : undefined;

  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.isExtensible(value) ||
    tag?.value !== "Module" ||
    tag.writable !== false ||
    tag.enumerable !== false ||
    tag.configurable !== false
  )
    throw new TypeError(`Development SSR ${role} reference must retain a live module namespace`);
}

export function assertDevelopmentRuntimeLeafBindings(
  namespace: object,
  role: DevelopmentRuntimeLeaf,
): void {
  const names = role === "Owner" ? ["Owner", "RenderFault"] : ["createNativeModuleRuntime"];

  for (const name of names) {
    const descriptor = Object.getOwnPropertyDescriptor(namespace, name);
    const active = Object.getOwnPropertyDescriptor(activeHostingRuntime, name);

    if (typeof descriptor?.value !== "function" || descriptor.value !== active?.value)
      throw new TypeError(
        `Development SSR ${role} exports do not match the executing Hosting Runtime`,
      );
  }

  if (
    role === "native-owner" &&
    typeof Object.getOwnPropertyDescriptor(namespace, "createNativeModuleEntryBridge")?.value !==
      "function"
  )
    throw new TypeError("Development SSR native-owner reference omits its direct bridge factory");
}

/** Join a captured Runtime leaf reference to Hosting's own canonical package import. */
export async function assertDevelopmentRuntimeLeafReference(
  role: DevelopmentRuntimeLeaf,
  reference: DevelopmentSsrNamespaceReferenceV1,
  source: DevelopmentSsrFrameworkSourceV1 | undefined,
): Promise<void> {
  const runtimeURL = pathToFileURL(executingRuntimeFilename());
  const moduleURL = new URL(role === "Owner" ? "./owner.js" : "./native-owner.js", runtimeURL).href;
  const filename = fileURLToPath(moduleURL);

  if (
    !source ||
    source.packageName !== "hesperia" ||
    source.filename !== reference.filename ||
    source.moduleURL !== reference.moduleURL ||
    reference.filename !== filename ||
    reference.moduleURL !== moduleURL ||
    realpathSync(reference.filename) !== filename ||
    createHash("sha256").update(readFileSync(filename)).digest("hex") !== source.sha256
  )
    throw new TypeError(`Development SSR ${role} source is not the executing Hosting package leaf`);

  const namespace: unknown = await import(moduleURL);

  if (namespace !== reference.namespace)
    throw new TypeError(
      `Development SSR ${role} reference is not the exact live Hosting namespace`,
    );

  assertDevelopmentRuntimeLeafNamespace(reference.namespace, role);
  assertDevelopmentRuntimeLeafBindings(reference.namespace, role);
}
