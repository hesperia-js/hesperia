import type { Route } from "hesperia/routing";

/** A request input could not be selected without ambiguity. */
export interface StaticInputExtractionIssue {
  readonly kind: "ambiguous-cookie";
  /** Public input field whose selected cookie name appeared more than once. */
  readonly inputName: string;
}

/** Result of extracting and optionally validating a static page's complete request inputs. */
export type StaticInputsResolution =
  | { readonly kind: "resolved"; readonly inputs: Route.StaticInputs }
  | {
      readonly kind: "extraction-issues";
      readonly issues: readonly StaticInputExtractionIssue[];
    }
  | {
      readonly kind: "schema-issues";
      readonly issues: readonly Route.InputsSchemaIssue[];
    };

interface InputSourceSnapshot {
  readonly inputName: string;
  readonly source: "query" | "header" | "cookie";
  readonly sourceName: string;
}

interface InputsDeclarationSnapshot {
  readonly sources: readonly InputSourceSnapshot[];
  readonly schema?: NonNullable<Route.InputsDeclaration["$schema"]>;
}

/**
 * Extract one checked page's request inputs and apply its optional whole-record Standard Schema.
 * This is intended for the matched request selector in Hosting, before static authority lookup.
 * The caller owns HTTP status projection and artifact lookup.
 *
 * @param request The actual request whose URL, headers, and cancellation signal are selected.
 * @param declaration The selected page's captured input declaration.
 * @returns Resolved input references or typed request/schema issues.
 * @throws Synchronous schema faults, rejected schema validation, malformed declarations, or
 * malformed schema results. Cancellation is checked before extraction and after awaited validation;
 * the original validation operation is not cancelled.
 */
export async function resolveStaticInputs(
  request: Request,
  declaration: Route.InputsDeclaration,
): Promise<StaticInputsResolution> {
  const { result } = await resolveStaticInputsCore(request, declaration, false);

  return result;
}

/**
 * Resolve one captured static inputs declaration and return the HTTP header fields it depends on.
 * Header names are normalized by the native `Headers` implementation and returned in first-use
 * order, case-insensitively deduplicated. Cookie inputs depend on `cookie`; query inputs add no
 * field because the URL is already part of the request cache key.
 *
 * @param request The actual request whose URL, headers, and cancellation signal are selected.
 * @param declaration The selected page's captured input declaration.
 * @returns The unchanged extraction/schema result and its normalized request header dependencies.
 * @throws Synchronous schema faults, rejected schema validation, malformed declarations, invalid
 * header names, malformed schema results, or cancellation. The original validation operation is
 * not cancelled.
 * @internal
 */
export async function resolveStaticInputsWithVary(
  request: Request,
  declaration: Route.InputsDeclaration,
): Promise<{ readonly result: StaticInputsResolution; readonly vary: readonly string[] }> {
  return resolveStaticInputsCore(request, declaration, true);
}

async function resolveStaticInputsCore(
  request: Request,
  declaration: Route.InputsDeclaration,
  captureVary: boolean,
): Promise<{ readonly result: StaticInputsResolution; readonly vary: readonly string[] }> {
  const snapshot = snapshotInputsDeclaration(declaration);

  request.signal.throwIfAborted();

  const url = new URL(request.url);
  const headers = request.headers;
  const extracted: Record<string, unknown> = {};
  const extractionIssues: StaticInputExtractionIssue[] = [];
  const vary: string[] = [];
  const variedHeaders = new Set<string>();
  let cookieHeader: string | null | undefined;
  let cookieHeaderRead = false;

  for (const source of snapshot.sources) {
    let selected: string | readonly string[] | undefined;

    if (source.source === "query") {
      const values = url.searchParams.getAll(source.sourceName);

      if (values.length === 1) selected = values[0]!;
      else if (values.length > 1) selected = values;
    } else if (source.source === "header") {
      selected = headers.get(source.sourceName) ?? undefined;

      if (captureVary) addVaryHeader(vary, variedHeaders, nativeHeaderFieldName(source.sourceName));
    } else {
      if (!cookieHeaderRead) {
        cookieHeader = headers.get("cookie");
        cookieHeaderRead = true;

        if (captureVary) addVaryHeader(vary, variedHeaders, "cookie");
      }

      const cookie = readCookieValue(cookieHeader, source.sourceName);

      if (cookie.kind === "ambiguous") {
        extractionIssues.push(
          Object.freeze({
            kind: "ambiguous-cookie",
            inputName: source.inputName,
          }),
        );
      } else selected = cookie.kind === "value" ? cookie.value : undefined;
    }

    if (selected !== undefined)
      Object.defineProperty(extracted, source.inputName, {
        value: selected,
        enumerable: true,
        writable: true,
        configurable: true,
      });
  }

  request.signal.throwIfAborted();

  if (extractionIssues.length > 0)
    return Object.freeze({
      result: Object.freeze({
        kind: "extraction-issues",
        issues: Object.freeze(extractionIssues),
      }),
      vary: Object.freeze(vary),
    });

  const extractedInputs = extracted as Route.StaticInputs;

  if (!snapshot.schema)
    return Object.freeze({
      result: Object.freeze({ kind: "resolved", inputs: extractedInputs }),
      vary: Object.freeze(vary),
    });

  const originalResult = validateCapturedInputs(snapshot.schema, extractedInputs);
  const schemaResult = await originalResult;

  request.signal.throwIfAborted();

  return Object.freeze({
    result: resolveSchemaResult(schemaResult),
    vary: Object.freeze(vary),
  });
}

/** Snapshot explicit values before asynchronous target selection. @internal */
export function snapshotStaticTargetInputsV1(values: unknown): Readonly<Record<string, unknown>> {
  const result: Record<string, unknown> = Object.create(null);

  for (const [name, value] of readDataProperties(values, "Static target inputs"))
    Object.defineProperty(result, name, { value, enumerable: true });

  return Object.freeze(result);
}

/** Resolve explicit values after the caller has selected a canonical URL and checked page. @internal */
export async function resolveStaticTargetInputsV1(
  url: URL,
  declaration: Route.InputsDeclaration,
  values: unknown,
  signal: AbortSignal,
): Promise<StaticInputsResolution> {
  const snapshot = snapshotInputsDeclaration(declaration);

  signal.throwIfAborted();
  const supplied = new Map(readDataProperties(values, "Static target inputs"));
  const sources = new Map<string, InputSourceSnapshot>();

  for (const source of snapshot.sources) sources.set(source.inputName, source);
  const aliases = new Map<string, string>();

  for (const [name, value] of supplied) {
    const source = sources.get(name);

    if (!source || source.source === "query" || typeof value !== "string")
      throw new TypeError("Static target inputs must name declared header or cookie values");

    let selected: string;
    let key: string;

    if (source.source === "header") {
      key = "header:" + nativeHeaderFieldName(source.sourceName);
      const headers = new Headers([[source.sourceName, value]]);

      selected = headers.get(source.sourceName)!;
    } else {
      if (value.includes(";"))
        throw new TypeError("A static target cookie value cannot contain a separator");

      const header = new Headers([["cookie", source.sourceName + "=" + value]]).get("cookie");
      const cookie = readCookieValue(header, source.sourceName);

      if (cookie.kind !== "value")
        throw new TypeError("A static target cookie cannot be represented");

      key = "cookie:" + source.sourceName;
      selected = cookie.value;
    }

    const previous = aliases.get(key);

    if (previous !== undefined && previous !== selected)
      throw new TypeError("Static target inputs conflict for the same request source");

    aliases.set(key, selected);
  }

  const cookieHeader = aliases.get("header:cookie");
  const extracted: Record<string, unknown> = {};

  for (const source of snapshot.sources) {
    let selected: string | readonly string[] | undefined;

    if (source.source === "query") {
      const query = url.searchParams.getAll(source.sourceName);

      if (query.length === 1) selected = query[0]!;
      else if (query.length > 1) selected = query;
    } else if (source.source === "header") {
      selected = aliases.get("header:" + nativeHeaderFieldName(source.sourceName));
    } else {
      selected = aliases.get("cookie:" + source.sourceName);

      if (cookieHeader !== undefined) {
        const cookie = readCookieValue(cookieHeader, source.sourceName);

        if (cookie.kind === "ambiguous") throw new TypeError("A static target cookie is ambiguous");
        const fromHeader = cookie.kind === "value" ? cookie.value : undefined;

        if (selected !== undefined && selected !== fromHeader)
          throw new TypeError("Static target inputs conflict with the cookie header");

        selected = fromHeader;
      } else if (
        selected !== undefined &&
        snapshot.sources.some(
          (item) => item.source === "header" && nativeHeaderFieldName(item.sourceName) === "cookie",
        )
      ) {
        throw new TypeError("A declared cookie header is required with cookie target inputs");
      }
    }

    if (selected !== undefined)
      Object.defineProperty(extracted, source.inputName, {
        value: selected,
        enumerable: true,
        writable: true,
        configurable: true,
      });
  }

  signal.throwIfAborted();
  const extractedInputs = extracted as Route.StaticInputs;

  if (!snapshot.schema) return Object.freeze({ kind: "resolved", inputs: extractedInputs });

  const schemaResult = await validateCapturedInputs(snapshot.schema, extractedInputs);

  signal.throwIfAborted();

  return resolveSchemaResult(schemaResult);
}

function validateCapturedInputs(
  schema: NonNullable<InputsDeclarationSnapshot["schema"]>,
  extractedInputs: Route.StaticInputs,
): unknown {
  const standard = Reflect.get(schema, "~standard");

  if (!isObjectLike(standard))
    throw new TypeError("The selected static inputs schema has invalid Standard Schema properties");

  const version = Reflect.get(standard, "version");

  if (version !== 1)
    throw new TypeError(
      "The selected static inputs schema uses an unsupported Standard Schema version",
    );

  const vendor = Reflect.get(standard, "vendor");

  if (typeof vendor !== "string")
    throw new TypeError("The selected static inputs schema has no Standard Schema vendor");

  const validate = Reflect.get(standard, "validate");

  if (typeof validate !== "function")
    throw new TypeError("The selected static inputs schema has no Standard Schema validator");

  return Reflect.apply(validate, standard, [extractedInputs]);
}

function nativeHeaderFieldName(value: string): string {
  const headers = new Headers();

  headers.append(value, "");
  return value.toLowerCase();
}

function addVaryHeader(vary: string[], variedHeaders: Set<string>, field: string): void {
  const normalized = field.toLowerCase();

  if (variedHeaders.has(normalized)) return;

  variedHeaders.add(normalized);
  vary.push(normalized);
}

function snapshotInputsDeclaration(value: unknown): InputsDeclarationSnapshot {
  const properties = readDataProperties(value, "Static inputs declaration");
  const sources: InputSourceSnapshot[] = [];
  let schema: NonNullable<Route.InputsDeclaration["$schema"]> | undefined;

  for (const [name, fieldValue] of properties) {
    if (name === "$schema") {
      if (fieldValue === undefined) continue;

      if (!isObjectLike(fieldValue))
        throw new TypeError("The static inputs $schema field must be a Standard Schema object");

      schema = fieldValue as NonNullable<Route.InputsDeclaration["$schema"]>;

      continue;
    }

    sources.push(snapshotInputSource(name, fieldValue));
  }

  return Object.freeze({
    sources: Object.freeze(sources),
    ...(schema === undefined ? {} : { schema }),
  });
}

function snapshotInputSource(inputName: string, value: unknown): InputSourceSnapshot {
  const properties = readDataProperties(value, "Static input source");

  if (properties.length !== 1)
    throw new TypeError("Each static input must select exactly one request source");

  const [source, sourceName] = properties[0]!;

  if (
    (source !== "query" && source !== "header" && source !== "cookie") ||
    typeof sourceName !== "string"
  )
    throw new TypeError("A static input source must name one query, header, or cookie field");

  return Object.freeze({ inputName, source, sourceName });
}

function readDataProperties(
  value: unknown,
  label: string,
): readonly (readonly [string, unknown])[] {
  if (!isObjectRecord(value)) throw new TypeError(label + " must be a plain record");

  const descriptors = Object.getOwnPropertyDescriptors(value);
  const properties: (readonly [string, unknown])[] = [];

  for (const key of Reflect.ownKeys(descriptors)) {
    if (typeof key !== "string") throw new TypeError(label + " cannot contain symbol fields");

    const holder = Object.getOwnPropertyDescriptor(descriptors, key);

    if (!holder || !("value" in holder)) throw new TypeError(label + " has an invalid property");

    const descriptor = holder.value as PropertyDescriptor;

    if (!descriptor.enumerable || !("value" in descriptor))
      throw new TypeError(label + " fields must be enumerable data properties");

    properties.push(Object.freeze([key, descriptor.value] as const));
  }

  return Object.freeze(properties);
}

function readCookieValue(
  header: string | null | undefined,
  selectedName: string,
):
  | { readonly kind: "missing" }
  | { readonly kind: "value"; readonly value: string }
  | { readonly kind: "ambiguous" } {
  if (header === null || header === undefined) return { kind: "missing" };

  let selected: string | undefined;

  for (const part of header.split(";")) {
    const pair = part.trim();
    const separator = pair.indexOf("=");

    if (separator < 0 || pair.slice(0, separator).trim() !== selectedName) continue;

    if (selected !== undefined) return { kind: "ambiguous" };

    selected = pair.slice(separator + 1).trim();
  }

  return selected === undefined ? { kind: "missing" } : { kind: "value", value: selected };
}

function resolveSchemaResult(value: unknown): StaticInputsResolution {
  if (!isObjectLike(value))
    throw new TypeError("The static inputs schema returned a malformed result");

  const result = value as {
    readonly issues?: unknown;
    readonly value?: unknown;
  };
  const issues = Reflect.get(result, "issues");

  if (issues !== undefined) {
    if (!Array.isArray(issues))
      throw new TypeError("The static inputs schema returned a malformed failure result");

    assertSchemaIssues(issues);

    return Object.freeze({
      kind: "schema-issues",
      issues: issues as readonly Route.InputsSchemaIssue[],
    });
  }

  if (!Reflect.has(result, "value"))
    throw new TypeError("The static inputs schema returned neither issues nor a value");

  const resolved = Reflect.get(result, "value");

  if (!isPassiveRecord(resolved))
    throw new TypeError("The static inputs schema must resolve to a plain record");

  return Object.freeze({ kind: "resolved", inputs: resolved as Route.StaticInputs });
}

function assertSchemaIssues(issues: readonly unknown[]): void {
  for (const issue of issues) {
    if (!isObjectLike(issue)) throw new TypeError("A static inputs schema issue must be an object");

    const message = Reflect.get(issue, "message");

    if (typeof message !== "string")
      throw new TypeError("A static inputs schema issue must have a string message");

    const path = Reflect.get(issue, "path");

    if (path === undefined) continue;

    if (!Array.isArray(path))
      throw new TypeError("A static inputs schema issue path must be an array");

    for (const segment of path) {
      if (isPropertyKey(segment)) continue;

      if (!isObjectLike(segment) || !Reflect.has(segment, "key"))
        throw new TypeError("A static inputs schema issue path segment must identify a key");

      if (!isPropertyKey(Reflect.get(segment, "key")))
        throw new TypeError("A static inputs schema issue path segment key is invalid");
    }
  }
}

function isPropertyKey(value: unknown): value is PropertyKey {
  return typeof value === "string" || typeof value === "number" || typeof value === "symbol";
}

function isPassiveRecord(value: unknown): value is Record<string, unknown> {
  if (!isObjectRecord(value)) return false;

  const descriptors = Object.getOwnPropertyDescriptors(value);

  for (const key of Reflect.ownKeys(descriptors)) {
    if (typeof key !== "string") return false;

    const holder = Object.getOwnPropertyDescriptor(descriptors, key);

    if (!holder || !("value" in holder)) return false;

    const descriptor = holder.value as PropertyDescriptor;

    if (!("value" in descriptor)) return false;
  }

  return true;
}

function isObjectLike(value: unknown): value is object {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;

  const prototype = Object.getPrototypeOf(value);

  return prototype === Object.prototype || prototype === null;
}
