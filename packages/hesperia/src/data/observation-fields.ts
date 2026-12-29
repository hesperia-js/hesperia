const omittedField = Symbol("omitted Watch field");

// Only split own data records. Arrays are compared as complete values and
// exotic objects stay opaque. Inspecting a cache result must not run getters.
function observedFields(value: unknown): Record<string, PropertyDescriptor> | undefined {
  if (!value || typeof value !== "object") return undefined;

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== null && prototype !== Object.prototype) return undefined;

  const fields = Object.getOwnPropertyDescriptors(value);

  for (const key of Reflect.ownKeys(fields)) {
    if (typeof key !== "string" || !fields[key]?.enumerable || !Object.hasOwn(fields[key], "value"))
      return undefined;
  }

  return fields;
}

export function sameObservedField(a: unknown, b: unknown, path = new Set<object>()): boolean {
  if (Object.is(a, b)) return true;

  if (!a || !b || typeof a !== "object" || typeof b !== "object" || path.has(a)) return false;

  path.add(a);

  try {
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) return false;

      for (let i = 0; i < a.length; i++) {
        const left = Object.getOwnPropertyDescriptor(a, i);
        const right = Object.getOwnPropertyDescriptor(b, i);

        if (
          !left ||
          !right ||
          !Object.hasOwn(left, "value") ||
          !Object.hasOwn(right, "value") ||
          !sameObservedField(left.value, right.value, path)
        )
          return false;
      }

      return true;
    }

    const left = observedFields(a);
    const right = observedFields(b);

    if (!left || !right || Object.keys(left).length !== Object.keys(right).length) return false;

    return Object.keys(left).every(
      (key) =>
        Object.hasOwn(right, key) && sameObservedField(left[key]!.value, right[key]!.value, path),
    );
  } finally {
    path.delete(a);
  }
}

function observedField(fields: Record<string, PropertyDescriptor>, key: string): unknown {
  return Object.hasOwn(fields, key) ? fields[key]!.value : omittedField;
}

type ConfirmedFields = Map<string, ConfirmedFields>;

/** Resolve the provider result and concurrent committed edits before validation. @internal */
export function mergeObservedFields(
  previous: unknown,
  provider: unknown,
  store: unknown,
  latest: "provider" | "store",
  confirmedPaths?: readonly (readonly string[])[],
): unknown {
  const confirmed =
    latest === "provider" && confirmedPaths?.length
      ? new Map<string, ConfirmedFields>()
      : undefined;

  if (confirmed && confirmedPaths) {
    for (const names of confirmedPaths) {
      if (!names.length) continue;

      let fields = confirmed;

      for (const name of names) {
        let child = fields.get(name);

        if (!child) {
          child = new Map();
          fields.set(name, child);
        }

        fields = child;
      }
    }
  }

  return mergeFields(previous, provider, store, latest, new Set(), confirmed);
}

// The provider supplies the envelope shape. Split only own data records.
function mergeFields(
  previous: unknown,
  provider: unknown,
  store: unknown,
  latest: "provider" | "store",
  path: Set<object>,
  confirmed: ConfirmedFields | undefined,
): unknown {
  const next = latest === "provider" ? provider : store;
  const other = latest === "provider" ? store : provider;
  const root = !path.size;

  if (!root) {
    // An explicit confirmation can share the entire previous cache object.
    // Walk its selected branches even when the parent reference is unchanged.
    if (confirmed?.size === 0 && provider !== omittedField) return provider;
    if (Object.is(other, previous) || Object.is(next, other)) return next;
    if (!confirmed && Object.is(next, previous)) return other;
  }

  const before = observedFields(previous);
  const incoming = observedFields(provider);
  const local = observedFields(store);

  if (
    !before ||
    !incoming ||
    !local ||
    !provider ||
    typeof provider !== "object" ||
    path.has(provider)
  )
    return !root && sameObservedField(previous, next, path) ? other : next;

  const keys = new Set(Object.keys(incoming));

  if (!root) {
    for (const key of Object.keys(local)) keys.add(key);
  }

  path.add(provider);

  let changed = false;

  for (const key of keys) {
    const current = observedField(incoming, key);
    const merged = mergeFields(
      observedField(before, key),
      current,
      observedField(local, key),
      latest,
      path,
      confirmed?.get(key),
    );

    if (Object.is(current, merged)) continue;

    changed = true;

    if (merged === omittedField) delete incoming[key];
    else
      Object.defineProperty(incoming, key, {
        value: { value: merged, enumerable: true, configurable: true, writable: true },
        enumerable: true,
        configurable: true,
        writable: true,
      });
  }

  path.delete(provider);

  return changed ? Object.create(Object.getPrototypeOf(provider), incoming) : provider;
}
