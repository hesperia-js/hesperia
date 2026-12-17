import type { CanonicalModule } from "./ir.ts";

/** @internal Resolved import bindings that name the public AsyncBoundary component. */
export interface AsyncBoundaryBindings {
  readonly named: ReadonlySet<string>;
  readonly namespaces: ReadonlySet<string>;
}

/** @internal Collect the root-package import identities that can name AsyncBoundary. */
export function collectAsyncBoundaryBindings(module: CanonicalModule): AsyncBoundaryBindings {
  const named = new Set<string>();
  const namespaces = new Set<string>();

  for (const statement of module.body) {
    if (statement.kind !== "import" || statement.source !== "hesperia") continue;

    for (const specifier of statement.specifiers) {
      if (!specifier.bindingId) continue;

      if (specifier.kind === "named" && specifier.imported === "AsyncBoundary")
        named.add(specifier.bindingId);
      else if (specifier.kind === "namespace") namespaces.add(specifier.bindingId);
    }
  }

  return { named, namespaces };
}

/** @internal Match a resolved JSX reference against the exact root-package import binding. */
export function isAsyncBoundaryReference(value: unknown, bindings: AsyncBoundaryBindings): boolean {
  if (typeof value !== "object" || value === null) return false;

  const reference = value as Record<string, unknown>;

  if (reference.kind === "identifier") {
    const referenceId = reference.referenceId;

    return typeof referenceId === "string" && bindings.named.has(referenceId);
  }

  const property = asRecord(reference.property);
  const object = asRecord(reference.object);
  const referenceId = object?.referenceId;

  return (
    reference.kind === "member" &&
    reference.computed === false &&
    reference.optional === false &&
    property?.kind === "identifier" &&
    property.name === "AsyncBoundary" &&
    object?.kind === "identifier" &&
    typeof referenceId === "string" &&
    bindings.namespaces.has(referenceId)
  );
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}
