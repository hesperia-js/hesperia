/** @internal A tagged primitive or reference in the static identity graph. */
export type StaticIdentityGraphValueV1 =
  | readonly ["null"]
  | readonly ["undefined"]
  | readonly ["string", string]
  | readonly ["boolean", boolean]
  | readonly ["number", number | "NaN" | "Infinity" | "-Infinity" | "-0"]
  | readonly ["bigint", string]
  | readonly ["reference", number];

/** @internal One own data property retained by the static identity graph. */
export type StaticIdentityGraphPropertyV1 = readonly [
  string,
  StaticIdentityGraphValueV1,
  boolean,
  boolean,
  boolean,
];

type StaticIdentityGraphBaseV1 = readonly [readonly StaticIdentityGraphPropertyV1[], boolean];

type StaticIdentityGraphMapEntryV1 = readonly [
  StaticIdentityGraphValueV1,
  StaticIdentityGraphValueV1,
];

/** @internal One object record retained by the static identity graph. */
export type StaticIdentityGraphObjectV1 =
  | readonly ["array", number, boolean, StaticIdentityGraphBaseV1]
  | readonly ["date", StaticIdentityGraphValueV1, StaticIdentityGraphBaseV1]
  | readonly ["map", readonly StaticIdentityGraphMapEntryV1[], StaticIdentityGraphBaseV1]
  | readonly ["set", readonly StaticIdentityGraphValueV1[], StaticIdentityGraphBaseV1]
  | readonly ["object", boolean, StaticIdentityGraphBaseV1];

/** @internal Exact passive-data graph used by static identity and row capture. */
export type StaticIdentityGraphV1 = readonly [
  StaticIdentityGraphValueV1,
  readonly StaticIdentityGraphObjectV1[],
];

/** @internal Salt shared by Hosting and Tooling for configured static variant v3 IDs. */
export const STATIC_VARIANT_HASH_SALT_V3 = "hesperia-static-variant-v3\\0";

/** Checked route identity fields retained by the static variant identity recipe. */
export interface StaticVariantIdentityRouteV2 {
  /** Scanner-selected page route identity. */
  readonly routeId: string;
  /** Captured route pattern, including declared path parameters. */
  readonly pattern: string;
  /** Captured route segment kinds and values. */
  readonly segments: readonly (readonly [string, string])[];
  /** Actual matched route ancestry in scanner order. */
  readonly ancestorIds: readonly string[];
  /** Identity of the checked route tree. */
  readonly routeTreeIdentity: string;
  /** Exact compiled build owning this route and its input contract. */
  readonly buildIdentity: string;
}

/** Inputs to the canonical static variant preimage builder. */
export interface StaticVariantIdentityInputV2<
  Inputs extends object = Record<string, unknown>,
  Scope extends object = Record<string, unknown>,
  RenderTarget extends object = Record<string, unknown>,
> {
  /** Checked route and build that own this selected variant. */
  readonly route: StaticVariantIdentityRouteV2;
  /** Actual matched path parameters; absent optional parameters stay absent. */
  readonly params: Readonly<Record<string, string | readonly string[] | undefined>>;
  /** Canonical resolved generation inputs, after any authored schema. */
  readonly inputs: Inputs;
  /** Exact selected static render projection. */
  readonly renderTarget: RenderTarget;
  /** Actual selected publication and partition scope. */
  readonly scope: Scope;
}

/** Configured scope fields included in the v3 variant identity preimage. */
export interface StaticVariantIdentityConfiguredScopeV3 {
  /** Distinguishes an installed configured scope from a standalone build scope. */
  readonly kind: "configured";
  /** Existing configured scope key. */
  readonly scopeKey: string;
  /** Installed logical application, publication, partition, and revision identity. */
  readonly configuration: {
    readonly applicationId: string;
    readonly publicationId: string;
    readonly partitionId: string;
    readonly publicationRevision: string | number;
  };
  /** Selected configured partition ID, without a caller-classified privacy kind. */
  readonly partition: { readonly partitionId: string };
}

/** Inputs to the configured-only static variant v3 preimage builder. */
export interface StaticVariantIdentityInputV3<
  Inputs extends object = Record<string, unknown>,
  RenderTarget extends object = Record<string, unknown>,
> {
  /** Checked route and build that own this selected variant. */
  readonly route: StaticVariantIdentityRouteV2;
  /** Actual matched path parameters; absent optional parameters stay absent. */
  readonly params: Readonly<Record<string, string | readonly string[] | undefined>>;
  /** Canonical resolved generation inputs, after any authored schema. */
  readonly inputs: Inputs;
  /** Exact selected static render projection. */
  readonly renderTarget: RenderTarget;
  /** Configured scope projection selected for the v3 identity. */
  readonly scope: StaticVariantIdentityConfiguredScopeV3;
}

/**
 * Capture passive static inputs without flattening aliases, descriptors or prototypes.
 *
 * @param value Passive data admitted by the static identity traversal.
 * @returns The versioned graph tuple with its reference table and property descriptors.
 * @throws TypeError for symbols, functions, accessors, unsupported prototypes, or inspection failures.
 */
export function captureStaticIdentityGraphV1(value: unknown): StaticIdentityGraphV1 {
  const identities = new Map<object, number>();
  const objects: StaticIdentityGraphObjectV1[] = [];

  const encode = (current: unknown): StaticIdentityGraphValueV1 => {
    if (current === null) return ["null"];
    if (current === undefined) return ["undefined"];
    if (typeof current === "string") return ["string", current];
    if (typeof current === "boolean") return ["boolean", current];

    if (typeof current === "number") {
      if (Number.isNaN(current)) return ["number", "NaN"];
      if (current === Infinity) return ["number", "Infinity"];
      if (current === -Infinity) return ["number", "-Infinity"];
      if (Object.is(current, -0)) return ["number", "-0"];
      return ["number", current];
    }

    if (typeof current === "bigint") return ["bigint", current.toString()];

    if (typeof current === "symbol")
      throw new TypeError("Static input identity cannot capture symbol values");

    if (typeof current === "function")
      throw new TypeError("Static input identity cannot capture function values");

    if (typeof current !== "object")
      throw new TypeError("Static input identity cannot capture this primitive value");

    const previous = identities.get(current);

    if (previous !== undefined) return ["reference", previous];

    const prototype = Object.getPrototypeOf(current);
    const isArray = Array.isArray(current) && prototype === Array.prototype;
    const isDate = prototype === Date.prototype;
    const isMap = prototype === Map.prototype;
    const isSet = prototype === Set.prototype;

    if (
      !isArray &&
      !isDate &&
      !isMap &&
      !isSet &&
      prototype !== null &&
      prototype !== Object.prototype
    )
      throw new TypeError(
        "Static input identity supports arrays, Date, Map, Set and plain records",
      );

    const identity = objects.length;

    identities.set(current, identity);
    objects.push(["object", false, [[], true]]);

    const properties: StaticIdentityGraphPropertyV1[] = [];

    for (const key of Reflect.ownKeys(current)) {
      if (typeof key !== "string")
        throw new TypeError("Static input identity cannot capture symbol properties");

      if (isArray && key === "length") continue;
      const descriptor = Object.getOwnPropertyDescriptor(current, key);

      if (!descriptor || !("value" in descriptor))
        throw new TypeError("Static input identity cannot capture accessor properties");

      properties.push([
        key,
        encode(descriptor.value),
        descriptor.enumerable ?? false,
        descriptor.configurable ?? false,
        descriptor.writable ?? false,
      ]);
    }

    const base: StaticIdentityGraphBaseV1 = [properties, Object.isExtensible(current)];
    let record: StaticIdentityGraphObjectV1;

    if (isArray) {
      const length = Object.getOwnPropertyDescriptor(current, "length");

      if (!length) throw new TypeError("Static input identity cannot read array length");
      record = ["array", length.value, length.writable ?? false, base];
    } else if (isDate) {
      record = ["date", encode(Date.prototype.getTime.call(current)), base];
    } else if (isMap) {
      const entries: StaticIdentityGraphMapEntryV1[] = [];

      Map.prototype.forEach.call(current, (entry: unknown, key: unknown) => {
        entries.push([encode(key), encode(entry)]);
      });
      record = ["map", entries, base];
    } else if (isSet) {
      const entries: StaticIdentityGraphValueV1[] = [];

      Set.prototype.forEach.call(current, (entry: unknown) => entries.push(encode(entry)));
      record = ["set", entries, base];
    } else {
      record = ["object", prototype === null, base];
    }

    objects[identity] = record;
    return ["reference", identity];
  };

  try {
    return [encode(value), objects];
  } catch (error) {
    if (error instanceof TypeError) throw error;
    throw new TypeError("Static input identity could not inspect passive data");
  }
}

type StaticIdentityGraphValueReferenceV1 = Extract<
  StaticIdentityGraphValueV1,
  readonly ["reference", number]
>;

interface RestoredStaticIdentityPropertyV1 {
  readonly key: string;
  readonly value: StaticIdentityGraphValueV1;
  readonly enumerable: boolean;
  readonly configurable: boolean;
  readonly writable: boolean;
}

interface RestoredStaticIdentityBaseV1 {
  readonly properties: readonly RestoredStaticIdentityPropertyV1[];
  readonly extensible: boolean;
}

type RestoredStaticIdentityRecordV1 =
  | {
      readonly kind: "array";
      readonly length: number;
      readonly lengthWritable: boolean;
      readonly base: RestoredStaticIdentityBaseV1;
    }
  | {
      readonly kind: "date";
      readonly time: number;
      readonly base: RestoredStaticIdentityBaseV1;
    }
  | {
      readonly kind: "map";
      readonly entries: readonly (readonly [
        StaticIdentityGraphValueV1,
        StaticIdentityGraphValueV1,
      ])[];
      readonly base: RestoredStaticIdentityBaseV1;
    }
  | {
      readonly kind: "set";
      readonly entries: readonly StaticIdentityGraphValueV1[];
      readonly base: RestoredStaticIdentityBaseV1;
    }
  | {
      readonly kind: "object";
      readonly nullPrototype: boolean;
      readonly base: RestoredStaticIdentityBaseV1;
    };

/**
 * Restore an identity graph as a detached passive value graph.
 *
 * @param graph Unknown graph data to validate and restore.
 * @returns The graph root with its aliases, descriptors, prototype kinds, and container state.
 * @throws TypeError when the graph is malformed or contains an invalid reference.
 */
export function restoreStaticIdentityGraphV1(graph: unknown): unknown {
  try {
    const graphTuple = readStaticIdentityTupleV1(graph, 2, "identity graph");
    const rootValue = graphTuple[0];
    const rawRecords = readStaticIdentityArrayV1(graphTuple[1], "identity object table");
    const records: RestoredStaticIdentityRecordV1[] = [];

    for (let index = 0; index < rawRecords.length; index++)
      records.push(
        readStaticIdentityRecordV1(
          rawRecords[index],
          rawRecords.length,
          "identity object " + index,
        ),
      );

    const validatedRoot = readStaticIdentityValueV1(rootValue, records.length, "identity root");
    const objects: object[] = [];

    for (const record of records) {
      switch (record.kind) {
        case "array": {
          const array: unknown[] = [];

          array.length = record.length;

          objects.push(array);

          break;
        }
        case "date":
          objects.push(new Date(record.time));
          break;
        case "map":
          objects.push(new Map());
          break;
        case "set":
          objects.push(new Set());
          break;
        case "object":
          objects.push(record.nullPrototype ? Object.create(null) : {});
          break;
      }
    }

    for (let index = 0; index < records.length; index++) {
      const record = records[index]!;
      const object = objects[index]!;

      if (record.kind === "map") {
        const map = object as Map<unknown, unknown>;

        for (let entryIndex = 0; entryIndex < record.entries.length; entryIndex++) {
          const [keyValue, entryValue] = record.entries[entryIndex]!;
          const key = restoreStaticIdentityValueV1(keyValue, objects);

          if (Map.prototype.has.call(map, key))
            throw new TypeError("Static identity graph repeats a Map key");

          Map.prototype.set.call(map, key, restoreStaticIdentityValueV1(entryValue, objects));
        }
      } else if (record.kind === "set") {
        const set = object as Set<unknown>;

        for (let entryIndex = 0; entryIndex < record.entries.length; entryIndex++) {
          const entry = restoreStaticIdentityValueV1(record.entries[entryIndex]!, objects);

          if (Set.prototype.has.call(set, entry))
            throw new TypeError("Static identity graph repeats a Set value");

          Set.prototype.add.call(set, entry);
        }
      }

      for (const property of record.base.properties)
        Object.defineProperty(object, property.key, {
          value: restoreStaticIdentityValueV1(property.value, objects),
          enumerable: property.enumerable,
          configurable: property.configurable,
          writable: property.writable,
        });

      if (record.kind === "array")
        Object.defineProperty(object, "length", {
          value: record.length,
          enumerable: false,
          configurable: false,
          writable: record.lengthWritable,
        });
    }

    for (let index = 0; index < records.length; index++)
      if (!records[index]!.base.extensible) Object.preventExtensions(objects[index]!);

    return restoreStaticIdentityValueV1(validatedRoot, objects);
  } catch (error) {
    if (error instanceof TypeError) throw error;
    throw new TypeError("Static identity graph is malformed");
  }
}

function readStaticIdentityArrayV1(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype)
    throw new TypeError("The " + label + " must be a plain array");

  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");

  if (
    !lengthDescriptor ||
    !("value" in lengthDescriptor) ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    (lengthDescriptor.value as number) < 0
  )
    throw new TypeError("The " + label + " has an invalid array length");

  const length = lengthDescriptor.value as number;
  const ownKeys = Reflect.ownKeys(value);

  if (ownKeys.length !== length + 1)
    throw new TypeError("The " + label + " must have dense indexed entries only");

  for (let index = 0; index < ownKeys.length; index++) {
    const key = ownKeys[index];

    if (key !== "length" && (typeof key !== "string" || !isStaticIdentityArrayIndex(key, length)))
      throw new TypeError("The " + label + " has an unexpected array property");
  }

  const entries: unknown[] = [];

  for (let index = 0; index < length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));

    if (!descriptor || !("value" in descriptor))
      throw new TypeError("The " + label + " has an absent or accessor entry");

    entries.push(descriptor.value);
  }

  return entries;
}

function readStaticIdentityTupleV1(
  value: unknown,
  length: number,
  label: string,
): readonly unknown[] {
  const tuple = readStaticIdentityArrayV1(value, label);

  if (tuple.length !== length)
    throw new TypeError("The " + label + " has an unexpected tuple length");

  return tuple;
}

function readStaticIdentityValueV1(
  value: unknown,
  objectCount: number,
  label: string,
): StaticIdentityGraphValueV1 {
  const tuple = readStaticIdentityArrayV1(value, label);
  const tag = tuple[0];

  if (tag === "null" || tag === "undefined") {
    if (tuple.length !== 1) throw new TypeError("The " + label + " has an invalid primitive tuple");

    return tuple as StaticIdentityGraphValueV1;
  }

  if (tuple.length !== 2) throw new TypeError("The " + label + " has an invalid value tuple");

  const rawValue = tuple[1];

  if (tag === "string" && typeof rawValue === "string") return tuple as StaticIdentityGraphValueV1;

  if (tag === "boolean" && typeof rawValue === "boolean")
    return tuple as StaticIdentityGraphValueV1;

  if (tag === "number") {
    if (
      (typeof rawValue === "number" && Number.isFinite(rawValue) && !Object.is(rawValue, -0)) ||
      rawValue === "NaN" ||
      rawValue === "Infinity" ||
      rawValue === "-Infinity" ||
      rawValue === "-0"
    )
      return tuple as StaticIdentityGraphValueV1;

    throw new TypeError("The " + label + " has an invalid number value");
  }

  if (tag === "bigint" && typeof rawValue === "string") {
    try {
      if (BigInt(rawValue).toString() === rawValue) return tuple as StaticIdentityGraphValueV1;
    } catch {
      throw new TypeError("The " + label + " has an invalid bigint value");
    }

    throw new TypeError("The " + label + " has a noncanonical bigint value");
  }

  if (tag === "reference") {
    if (
      typeof rawValue === "number" &&
      Number.isSafeInteger(rawValue) &&
      rawValue >= 0 &&
      rawValue < objectCount
    )
      return tuple as StaticIdentityGraphValueReferenceV1;

    throw new TypeError("The " + label + " has an invalid reference");
  }

  throw new TypeError("The " + label + " has an invalid tag or value");
}

function readStaticIdentityBaseV1(
  value: unknown,
  objectCount: number,
  label: string,
  arrayLength?: number,
): RestoredStaticIdentityBaseV1 {
  const tuple = readStaticIdentityTupleV1(value, 2, label);

  if (typeof tuple[1] !== "boolean")
    throw new TypeError("The " + label + " has an invalid extensibility flag");

  const rawProperties = readStaticIdentityArrayV1(tuple[0], label + " properties");
  const names = new Set<string>();
  const properties: RestoredStaticIdentityPropertyV1[] = [];

  for (let index = 0; index < rawProperties.length; index++) {
    const rawProperty = rawProperties[index];
    const property = readStaticIdentityTupleV1(rawProperty, 5, label + " property " + index);
    const [key, rawValue, enumerable, configurable, writable] = property;

    if (
      typeof key !== "string" ||
      names.has(key) ||
      typeof enumerable !== "boolean" ||
      typeof configurable !== "boolean" ||
      typeof writable !== "boolean"
    )
      throw new TypeError("The " + label + " has a duplicate or malformed property");

    if (arrayLength !== undefined) {
      if (key === "length")
        throw new TypeError("The static array graph repeats its length property");

      const arrayIndex = staticIdentityArrayIndex(key);

      if (arrayIndex !== undefined && arrayIndex >= arrayLength)
        throw new TypeError("The static array graph has an index beyond its length");
    }

    names.add(key);

    properties.push(
      Object.freeze({
        key,
        value: readStaticIdentityValueV1(rawValue, objectCount, label + " property value"),
        enumerable,
        configurable,
        writable,
      }),
    );
  }

  return Object.freeze({
    properties: Object.freeze(properties),
    extensible: tuple[1],
  });
}

function readStaticIdentityRecordV1(
  value: unknown,
  objectCount: number,
  label: string,
): RestoredStaticIdentityRecordV1 {
  const tuple = readStaticIdentityArrayV1(value, label);
  const kind = tuple[0];

  if (kind === "array") {
    if (
      tuple.length !== 4 ||
      !Number.isSafeInteger(tuple[1]) ||
      (tuple[1] as number) < 0 ||
      (tuple[1] as number) > 0xffffffff ||
      typeof tuple[2] !== "boolean"
    )
      throw new TypeError("The " + label + " has an invalid array record");

    const length = tuple[1] as number;

    return {
      kind,
      length,
      lengthWritable: tuple[2],
      base: readStaticIdentityBaseV1(tuple[3], objectCount, label + " base", length),
    };
  }

  if (kind === "date") {
    if (tuple.length !== 3) throw new TypeError("The " + label + " has an invalid Date record");

    const time = readStaticIdentityValueV1(tuple[1], objectCount, label + " Date time");

    if (
      time[0] !== "number" ||
      !(
        time[1] === "NaN" ||
        (typeof time[1] === "number" &&
          Number.isSafeInteger(time[1]) &&
          Math.abs(time[1]) <= 8_640_000_000_000_000)
      )
    )
      throw new TypeError("The " + label + " has an invalid Date time");

    return {
      kind,
      time: restoreStaticIdentityNumberV1(time),
      base: readStaticIdentityBaseV1(tuple[2], objectCount, label + " base"),
    };
  }

  if (kind === "map") {
    if (tuple.length !== 3) throw new TypeError("The " + label + " has an invalid Map record");

    const rawEntries = readStaticIdentityArrayV1(tuple[1], label + " Map entries");
    const entries: (readonly [StaticIdentityGraphValueV1, StaticIdentityGraphValueV1])[] = [];

    for (let index = 0; index < rawEntries.length; index++) {
      const entry = readStaticIdentityTupleV1(rawEntries[index], 2, label + " Map entry " + index);

      entries.push([
        readStaticIdentityValueV1(entry[0], objectCount, label + " Map key"),
        readStaticIdentityValueV1(entry[1], objectCount, label + " Map value"),
      ]);
    }

    return {
      kind,
      entries: Object.freeze(entries),
      base: readStaticIdentityBaseV1(tuple[2], objectCount, label + " base"),
    };
  }

  if (kind === "set") {
    if (tuple.length !== 3) throw new TypeError("The " + label + " has an invalid Set record");

    const rawEntries = readStaticIdentityArrayV1(tuple[1], label + " Set entries");
    const entries: StaticIdentityGraphValueV1[] = [];

    for (const entry of rawEntries)
      entries.push(readStaticIdentityValueV1(entry, objectCount, label + " Set value"));

    return {
      kind,
      entries: Object.freeze(entries),
      base: readStaticIdentityBaseV1(tuple[2], objectCount, label + " base"),
    };
  }

  if (kind === "object") {
    if (tuple.length !== 3 || typeof tuple[1] !== "boolean")
      throw new TypeError("The " + label + " has an invalid object record");

    return {
      kind,
      nullPrototype: tuple[1],
      base: readStaticIdentityBaseV1(tuple[2], objectCount, label + " base"),
    };
  }

  throw new TypeError("The " + label + " has an unknown object tag");
}

function restoreStaticIdentityValueV1(
  value: StaticIdentityGraphValueV1,
  objects: readonly object[],
): unknown {
  switch (value[0]) {
    case "null":
      return null;
    case "undefined":
      return undefined;
    case "string":
    case "boolean":
      return value[1];
    case "bigint":
      return BigInt(value[1]);
    case "number":
      return restoreStaticIdentityNumberV1(value);
    case "reference": {
      const object = objects[value[1]];

      if (object === undefined)
        throw new TypeError("Static identity graph has an invalid reference");

      return object;
    }
  }
}

function restoreStaticIdentityNumberV1(
  value: Extract<StaticIdentityGraphValueV1, readonly ["number", unknown]>,
): number {
  switch (value[1]) {
    case "NaN":
      return Number.NaN;
    case "Infinity":
      return Number.POSITIVE_INFINITY;
    case "-Infinity":
      return Number.NEGATIVE_INFINITY;
    case "-0":
      return -0;
    default:
      return value[1] as number;
  }
}

function isStaticIdentityArrayIndex(value: string, length: number): boolean {
  const index = staticIdentityArrayIndex(value);

  return index !== undefined && index < length;
}

function staticIdentityArrayIndex(value: string): number | undefined {
  if (value.length === 0) return undefined;

  const index = Number(value);

  return Number.isSafeInteger(index) && index >= 0 && index < 0xffffffff && String(index) === value
    ? index
    : undefined;
}

/**
 * Return the exact passive-data preimage for one configured static variant.
 *
 * The route, canonical params, resolved inputs, render target and selected scope determine
 * the variant. The transport URL and declaration spelling stay on the request record.
 *
 * @param input Checked route identity and resolved values for one static instance.
 * @returns JSON text for the v2 graph identity preimage.
 * @throws TypeError when the values contain data the passive identity graph cannot inspect.
 */
export function canonicalStaticVariantIdentityTextV2<
  Inputs extends object,
  Scope extends object,
  RenderTarget extends object,
>(input: StaticVariantIdentityInputV2<Inputs, Scope, RenderTarget>): string {
  const { route } = input;
  const identity = [
    "hesperia-static-variant-v2",
    route.routeId,
    route.pattern,
    route.segments,
    route.ancestorIds,
    route.routeTreeIdentity,
    route.buildIdentity,
    input.params,
    input.inputs,
    input.renderTarget,
    input.scope,
  ];

  try {
    const text = JSON.stringify(captureStaticIdentityGraphV1(identity));

    if (text === undefined) throw new TypeError("Static variant identity has no preimage text");
    return text;
  } catch (error) {
    if (error instanceof TypeError) throw error;
    throw new TypeError("Static variant identity could not inspect passive data");
  }
}

/**
 * Return the configured-only passive-data preimage for one v3 static variant.
 *
 * The configured scope carries installed logical identifiers and the selected partition ID.
 * It does not carry or infer shared/private classification, and its identifiers do not establish
 * provider authority. The caller must validate the actual installed scope and resources.
 *
 * @param input Checked route identity, resolved values, render target, and configured scope.
 * @returns JSON text for the v3 graph identity preimage.
 * @throws TypeError when the values contain data the passive identity graph cannot inspect.
 */
export function canonicalStaticVariantIdentityTextV3<
  Inputs extends object,
  RenderTarget extends object,
>(input: StaticVariantIdentityInputV3<Inputs, RenderTarget>): string {
  const { route } = input;
  const identity = [
    "hesperia-static-variant-v3",
    route.routeId,
    route.pattern,
    route.segments,
    route.ancestorIds,
    route.routeTreeIdentity,
    route.buildIdentity,
    input.params,
    input.inputs,
    input.renderTarget,
    input.scope,
  ];

  try {
    const text = JSON.stringify(captureStaticIdentityGraphV1(identity));

    if (text === undefined) throw new TypeError("Static variant identity has no preimage text");
    return text;
  } catch (error) {
    if (error instanceof TypeError) throw error;
    throw new TypeError("Static variant identity could not inspect passive data");
  }
}
