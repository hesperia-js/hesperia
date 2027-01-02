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
    ["emoji", "😀\uDC00"],
    ["\uD800😀", "\uD800\uD800"],
    ["\uD800\uDC00", "\uDBFF\uDFFF"],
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
  const cold = readonlyQueryParams("tag=one&tag=two");
  const ready = readonlyQueryParams("tag=one&tag=two");

  for (const view of [cold, ready]) {
    expect(view.has("tag")).toBe(true);
    expect(view.has("tag", "\uD800")).toBe(false);

    for (let i = 0; i < 31; i++) expect(view.has("tag", "two")).toBe(true);
  }

  expect(ready.has("tag", "two")).toBe(true);

  const marker = new Error("delegated membership");
  const original = URLSearchParams.prototype.has;

  try {
    URLSearchParams.prototype.has = () => {
      throw marker;
    };

    expect(() => cold.has("tag", "two")).toThrow(marker);
    expect(ready.has("tag", "one")).toBe(true);
    expect(ready.has("tag", "missing")).toBe(false);
  } finally {
    URLSearchParams.prototype.has = original;
  }
});

test("query membership preserves duplicate values across a partial scan and its end", () => {
  const middle = Array.from({ length: 1023 }, (_, i) => "k" + i + "=v" + i);
  const search = ["tag=first", ...middle, "tag=last"].join("&");
  const view = readonlyQueryParams(search);
  const empty = readonlyQueryParams("");

  for (let i = 0; i < 32; i++) {
    expect(view.has("tag", "first")).toBe(true);
    expect(empty.has("tag", "")).toBe(false);
  }

  const fail = () => {
    throw new Error("unexpected mutable lookup after membership warmup");
  };

  withQueryPrototypeSlot("has", { configurable: true, value: fail }, () => {
    expect(view.has("tag", "first")).toBe(true);
    expect(view.has("tag", "last")).toBe(true);
    expect(view.has("k1022", "v1022")).toBe(true);
    expect(empty.has("tag", "")).toBe(false);

    for (let i = 0; i < 64; i++) expect(view.has("tag", "other")).toBe(false);

    expect(view.has("tag", "first")).toBe(true);
    expect(view.has("tag", "last")).toBe(true);
    expect(view.has("k1022", "v1022")).toBe(true);
    expect(view.has("k1022", "v1021")).toBe(false);
    expect(view.has("missing", "")).toBe(false);
  });

  expect(view.getAll("tag")).toStrictEqual(["first", "last"]);
  expect(view.toString()).toBe(search);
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

test("query indexes use captured operations after prototype changes", () => {
  const query = readonlyQueryParams(
    "tag=&tag=two&" + Array.from({ length: 40 }, (_, i) => "k" + i + "=v" + i).join("&"),
  );

  for (let i = 0; i < 32; i++) {
    expect(query.get("tag")).toBe("");
    expect(query.has("tag", "two")).toBe(true);
  }

  const size = Object.getOwnPropertyDescriptor(URLSearchParams.prototype, "size")!;
  const forEach = URLSearchParams.prototype.forEach;
  const mapGet = Map.prototype.get;
  const mapSet = Map.prototype.set;
  const setAdd = Set.prototype.add;
  const setHas = Set.prototype.has;
  const ceil = Math.ceil;
  let results: readonly unknown[];

  try {
    const fail = () => {
      throw new Error("unexpected index prototype call");
    };

    Object.defineProperty(URLSearchParams.prototype, "size", { ...size, get: fail });
    URLSearchParams.prototype.forEach = fail;
    Map.prototype.get = fail;
    Map.prototype.set = fail;
    Set.prototype.add = fail;
    Set.prototype.has = fail;
    Math.ceil = fail;
    results = [
      query.has("tag", "two"),
      query.has("tag", "missing"),
      query.get("tag"),
      query.get("k2"),
    ];
  } finally {
    Object.defineProperty(URLSearchParams.prototype, "size", size);
    URLSearchParams.prototype.forEach = forEach;
    Map.prototype.get = mapGet;
    Map.prototype.set = mapSet;
    Set.prototype.add = setAdd;
    Set.prototype.has = setHas;
    Math.ceil = ceil;
  }

  expect(results).toStrictEqual([true, false, "", "v2"]);
});

test("retained query iterators and duplicate entries survive a reactive update", () => {
  const padding = Array.from({ length: 40 }, (_, i) => "k" + i + "=v" + i).join("&");
  const search = "tag=&tag=two&tag=two&" + padding;
  const nextSearch = "tag=new&tag=after&" + padding;
  const lifetime = new AbortController();
  const { read, update } = createQueryParams(search, lifetime.signal);
  const original = read();
  const originalEntries = original.entries();
  const nativeEntries = [...new URLSearchParams(search)];

  for (let i = 0; i < 35; i++) {
    expect(original.get("tag")).toBe("");
    expect(original.has("tag", "two")).toBe(true);
  }

  expect(originalEntries.next().value).toStrictEqual(["tag", ""]);

  const second = originalEntries.next();

  if (second.done) throw new Error("expected the repeated entry");

  expect(second.value).toStrictEqual(["tag", "two"]);
  second.value[1] = "modified tuple";

  const values = original.getAll("tag");

  values[0] = "modified values";
  update(nextSearch);

  const next = read();

  expect(next).not.toBe(original);
  expect([...originalEntries]).toStrictEqual(nativeEntries.slice(2));
  expect([...original]).toStrictEqual(nativeEntries);
  expect(original.getAll("tag")).toStrictEqual(["", "two", "two"]);

  for (let i = 0; i < 35; i++) {
    expect(next.get("tag")).toBe("new");
    expect(next.has("tag", "two")).toBe(false);
  }

  update("?" + nextSearch);

  expect(read()).toBe(next);
  expect(original.get("tag")).toBe("");
  expect(original.has("tag", "two")).toBe(true);

  lifetime.abort();

  expect(() => read()).toThrow("disposed route");
  expect(original.getAll("tag")).toStrictEqual(["", "two", "two"]);
});

test("query getter stops delegating misses after exhausting its captured cursor", () => {
  const search = (size: number) =>
    [
      "tag=",
      "tag=later",
      ...Array.from({ length: size - 3 }, (_, i) => "k" + i + "=value"),
      "tail=last",
    ].join("&");
  const small = readonlyQueryParams(search(31));
  const cold = readonlyQueryParams(search(32));
  const ready = readonlyQueryParams(search(32));
  const last = readonlyQueryParams(search(32));
  const indexed = readonlyQueryParams(search(32));
  const platform = URLSearchParams.prototype;
  const get = platform.get;
  const entries = platform.entries;
  const marker = new Error("delegated getter");

  expect(small.size).toBe(31);
  expect(indexed.size).toBe(32);

  try {
    platform.entries = () => {
      throw new Error("unexpected mutable entries lookup before warming");
    };

    for (let i = 0; i < 31; i++) expect(cold.get("tag")).toBe("");

    for (const view of [small, ready, last, indexed]) {
      for (let i = 0; i < 32; i++) expect(view.get("tag")).toBe("");
    }

    for (const view of [last, indexed]) {
      expect(view.get("tag")).toBe("");

      for (let i = 0; i < 30; i++) expect(view.get("missing")).toBeNull();
    }

    expect(indexed.get("missing")).toBeNull();

    platform.get = () => {
      throw marker;
    };

    expect(() => small.get("tag")).toThrow(marker);
    expect(() => cold.get("tag")).toThrow(marker);
    expect(ready.get("tag")).toBe("");
    expect(() => last.get("missing")).toThrow(marker);

    for (let i = 0; i < 3; i++) {
      expect(indexed.get("missing")).toBeNull();
      expect(indexed.get("another miss")).toBeNull();
      expect(indexed.get("tail")).toBe("last");
      expect(indexed.get("tag")).toBe("");
    }
  } finally {
    platform.get = get;
    platform.entries = entries;
  }

  expect(indexed.getAll("tag")).toStrictEqual(["", "later"]);
});

function indexedQuerySearch(value: string): string {
  const suffix = Array.from({ length: 31 }, (_, i) => "k" + i + "=v" + i);

  return ["tag=" + value, ...suffix].join("&");
}

function withQueryPrototypeSlot(
  name: keyof URLSearchParams,
  replacement: PropertyDescriptor,
  run: () => void,
): void {
  const original = Object.getOwnPropertyDescriptor(URLSearchParams.prototype, name);

  if (!original?.configurable)
    throw new Error("expected a configurable URLSearchParams prototype slot");

  Object.defineProperty(URLSearchParams.prototype, name, replacement);

  try {
    run();
  } finally {
    Object.defineProperty(URLSearchParams.prototype, name, original);
  }
}

test("a warmed exposed snapshot bypasses both indexes after prototype restoration", () => {
  const initialSearch = indexedQuerySearch("before");
  const nextSearch = indexedQuerySearch("next");
  const retainedSearch = indexedQuerySearch("retained");
  const lifetime = new AbortController();
  const query = createQueryParams(initialSearch, lifetime.signal);
  const first = query.read();

  for (let index = 0; index < 33; index++) {
    expect(first.get("tag")).toBe("before");
    expect(first.has("tag", "before")).toBe(true);
  }

  expect(recordedQuerySnapshot(first)).toBe(initialSearch);

  const stockToString = URLSearchParams.prototype.toString;
  const receivers: URLSearchParams[] = [];
  const captureToString = function (this: URLSearchParams): string {
    expect(recordedQuerySnapshot(first)).toBeUndefined();
    receivers.push(this);
    return Reflect.apply(stockToString, this, []) as string;
  };

  withQueryPrototypeSlot(
    "toString",
    { configurable: true, enumerable: true, writable: true, value: captureToString },
    () => expect(first.toString()).toBe(initialSearch),
  );

  const receiver = receivers.at(-1);

  if (!receiver) throw new Error("expected the serializer to retain its receiver");

  query.update(nextSearch);
  const second = query.read();

  for (let index = 0; index < 33; index++) {
    expect(second.get("tag")).toBe("next");
    expect(second.has("tag", "next")).toBe(true);
  }

  receiver.set("tag", "retained");

  expect(first.size).toBe(32);
  expect(first.get("tag")).toBe("retained");
  expect(first.has("tag", "before")).toBe(false);
  expect(first.has("tag", "retained")).toBe(true);
  expect(first.getAll("tag")).toStrictEqual(["retained"]);
  expect(first.toString()).toBe(retainedSearch);
  expect(recordedQuerySnapshot(first)).toBeUndefined();
  expect(recordedQuerySnapshot(second)).toBe(nextSearch);

  const marker = new Error("delegated read");
  const replaced = {
    configurable: true,
    value: () => {
      throw marker;
    },
  };

  withQueryPrototypeSlot("get", replaced, () => {
    expect(second.get("tag")).toBe("next");
    expect(() => first.get("tag")).toThrow(marker);
  });

  withQueryPrototypeSlot("has", replaced, () => {
    expect(second.has("tag", "next")).toBe(true);
    expect(() => first.has("tag", "retained")).toThrow(marker);
  });

  expect(query.read()).toBe(second);
});

test("a cold accessor returning the stock getter still marks its snapshot exposed", () => {
  const initialSearch = indexedQuerySearch("before");
  const changedSearch = indexedQuerySearch("after");
  const view = readonlyQueryParams(initialSearch);
  const stockGet = URLSearchParams.prototype.get;
  const receivers: URLSearchParams[] = [];
  const getter = function (this: URLSearchParams): typeof stockGet {
    receivers.push(this);
    return stockGet;
  };

  withQueryPrototypeSlot("get", { configurable: true, enumerable: true, get: getter }, () =>
    expect(view.get("tag")).toBe("before"),
  );

  const receiver = receivers.at(-1);

  if (!receiver) throw new Error("expected the accessor to retain its receiver");

  for (let i = 0; i < 33; i++) {
    expect(view.get("tag")).toBe("before");
    expect(view.has("tag", "before")).toBe(true);
  }

  receiver.set("tag", "after");

  expect(view.size).toBe(32);
  expect(view.get("tag")).toBe("after");
  expect(view.has("tag", "before")).toBe(false);
  expect(view.has("tag", "after")).toBe(true);
  expect(view.getAll("tag")).toStrictEqual(["after"]);
  expect(view.toString()).toBe(changedSearch);
});

test("exposed delegates allow re-entry and preserve a later thrown error identity", () => {
  const initialSearch = indexedQuerySearch("before");
  const changedSearch = indexedQuerySearch("during");
  const view = readonlyQueryParams(initialSearch);

  for (let index = 0; index < 33; index++) {
    expect(view.get("tag")).toBe("before");
    expect(view.has("tag", "before")).toBe(true);
  }

  expect(view.toString()).toBe(initialSearch);

  const failure = new Error("replacement serializer failure");
  const replacement = function (this: URLSearchParams): never {
    this.set("tag", "during");
    expect(view.get("tag")).toBe("during");
    expect(view.has("tag", "before")).toBe(false);
    expect(view.has("tag", "during")).toBe(true);

    throw failure;
  };

  withQueryPrototypeSlot(
    "toString",
    { configurable: true, writable: true, value: replacement },
    () => {
      let thrown: unknown;

      try {
        view.toString();
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBe(failure);
    },
  );

  expect(view.get("tag")).toBe("during");
  expect(view.getAll("tag")).toStrictEqual(["during"]);
  expect(view.toString()).toBe(changedSearch);
});

test("delegated query reads keep both indexes coherent after receiver mutation", () => {
  const search = indexedQuerySearch("before");
  const delegates: [
    keyof URLSearchParams,
    (view: ReturnType<typeof readonlyQueryParams>) => unknown,
  ][] = [
    ["get", (view) => view.get("missing")],
    ["has", (view) => view.has("tag")],
    ["getAll", (view) => view.getAll("tag")],
    ["keys", (view) => view.keys()],
    ["values", (view) => view.values()],
    ["entries", (view) => view.entries()],
    ["entries", (view) => view[Symbol.iterator]()],
    ["forEach", (view) => view.forEach(() => undefined)],
    ["toString", (view) => view.toString()],
  ];

  for (const [name, invoke] of delegates) {
    const view = readonlyQueryParams(search);

    for (let i = 0; i < 33; i++) {
      view.get("tag");
      view.has("tag", "before");
    }

    const stock = URLSearchParams.prototype[name];

    if (typeof stock !== "function") throw new Error("expected a query method");

    let calls = 0;
    const replacement = function (this: URLSearchParams, ...args: unknown[]): unknown {
      calls++;
      this.set("tag", "after");

      return Reflect.apply(stock, this, args);
    };

    withQueryPrototypeSlot(name, { configurable: true, value: replacement }, () => {
      invoke(view);
    });

    expect(calls).toBe(1);
    expect(view.get("tag")).toBe("after");
    expect(view.has("tag", "after")).toBe(true);
    expect(view.has("tag", "before")).toBe(false);
  }
});

test("a replaced size getter can retain the backing receiver during construction", () => {
  const search = indexedQuerySearch("old");
  const size = Object.getOwnPropertyDescriptor(URLSearchParams.prototype, "size")!.get!;
  const receivers: URLSearchParams[] = [];
  let snapshot: ReturnType<typeof readonlyQueryParams> | undefined;

  withQueryPrototypeSlot(
    "size",
    {
      configurable: true,
      get(this: URLSearchParams) {
        receivers.push(this);

        return Reflect.apply(size, this, []) as number;
      },
    },
    () => {
      snapshot = readonlyQueryParams(search);
    },
  );

  const receiver = receivers.at(-1);

  if (!receiver || !snapshot) throw new Error("the platform size getter did not run");

  for (let i = 0; i < 33; i++) {
    snapshot.get("tag");
    snapshot.has("tag", "old");
  }

  receiver.set("tag", "new");

  expect(snapshot.size).toBe(32);
  expect(snapshot.get("tag")).toBe("new");
  expect(snapshot.has("tag", "old")).toBe(false);
  expect(snapshot.has("tag", "new")).toBe(true);
});

test("a serializer that retains its receiver during construction prevents query provenance", () => {
  const search = indexedQuerySearch("old");
  const serialize = URLSearchParams.prototype.toString;
  const receivers: URLSearchParams[] = [];
  let snapshot: ReturnType<typeof readonlyQueryParams> | undefined;

  withQueryPrototypeSlot(
    "toString",
    {
      configurable: true,
      value(this: URLSearchParams) {
        receivers.push(this);

        return Reflect.apply(serialize, this, []) as string;
      },
    },
    () => {
      snapshot = readonlyQueryParams(search);
    },
  );

  const receiver = receivers.at(-1);

  if (!receiver || !snapshot) throw new Error("expected the recording serializer to run");

  expect(recordedQuerySnapshot(snapshot)).toBeUndefined();

  for (let i = 0; i < 32; i++) {
    snapshot.get("tag");
    snapshot.has("tag", "old");
  }

  expect(snapshot.get("tag")).toBe("old");
  expect(snapshot.has("tag", "old")).toBe(true);

  receiver.set("tag", "new");

  expect(snapshot.get("tag")).toBe("new");
  expect(snapshot.has("tag", "old")).toBe(false);
  expect(snapshot.has("tag", "new")).toBe(true);
});
