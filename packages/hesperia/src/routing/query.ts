import { signal } from "aeolia";
import type { Accessor } from "../client.ts";
import { RenderFault } from "../runtime/owner.ts";

/** Hesperia's immutable query snapshot, using the platform's URL parsing and read semantics. */
export interface ReadonlyQueryParams<K extends string = string> extends Iterable<[string, string]> {
  /** Number of key/value entries, including repeated keys. */
  readonly size: number;

  /** First value for a key, or null when absent. */
  get(name: K): string | null;

  /** Every value for a key in query order. */
  getAll(name: K): string[];

  /** Whether a key, optionally with a matching value, occurs. */
  has(name: K, value?: string): boolean;

  /** Iterate keys, retaining repeated entries. */
  keys(): IterableIterator<string>;

  /** Iterate values in query order. */
  values(): IterableIterator<string>;

  /** Iterate key/value entries in query order. */
  entries(): IterableIterator<[string, string]>;

  /** Visit entries with this immutable view as the third argument. */
  forEach(
    callback: (value: string, key: string, view: ReadonlyQueryParams<K>) => void,
    thisArg?: unknown,
  ): void;

  /** Serialize using URLSearchParams's application/x-www-form-urlencoded encoding. */
  toString(): string;
}

const querySnapshots = new WeakMap<object, string>();

const queryApply = Reflect.apply;
const queryExec = RegExp.prototype.exec;
const loneQuerySurrogate = /[\uD800-\uDFFF]/u;
const QuerySearchParams = URLSearchParams;
const queryPrototype = QuerySearchParams.prototype;
const queryDescriptor = Object.getOwnPropertyDescriptor;
const queryDescriptors = Object.getOwnPropertyDescriptors(queryPrototype);
const queryEntries = queryPrototype.entries;
const queryHas = queryPrototype.has;
const queryIteratorNext = (
  queryApply(queryEntries, new URLSearchParams(), []) as IterableIterator<[string, string]>
).next;
const QueryMap = Map;
const queryMapGet = Map.prototype.get;
const queryMapSet = Map.prototype.set;
const QuerySet = Set;
const querySetAdd = Set.prototype.add;
const querySetHas = Set.prototype.has;
const queryCeil = Math.ceil;

function isWellFormedQueryString(value: string): boolean {
  return queryApply(queryExec, loneQuerySurrogate, [value]) === null;
}

/** @internal Read provenance only for immutable query snapshots created by this runtime. */
export function recordedQuerySnapshot(value: unknown): string | undefined {
  return typeof value === "object" && value !== null ? querySnapshots.get(value) : undefined;
}

/** Build an immutable query value without exposing the underlying mutable URLSearchParams. */
export function readonlyQueryParams(search: string): ReadonlyQueryParams {
  const Constructor = URLSearchParams;
  const params = new Constructor(search);
  let exposed =
    Constructor !== QuerySearchParams ||
    queryDescriptor(queryPrototype, "size")?.get !== queryDescriptors.size.get;
  const size = params.size;

  const deny = () => {
    throw new RenderFault(
      "query-readonly",
      "Query parameters change through navigation, not the read-only view",
    );
  };

  let reads = 0;
  let firstValues: Map<string, string> | undefined;
  let remaining: IterableIterator<[string, string]> | undefined;
  let checks = 0;
  let members: Map<string, Set<string>> | undefined;
  let pendingMembers: IterableIterator<[string, string]> | undefined;

  function delegate(
    name: "get" | "has" | "getAll" | "keys" | "values" | "entries" | "forEach" | "toString",
  ): URLSearchParams {
    // A replacement can retain the receiver even if its getter returns the original method.
    if (!exposed && queryDescriptor(queryPrototype, name)?.value !== queryDescriptors[name].value) {
      exposed = true;
      firstValues = undefined;
      remaining = undefined;
      members = undefined;
      pendingMembers = undefined;
      querySnapshots.delete(view);
    }

    return params;
  }

  const view: ReadonlyQueryParams = Object.freeze({
    size,
    get: (name: string) => {
      if (exposed || ++reads <= 32 || size < 32) return delegate("get").get(name);

      if (typeof name !== "string" || !isWellFormedQueryString(name))
        return delegate("get").get(name);

      if (!firstValues) {
        firstValues = new QueryMap<string, string>();
        remaining = queryApply(queryEntries, params, []) as IterableIterator<[string, string]>;
      }

      const known = queryApply(queryMapGet, firstValues, [name]) as string | undefined;

      if (known !== undefined) return known;

      let budget = queryCeil(size / 512);

      while (remaining && budget-- > 0) {
        const entry = queryApply(queryIteratorNext, remaining, []) as IteratorResult<
          [string, string]
        >;

        if (entry.done) {
          remaining = undefined;
          break;
        }

        const key = entry.value[0];
        const value = entry.value[1];

        if (queryApply(queryMapGet, firstValues, [key]) === undefined)
          queryApply(queryMapSet, firstValues, [key, value]);

        if (key === name) return value;
      }

      return remaining ? delegate("get").get(name) : null;
    },
    getAll: (name: string) => delegate("getAll").getAll(name),
    has: (name: string, value?: string) => {
      if (value === undefined) return delegate("has").has(name);

      if (
        exposed ||
        typeof name !== "string" ||
        typeof value !== "string" ||
        !isWellFormedQueryString(name) ||
        !isWellFormedQueryString(value)
      )
        return delegate("has").has(name, value);

      if (!members) {
        if (++checks <= 32) return delegate("has").has(name, value);

        members = new QueryMap<string, Set<string>>();
        pendingMembers = queryApply(queryEntries, params, []) as IterableIterator<[string, string]>;
      }

      const known = queryApply(queryMapGet, members, [name]) as Set<string> | undefined;

      if (known && queryApply(querySetHas, known, [value])) return true;

      // Spread the scan across misses. A hit in the indexed prefix needs no more work.
      let budget = queryCeil((size + 1) / 64);

      while (pendingMembers && budget-- > 0) {
        const entry = queryApply(queryIteratorNext, pendingMembers, []) as IteratorResult<
          [string, string]
        >;

        if (entry.done) {
          pendingMembers = undefined;
          break;
        }

        const key = entry.value[0];
        const item = entry.value[1];
        let values = queryApply(queryMapGet, members, [key]) as Set<string> | undefined;

        if (!values) {
          values = new QuerySet<string>();
          queryApply(queryMapSet, members, [key, values]);
        }

        queryApply(querySetAdd, values, [item]);

        if (key === name && item === value) return true;
      }

      return pendingMembers ? (queryApply(queryHas, params, [name, value]) as boolean) : false;
    },
    keys: () => delegate("keys").keys(),
    values: () => delegate("values").values(),
    entries: () => delegate("entries").entries(),
    [Symbol.iterator]: () => delegate("entries").entries(),

    forEach(
      callback: (value: string, key: string, view: ReadonlyQueryParams) => void,
      thisArg?: unknown,
    ) {
      delegate("forEach").forEach((value, key) => callback.call(thisArg, value, key, view));
    },

    toString: () => delegate("toString").toString(),
    append: deny,
    delete: deny,
    set: deny,
    sort: deny,
  });

  const serialized = view.toString();

  if (!exposed) querySnapshots.set(view, serialized);

  return view;
}

/**
 * Owner-controlled reactive query view; its updater is retained only by the navigation runtime.
 * @param search - Initial platform query string, with or without its leading question mark.
 * Undefined represents requestless generation, which has no live query value.
 * @param signalLifetime - Revokes the view when its route lifetime ends.
 * @param cleaning - Permits reads while the revoked route's owner is running cleanup.
 * @returns A reactive reader and runtime updater. Reads return immutable snapshots;
 * equivalent serialized updates do not publish a new value. In requestless generation,
 * both operations throw a static-query RenderFault without creating a query snapshot.
 */
export function createQueryParams(
  search: string | undefined,
  signalLifetime: AbortSignal,
  cleaning: () => boolean = () => false,
): { readonly read: Accessor<ReadonlyQueryParams>; readonly update: (search: string) => void } {
  if (search === undefined) {
    const unavailable = (): never => {
      throw new RenderFault(
        "static-query",
        "A live query is not available during static generation",
      );
    };

    return { read: unavailable, update: unavailable };
  }

  const source = signal(readonlyQueryParams(search));

  const assertLive = () => {
    if (signalLifetime.aborted && !cleaning())
      throw new RenderFault("disposed", "The query view belongs to a disposed route");
  };

  return {
    read() {
      assertLive();

      return source.get();
    },

    update(next) {
      assertLive();

      if (source.get().toString() !== new URLSearchParams(next).toString())
        source.set(readonlyQueryParams(next));
    },
  };
}
