import { expect, test } from "bun:test";
import {
  createQueryParams,
  readonlyQueryParams,
  recordedQuerySnapshot,
} from "../../packages/hesperia/src/routing/query.ts";

test("readonly query snapshots retain URL encoding, repeated entries, and destructurable read methods", () => {
  const query = readonlyQueryParams("name=Ana+Mar%C3%ADa&tag=one&tag=two&empty=");
  const { get, getAll, has, keys, values, entries, forEach, toString } = query;

  expect(query.size).toBe(4);

  expect(get("name")).toBe("Ana María");

  expect(get("absent")).toBeNull();

  expect(getAll("tag")).toStrictEqual(["one", "two"]);

  expect(has("tag", "two")).toBe(true);

  expect(has("tag", "missing")).toBe(false);

  expect(has("empty")).toBe(true);

  expect([...keys()]).toStrictEqual(["name", "tag", "tag", "empty"]);

  expect([...values()]).toStrictEqual(["Ana María", "one", "two", ""]);

  expect([...entries()]).toStrictEqual([...query]);

  const observed: string[] = [];
  const receiver = {};

  forEach(function (this: object, value, name, view) {
    expect(this).toBe(receiver);

    expect(view).toBe(query);

    observed.push(`${name}:${value}`);
  }, receiver);

  expect(observed).toStrictEqual(["name:Ana María", "tag:one", "tag:two", "empty:"]);

  expect(toString()).toBe("name=Ana+Mar%C3%ADa&tag=one&tag=two&empty=");

  for (const method of ["append", "delete", "set", "sort"] as const)
    expect(() => Reflect.get(query, method)("tag", "bad")).toThrow("read-only");

  expect(getAll("tag")).toStrictEqual(["one", "two"]);
});

test("requestless static query access fails while live query readers keep native updates", () => {
  const staticQuery = createQueryParams(undefined, new AbortController().signal);

  expect(() => staticQuery.read()).toThrow(
    "A live query is not available during static generation",
  );
  expect(() => staticQuery.update("mode=static")).toThrow(
    "A live query is not available during static generation",
  );

  const liveQuery = createQueryParams("", new AbortController().signal);
  const read = liveQuery.read;

  expect(read().size).toBe(0);

  liveQuery.update("tag=one&tag=two");

  expect(liveQuery.read).toBe(read);
  expect(read().getAll("tag")).toStrictEqual(["one", "two"]);
});

test("repeated query membership follows platform coercion and Unicode semantics", () => {
  const search = "tag=%2B&tag=+&tag=%EF%BF%BD&empty=&%EF%BF%BD=value&emoji=%F0%9F%98%80";
  const { has } = readonlyQueryParams(search);
  const native = new URLSearchParams(search);

  for (let index = 0; index < 32; index++) expect(has("tag", "+")).toBe(true);

  for (const [name, value] of [
    ["tag", "+"],
    ["tag", " "],
    ["tag", ""],
    ["empty", ""],
    ["missing", ""],
    ["tag", "\uD800"],
    ["\uD800", "value"],
    ["\uDC00", "value"],
    ["emoji", "😀"],
    ["emoji", "\uD800x"],
  ])
    expect(has(name!, value!)).toBe(native.has(name!, value!));

  expect(has("empty")).toBe(native.has("empty"));

  const calls: string[] = [];
  const name = { toString: () => (calls.push("name"), "tag") } as unknown as string;
  const value = { toString: () => (calls.push("value"), "+") } as unknown as string;

  const expected = native.has(name, value);

  expect(calls).toStrictEqual(["name", "value"]);
  calls.length = 0;
  expect(has(name, value)).toBe(expected);
  expect(calls).toStrictEqual(["name", "value"]);

  const failure = new Error("query coercion");
  const throwing = {
    toString: () => {
      throw failure;
    },
  } as unknown as string;

  expect(() => native.has(throwing, value)).toThrow(failure);
  expect(() => has(throwing, value)).toThrow(failure);
});

test("query membership delegates the first 32 eligible checks before indexing", () => {
  const { has } = readonlyQueryParams("tag=one&tag=two");
  const original = URLSearchParams.prototype.has;
  let calls = 0;

  URLSearchParams.prototype.has = function (...args: [string, string?]) {
    calls++;
    return Reflect.apply(original, this, args) as boolean;
  };

  try {
    expect(has("tag")).toBe(true);
    expect(has("tag", "\uD800")).toBe(false);

    for (let index = 0; index < 32; index++) expect(has("tag", "two")).toBe(true);

    expect(calls).toBe(34);
    expect(has("tag", "one")).toBe(true);
    expect(has("tag", "missing")).toBe(false);
    expect(calls).toBe(34);
  } finally {
    URLSearchParams.prototype.has = original;
  }
});

test("query membership does not consult the mutable isWellFormed method", () => {
  const { has } = readonlyQueryParams("tag=%EF%BF%BD");
  const descriptor = Object.getOwnPropertyDescriptor(String.prototype, "isWellFormed");

  try {
    Object.defineProperty(String.prototype, "isWellFormed", {
      configurable: true,
      value: () => {
        throw new Error("unexpected prototype call");
      },
    });

    for (let index = 0; index < 34; index++) expect(has("tag", "�")).toBe(true);
    expect(has("tag", "\uD800")).toBe(new URLSearchParams("tag=%EF%BF%BD").has("tag", "\uD800"));
  } finally {
    if (descriptor) Object.defineProperty(String.prototype, "isWellFormed", descriptor);
    else Reflect.deleteProperty(String.prototype, "isWellFormed");
  }
});

test("repeated query getters preserve first values and platform coercion", () => {
  for (const size of [31, 32, 33, 1025]) {
    const search = [
      "tag=",
      "tag=second",
      "=empty-key",
      "%EF%BF%BD=replacement",
      ...Array.from({ length: size - 4 }, (_, index) => "key" + index + "=value" + index),
    ].join("&");
    const native = new URLSearchParams(search);
    const view = readonlyQueryParams(search);

    for (let index = 0; index < 35; index++) {
      expect(view.get("tag")).toBe(native.get("tag"));
      expect(view.has("tag", "second")).toBe(native.has("tag", "second"));
    }

    for (const name of [
      "",
      "tag",
      "key0",
      "key" + (size - 5),
      "missing",
      "\uD800",
      "\uDC00",
      "\uFFFD",
      "\uD83D\uDE00",
    ]) {
      expect(view.get(name)).toBe(native.get(name));
      expect(view.get(name)).toBe(native.get(name));
    }

    for (const value of [null, undefined, Object("tag"), Symbol("tag")]) {
      const name = value as unknown as string;
      let expected: string | null | undefined;
      let error: unknown;

      try {
        expected = native.get(name);
      } catch (caught) {
        error = caught;
      }

      if (error) expect(() => view.get(name)).toThrow();
      else expect(view.get(name)).toBe(expected!);
    }

    const calls: string[] = [];
    const name = {
      [Symbol.toPrimitive](hint: string) {
        calls.push(hint);
        return "tag";
      },
    } as unknown as string;

    expect(view.get(name)).toBe(native.get("tag"));
    expect(calls).toStrictEqual(["string"]);
    const failure = new Error("getter coercion");
    const throwing = {
      toString() {
        throw failure;
      },
    } as unknown as string;

    expect(() => view.get(throwing)).toThrow(failure);
    expect(recordedQuerySnapshot(view)).toBe(native.toString());
    expect(recordedQuerySnapshot({ ...view })).toBeUndefined();
  }
});

test("query getters retain captured UTF-16 checks after prototype changes", () => {
  const view = readonlyQueryParams(
    "tag=%EF%BF%BD&" + Array.from({ length: 32 }, (_, i) => "k" + i + "=v").join("&"),
  );
  const descriptor = Object.getOwnPropertyDescriptor(String.prototype, "charCodeAt")!;
  const wellFormed = Object.getOwnPropertyDescriptor(String.prototype, "isWellFormed");
  const results: (string | null)[] = [];

  try {
    const fail = () => {
      throw new Error("unexpected prototype call");
    };

    Object.defineProperty(String.prototype, "charCodeAt", { configurable: true, value: fail });
    Object.defineProperty(String.prototype, "isWellFormed", { configurable: true, value: fail });
    for (let index = 0; index < 35; index++) results.push(view.get("tag"));
    results.push(view.get("\uD800"));
  } finally {
    Object.defineProperty(String.prototype, "charCodeAt", descriptor);

    if (wellFormed) Object.defineProperty(String.prototype, "isWellFormed", wellFormed);
    else Reflect.deleteProperty(String.prototype, "isWellFormed");
  }

  expect(results.slice(0, 35)).toStrictEqual(Array(35).fill("\uFFFD"));
  expect(results[35]).toBeNull();
});

test("query getter retains its own iterator and map operations", () => {
  const view = readonlyQueryParams(
    ["first=one", "first=two", ...Array.from({ length: 40 }, (_, i) => "k" + i + "=v" + i)].join(
      "&",
    ),
  );

  for (let i = 0; i < 33; i++) view.get("first");
  const iteratorPrototype = Object.getPrototypeOf(new URLSearchParams().entries()) as object;
  const next = Object.getOwnPropertyDescriptor(iteratorPrototype, "next");
  const entries = URLSearchParams.prototype.entries;
  const mapGet = Map.prototype.get;
  const mapSet = Map.prototype.set;
  const results: (string | null)[] = [];

  try {
    const fail = () => {
      throw new Error("unexpected mutable prototype call");
    };

    Object.defineProperty(iteratorPrototype, "next", { configurable: true, ...next, value: fail });
    URLSearchParams.prototype.entries = fail;
    Map.prototype.get = fail;
    Map.prototype.set = fail;
    results.push(view.get("first"), view.get("k2"), view.get("k3"));
  } finally {
    if (next) Object.defineProperty(iteratorPrototype, "next", next);
    else Reflect.deleteProperty(iteratorPrototype, "next");

    URLSearchParams.prototype.entries = entries;
    Map.prototype.get = mapGet;
    Map.prototype.set = mapSet;
  }

  expect(results).toStrictEqual(["one", "v2", "v3"]);
});
