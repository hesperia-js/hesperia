import { expect, test } from "bun:test";
import { readonlyQueryParams } from "../../packages/hesperia/src/routing/query.ts";

test("readonly query snapshots retain URL encoding, repeated entries, and destructurable read methods", () => {
  const query = readonlyQueryParams("name=Ana+Mar%C3%ADa&tag=one&tag=two&empty=");
  const { get, getAll, has, keys, values, entries, forEach, toString } = query;

  expect(query.size).toBe(4);

  expect(get("name")).toBe("Ana María");

  expect(get("absent")).toBeNull();

  expect(getAll("tag")).toStrictEqual(["one", "two"]);

  expect(has("tag", "two")).toBe(true);

  expect(has("tag", "missing")).toBe(false);

  const encoded = readonlyQueryParams("tag=%2B&tag=+&tag=%EF%BF%BD&other=two&empty");
  const native = new URLSearchParams(encoded.toString());

  for (let i = 0; i < 64; i++) {
    expect(encoded.has("tag", "+")).toBe(true);
    expect(encoded.has("other", "two")).toBe(true);
  }

  expect(encoded.has("tag", " ")).toBe(true);
  expect(encoded.has("tag", "")).toBe(false);
  expect(encoded.has("tag", "two")).toBe(false);
  expect(encoded.has("other", "+")).toBe(false);
  expect(encoded.has("empty", "")).toBe(true);
  expect(encoded.has("tag", "\uD800")).toBe(native.has("tag", "\uD800"));
  expect(encoded.has("tag", "one")).toBe(false);
  expect(has("tag", "one")).toBe(true);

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
