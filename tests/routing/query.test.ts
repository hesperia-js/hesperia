import { expect, test } from "bun:test";
import {
  createQueryParams,
  readonlyQueryParams,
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
