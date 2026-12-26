import { expect, test } from "bun:test";
import { readonlyQueryParams } from "../../packages/hesperia/src/routing/query.ts";

test("repeated query reads keep the first decoded value for each key in each snapshot", () => {
  const entries = Array.from({ length: 64 }, (_, i) => `a${i}=${i}`).join("&");
  const search = entries + "&a0=later&x+y=%2B&empty=&empty=other&%EF%BF%BD=encoded";
  const { get } = readonlyQueryParams(search);
  const native = new URLSearchParams(search);

  for (let i = 0; i < 128; i++) expect(get(`a${i % 64}`)).toBe(String(i % 64));

  for (let i = 0; i < 16; i++) expect(get("missing")).toBeNull();

  expect(get("a0")).toBe("0");
  expect(get("x y")).toBe("+");
  expect(get("empty")).toBe("");
  expect(get("absent")).toBeNull();
  expect(get("a0")).toBe("0");
  expect(get("empty")).toBe("");
  expect(get("\uD800")).toBe(native.get("\uD800"));
  expect(Reflect.apply(get, undefined, [{ toString: () => "a1" }])).toBe("1");

  const next = readonlyQueryParams("a0=new&" + entries);

  for (let i = 0; i < 64; i++) expect(next.get("a0")).toBe("new");

  expect(get("a0")).toBe("0");
});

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
