import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, dirname, join } from "node:path";
import { scanRoutes, scanRouteFiles, RouteScanError } from "../../packages/compiler/src/scanner.ts";
import {
  matchRoute,
  matchNotFound,
  type RouteNode,
} from "../../packages/hesperia/src/routing/manifest.ts";
import type { Route } from "../../packages/hesperia/src/routing/index.ts";

const temporary: string[] = [];

afterEach(async () => {
  for (const directory of temporary.splice(0)) {
    if (!resolve(directory).startsWith(resolve(tmpdir(), "hesperia-routing-")))
      throw new Error("Unexpected temporary routing directory");

    await rm(directory, { recursive: true, force: true });
  }
});

async function files(names: readonly string[]): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "hesperia-routing-"));

  temporary.push(root);

  for (const name of names) {
    const path = resolve(root, name);

    await mkdir(dirname(path), { recursive: true });

    await writeFile(path, "throw new Error('Route scanning must never execute a module');\n");
  }

  return root;
}

test("filesystem conventions preserve grouped ancestry, boundaries, and deterministic parameter precedence", async () => {
  const names = [
    "+layout.tsx",
    "+not-found.tsx",
    "+loading.tsx",
    "+error.tsx",
    "+route.ts",
    "(site)/users/+layout.tsx",
    "(site)/users/new/+page.tsx",
    "(site)/users/[id]/+page.tsx",
    "(site)/users/[[optional]]/+page.tsx",
    "(site)/users/[...rest]/+page.tsx",
    "_private/+page.tsx",
    "(site)/users/+not-found.tsx",
  ];
  const root = await files(names);
  const manifest = await scanRoutes(root);

  expect(manifest.routes.map((route) => route.pattern)).toStrictEqual([
    "/users/new",
    "/users/[id]",
    "/users/[[optional]]",
    "/users/[...rest]",
  ]);

  expect(manifest).toStrictEqual(
    scanRouteFiles(root, names.map((name) => resolve(root, name)).reverse()),
  );

  const matched = matchRoute(manifest, new URL("https://example.test/users/a%20b"))!;

  expect(matched.params).toStrictEqual({ id: "a b" });

  expect(matched.chain.map((node) => node.id)).toStrictEqual([
    "/",
    "/(site)",
    "/(site)/users",
    "/(site)/users/[id]",
  ]);

  expect(matched.chain[0]!.files.route).toBe(resolve(root, "+route.ts"));

  expect(matchRoute(manifest, new URL("https://example.test/users"))!.params).toStrictEqual({});

  expect(matchRoute(manifest, new URL("https://example.test/users/a/b"))!.params).toStrictEqual({
    rest: ["a", "b"],
  });

  expect(matchNotFound(manifest, new URL("https://example.test/users/missing/more"))!.leaf.id).toBe(
    "/(site)/users",
  );
});

test("real group collisions and renamed parameter siblings reject both paths", async () => {
  const grouped = await files(["(first)/same/+page.tsx", "(second)/same/+page.tsx"]);

  await expect(scanRoutes(grouped)).rejects.toMatchObject({
    name: "RouteScanError",
    paths: [
      resolve(grouped, "(first)/same/+page.tsx"),
      resolve(grouped, "(second)/same/+page.tsx"),
    ],
  });

  const params = await files(["users/[id]/+page.tsx", "users/[name]/+page.tsx"]);

  await expect(scanRoutes(params)).rejects.toMatchObject({
    name: "RouteScanError",
    paths: [resolve(params, "users/[id]"), resolve(params, "users/[name]")],
  });

  const optionalRest = await files(["files/[[...parts]]/+page.tsx", "files/[[...rest]]/+page.tsx"]);

  await expect(scanRoutes(optionalRest)).rejects.toMatchObject({
    name: "RouteScanError",
    paths: [
      resolve(optionalRest, "files/[[...parts]]"),
      resolve(optionalRest, "files/[[...rest]]"),
    ],
  });

  const separated = await files(["(one)/[id]/+page.tsx", "(two)/[name]/+page.tsx"]);

  await expect(scanRoutes(separated)).rejects.toBeInstanceOf(RouteScanError);
});

test("optional captures require the page suffix but not-found boundaries can match a prefix", async () => {
  const root = await files([
    "docs/[[lang]]/[[section]]/intro/+page.tsx",
    "docs/[[lang]]/[[section]]/intro/+not-found.tsx",
    "docs/[[lang]]/[[section]]/news/+page.tsx",
  ]);
  const manifest = await scanRoutes(root);
  const missing = new URL("https://example.test/docs/fr/intro/missing");

  expect(matchRoute(manifest, missing)).toBeNull();
  expect(matchNotFound(manifest, missing)!.params).toStrictEqual({ lang: "fr" });

  for (const [path, params] of [
    ["/docs/fr/%6Eews", { lang: "fr" }],
    ["/docs/intro", {}],
    ["/docs//intro", { lang: "" }],
    ["/docs/fr/intro", { lang: "fr" }],
  ] as const) {
    const url = new URL(path, "https://example.test");
    const ordinary = matchRoute(manifest, url)!;

    expect(ordinary.params).toStrictEqual(params);
    expect(Object.isFrozen(ordinary.params)).toBe(true);
  }
});

test("ordinary matching does not read an inherited negative index for an empty path", async () => {
  const root = await files(["[[lang]]/intro/+page.tsx"]);
  const manifest = await scanRoutes(root);

  const positive = matchRoute(manifest, new URL("https://example.test/fr/intro"))!;

  expect(positive.params).toStrictEqual({ lang: "fr" });

  const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, "-1");
  let reads = 0;
  let result: ReturnType<typeof matchRoute>;

  try {
    Object.defineProperty(Array.prototype, "-1", {
      configurable: true,
      get() {
        reads++;
        throw new Error("Unexpected inherited negative index");
      },
    });

    result = matchRoute(manifest, new URL("https://example.test/"));
  } finally {
    if (descriptor) Object.defineProperty(Array.prototype, "-1", descriptor);
    else Reflect.deleteProperty(Array.prototype, "-1");
  }

  expect(result).toBeNull();
  expect(reads).toBe(0);
});

test("optional and rest matching backtrack without treating empty internal path segments as absent", async () => {
  const root = await files([
    "docs/[[lang]]/intro/+page.tsx",
    "files/[...parts]/edit/+page.tsx",
    "optional/[[...parts]]/+page.tsx",
    "required/[...parts]/+page.tsx",
  ]);
  const manifest = await scanRoutes(root);

  expect(matchRoute(manifest, new URL("https://example.test/docs/intro"))!.params).toStrictEqual(
    {},
  );

  expect(matchRoute(manifest, new URL("https://example.test/docs/fr/intro"))!.params).toStrictEqual(
    { lang: "fr" },
  );

  expect(
    matchRoute(manifest, new URL("https://example.test/files/a/b/edit"))!.params,
  ).toStrictEqual({ parts: ["a", "b"] });

  expect(matchRoute(manifest, new URL("https://example.test/docs/%E0%A4/intro"))).toBeNull();

  expect(matchRoute(manifest, new URL("https://example.test/docs//intro"))!.params).toStrictEqual({
    lang: "",
  });

  expect(matchRoute(manifest, new URL("https://example.test/required"))).toBeNull();

  expect(
    matchRoute(manifest, new URL("https://example.test/required/a%2Fb/c"))!.params,
  ).toStrictEqual({ parts: ["a/b", "c"] });

  const optionalAbsent = matchRoute(manifest, new URL("https://example.test/optional"))!;

  expect(optionalAbsent.params).toStrictEqual({});

  expect(optionalAbsent.params.parts).toBeUndefined();

  const optionalPresent = matchRoute(manifest, new URL("https://example.test/optional/a%2Fb/c"))!;

  expect(optionalPresent.params).toStrictEqual({ parts: ["a/b", "c"] });

  expect(Object.isFrozen(optionalPresent.params.parts)).toBe(true);
});

test("required rest precedes optional rest and both support static suffixes", async () => {
  const root = await files([
    "catch/[...parts]/edit/+page.tsx",
    "catch/[[...parts]]/edit/+page.tsx",
    "suffix/[...parts]/edit/+page.tsx",
    "optional-suffix/[[...parts]]/edit/+page.tsx",
  ]);
  const manifest = await scanRoutes(root);

  expect(manifest.routes.map((route) => route.pattern)).toStrictEqual([
    "/catch/[...parts]/edit",
    "/suffix/[...parts]/edit",
    "/catch/[[...parts]]/edit",
    "/optional-suffix/[[...parts]]/edit",
  ]);

  expect(manifest.routes[2]!.segments[1]!.kind).toBe("optional-rest");

  expect(matchRoute(manifest, new URL("https://example.test/catch/a/edit"))!.leaf.pattern).toBe(
    "/catch/[...parts]/edit",
  );

  expect(matchRoute(manifest, new URL("https://example.test/catch/edit"))!.leaf.pattern).toBe(
    "/catch/[[...parts]]/edit",
  );

  expect(matchRoute(manifest, new URL("https://example.test/suffix/edit"))).toBeNull();

  expect(
    matchRoute(manifest, new URL("https://example.test/suffix/a/b/edit"))!.params,
  ).toStrictEqual({ parts: ["a", "b"] });

  expect(
    matchRoute(manifest, new URL("https://example.test/optional-suffix/edit"))!.params,
  ).toStrictEqual({});
});

test("rest captures preserve decoded segments and greedy prefix matches", () => {
  const root = resolve("routes");
  const manifest = scanRouteFiles(root, [
    resolve(root, "files/[...parts]/edit/[id]/+page.tsx"),
    resolve(root, "files/[[...parts]]/edit/+not-found.tsx"),
    resolve(root, "reports/[...parts]/[[period]]/show/[id]/+page.tsx"),
    resolve(root, "logs/[[...parts]]/by/[[day]]/show/[id]/+page.tsx"),
    resolve(root, "x/[...parts]/edit/[[lang]]/+page.tsx"),
  ]);

  const page = matchRoute(manifest, new URL("https://example.test/files/a%2Fb/edit/edit"))!;

  expect(page.params).toStrictEqual({ parts: ["a/b"], id: "edit" });
  expect(Object.isFrozen(page.params.parts)).toBe(true);

  expect(
    matchRoute(manifest, new URL("https://example.test/files/a/edit/42"))!.params,
  ).toStrictEqual({ parts: ["a"], id: "42" });
  expect(matchRoute(manifest, new URL("https://example.test/files"))).toBeNull();
  expect(matchRoute(manifest, new URL("https://example.test/files/a/view/42"))).toBeNull();

  expect(matchRoute(manifest, new URL("https://example.test/x/a/edit"))!.params).toStrictEqual({
    parts: ["a"],
  });
  expect(matchRoute(manifest, new URL("https://example.test/x/a"))).toBeNull();

  const fallback = matchNotFound(
    manifest,
    new URL("https://example.test/files/a%2Fb/edit/edit/extra/tail"),
  )!;

  expect(fallback.params).toStrictEqual({ parts: ["a/b", "edit"] });
  expect(Object.isFrozen(fallback.params.parts)).toBe(true);
  expect(matchNotFound(manifest, new URL("https://example.test/files/edit"))!.params).toStrictEqual(
    {},
  );
  expect(matchNotFound(manifest, new URL("https://example.test/files/archive"))).toBeNull();
  expect(matchRoute(manifest, new URL("https://example.test/reports/show/42"))).toBeNull();
  expect(
    matchRoute(manifest, new URL("https://example.test/reports/team%2Fone/2026/%73how/42"))!.params,
  ).toStrictEqual({ parts: ["team/one", "2026"], id: "42" });
  expect(
    matchRoute(manifest, new URL("https://example.test/logs/by/show/3"))!.params,
  ).toStrictEqual({
    id: "3",
  });
  expect(
    matchRoute(manifest, new URL("https://example.test/logs/a/by/mon/show/3"))!.params,
  ).toStrictEqual({ parts: ["a"], day: "mon", id: "3" });
  expect(matchRoute(manifest, new URL("https://example.test/files/%E0%A4/edit/42"))).toBeNull();
  expect(
    matchRoute(manifest, new URL("https://example.test/reports//show/42"))!.params,
  ).toStrictEqual({ parts: [""], id: "42" });
});

test("terminal rest matching does not read an inherited pattern index", () => {
  const root = resolve("routes");
  const middle = Array(62).fill("a").join("/");
  const manifest = scanRouteFiles(root, [resolve(root, `guard/${middle}/[...parts]/+page.tsx`)]);
  const segments = manifest.routes[0]!.segments;
  const url = new URL(`https://example.test/guard/${middle}/last`);
  const previous = Object.getOwnPropertyDescriptor(Array.prototype, "64");
  const previousLength = Array.prototype.length;
  let ordinary: ReturnType<typeof matchRoute>;

  try {
    Object.defineProperty(Array.prototype, "64", {
      configurable: true,
      get() {
        if (Object.is(this, segments)) throw new Error("Unexpected inherited pattern index");
        return undefined;
      },
      set(value: unknown) {
        Object.defineProperty(this, "64", { value, writable: true, configurable: true });
      },
    });

    ordinary = matchRoute(manifest, url);
  } finally {
    if (previous) Object.defineProperty(Array.prototype, "64", previous);
    else Reflect.deleteProperty(Array.prototype, "64");

    Array.prototype.length = previousLength;
  }

  expect(ordinary?.params).toStrictEqual({ parts: ["last"] });

  expect(Object.getOwnPropertyDescriptor(Array.prototype, "64")).toStrictEqual(previous);
  expect(Array.prototype.length).toBe(previousLength);
});

test("ordinary not-found rest retains inherited prefix lookup behavior", () => {
  const root = resolve("routes");
  const manifest = scanRouteFiles(root, [resolve(root, "guard/[[...parts]]/edit/+not-found.tsx")]);
  const url = new URL("https://example.test/guard/" + Array(63).fill("a").join("/"));
  const previous = Object.getOwnPropertyDescriptor(Array.prototype, "64");
  const previousLength = Array.prototype.length;
  let reads = 0;
  let result: ReturnType<typeof matchNotFound>;

  try {
    Object.defineProperty(Array.prototype, "64", {
      configurable: true,
      get() {
        reads++;
        return reads === 1 ? "edit" : "other";
      },
    });

    result = matchNotFound(manifest, url);
  } finally {
    if (previous) Object.defineProperty(Array.prototype, "64", previous);
    else Reflect.deleteProperty(Array.prototype, "64");

    Array.prototype.length = previousLength;
  }

  expect(reads).toBe(1);
  expect(result?.params.parts).toStrictEqual(Array(63).fill("a"));

  expect(Object.getOwnPropertyDescriptor(Array.prototype, "64")).toStrictEqual(previous);
  expect(Array.prototype.length).toBe(previousLength);
});

test("repeated parameter names, invalid segments, and paths outside the source root fail closed", async () => {
  const root = await files(["users/[id]/posts/[id]/+page.tsx"]);

  await expect(scanRoutes(root)).rejects.toThrow("Repeated route parameter");

  expect(() => scanRouteFiles(root, [resolve(root, "../outside/+page.tsx")])).toThrow(
    "outside its root",
  );

  expect(() => scanRouteFiles(root, [resolve(root, "users/[broken/+page.tsx")])).toThrow(
    "Invalid route segment",
  );

  expect(() => scanRouteFiles(root, [resolve(root, "users/[[...name]]/+page.tsx")])).not.toThrow();

  expect(() => scanRouteFiles(root, [resolve(root, "users/[[...name]]]/+page.tsx")])).toThrow(
    "Invalid route segment",
  );
});

function ancestryNode(
  id: string,
  segments: readonly string[],
  children: readonly RouteNode[] = [],
): RouteNode {
  return {
    id,
    pattern: `/${segments.join("/")}`,
    segments: segments.map((value) => ({ kind: "static", value })),
    files: {},
    children,
  };
}

test("shared nodes retain their latest visit and descendants keep their original path", () => {
  for (const match of [matchRoute, matchNotFound]) {
    let side: "left" | "right" = "left";
    const reads: string[] = [];
    const leaf = { ...ancestryNode("/leaf", ["shared", "leaf"]), files: { notFound: "leaf" } };
    const shared: RouteNode = {
      ...ancestryNode("/shared", ["shared"]),
      files: { notFound: "shared" },
      get children() {
        reads.push(side);
        return side === "left" ? [leaf] : [];
      },
    };
    const left: RouteNode = {
      ...ancestryNode("/left", []),
      get children() {
        side = "left";
        return [shared];
      },
    };
    const right: RouteNode = {
      ...ancestryNode("/right", []),
      get children() {
        side = "right";
        return [shared];
      },
    };
    const root = ancestryNode("/", [], [left, right]);
    const manifest = { root, routes: [leaf, shared] };
    const suffix = match === matchNotFound ? "/missing" : "";
    const selected = match(manifest, new URL(`https://example.test/shared/leaf${suffix}`))!;

    expect(selected.leaf).toBe(leaf);
    expect(selected.chain).toStrictEqual([root, left, shared, leaf]);
    expect(selected.chain[1]).toBe(left);
    expect(reads).toStrictEqual(["left", "right"]);

    const selectedShared = match(manifest, new URL(`https://example.test/shared${suffix}`))!;

    expect(selectedShared.leaf).toBe(shared);
    expect(selectedShared.chain).toStrictEqual([root, right, shared]);
    expect(selectedShared.chain[1]).toBe(right);
    expect(selected.chain[1]).toBe(left);
    expect(reads).toStrictEqual(["left", "right", "left", "right"]);
  }
});

test("malformed paths are rejected before reading the manifest", () => {
  const leaf = { ...ancestryNode("/page", ["page"]), files: { notFound: "page" } };
  let visits = 0;
  const root: RouteNode = {
    ...ancestryNode("/", []),
    get children() {
      visits++;
      return [leaf];
    },
  };
  const manifest = { root, routes: [leaf] };

  for (const match of [matchRoute, matchNotFound]) {
    visits = 0;

    expect(match(manifest, new URL("https://example.test/%E0%A4"))).toBeNull();
    expect(visits).toBe(0);
    expect(match(manifest, new URL("https://example.test/page"))?.leaf).toBe(leaf);
    expect(visits).toBe(1);
  }
});

test("missing ancestry stays absent and later edits preserve the selected chain", () => {
  const leaf = ancestryNode("/page", ["page"]);
  const children = [leaf];
  const root = ancestryNode("/", [], children);
  const manifest = { root, routes: [leaf] };
  const url = new URL("https://example.test/page");
  const selected = matchRoute(manifest, url)!;

  children.length = 0;

  expect(selected.chain).toStrictEqual([root, leaf]);
  expect(selected.chain[1]).toBe(leaf);
  expect(Object.isFrozen(selected.chain)).toBe(true);

  const detached = matchRoute(manifest, url)!;

  expect(detached.leaf).toBe(leaf);
  expect(detached.chain).toBeUndefined();
});

test("page and fallback matches freeze the selected grouped ancestry", () => {
  const root = resolve("routes");
  const manifest = scanRouteFiles(
    root,
    [
      "+not-found.tsx",
      "(shop)/products/+not-found.tsx",
      "(shop)/products/[id]/+page.tsx",
      "(shop)/products/new/+page.tsx",
      "support/about/+page.tsx",
    ].map((file) => resolve(root, file)),
  );
  const group = manifest.root.children[0]!;
  const products = group.children[0]!;
  const page = matchRoute(manifest, new URL("https://example.test/products/new"))!;

  expect(page.leaf).toBe(manifest.routes[0]!);
  expect(page.chain).toStrictEqual([manifest.root, group, products, page.leaf]);
  expect(page.chain[2]).toBe(products);
  expect(Object.getOwnPropertyDescriptor(page.chain, "2")).toStrictEqual({
    value: products,
    enumerable: true,
    writable: false,
    configurable: false,
  });

  const missing = new URL("https://example.test/products/new/extra");

  expect(matchRoute(manifest, missing)).toBeNull();

  const fallback = matchNotFound(manifest, missing)!;

  expect(fallback.leaf).toBe(products);
  expect(fallback.chain).toStrictEqual([manifest.root, group, products]);

  for (const match of [page, fallback]) {
    expect(Object.isFrozen(match)).toBe(true);
    expect(Object.isFrozen(match.chain)).toBe(true);
    expect(Object.isFrozen(match.params)).toBe(true);
  }
});

test("ancestry traversal does not read unrelated page segment getters", () => {
  const leaf = ancestryNode("/page", ["page"]);
  let childReads = 0;
  let segmentReads = 0;
  const unrelated: RouteNode = {
    ...ancestryNode("/other", ["other"]),
    get segments() {
      segmentReads++;
      return [];
    },
  };
  const root: RouteNode = {
    ...ancestryNode("/", []),
    get children() {
      childReads++;
      return [leaf, unrelated];
    },
  };
  const manifest = { root, routes: [leaf, unrelated] };
  const selected = matchRoute(manifest, new URL("https://example.test/page"))!;

  expect(selected.leaf).toBe(leaf);
  expect(selected.chain).toStrictEqual([root, leaf]);
  expect(childReads).toBe(1);
  expect(segmentReads).toBe(0);
});

test("ordinary ancestry ignores inherited accessor descriptor fields", () => {
  const leaf = ancestryNode("/page", ["page"]);
  const root = ancestryNode("/", [], [leaf]);
  const manifest = { root, routes: [leaf] };
  const url = new URL("https://example.test/page");
  const prototype = Object.prototype;
  const inheritedField = { __proto__: null, configurable: true, value: () => undefined };

  for (const key of ["get", "set"]) {
    const previous = Object.getOwnPropertyDescriptor(prototype, key);
    const restore = previous && { __proto__: null, ...previous };
    let rejectedDataDescriptor = false;
    let result: ReturnType<typeof matchRoute>;

    try {
      Object.defineProperty(prototype, key, inheritedField);

      try {
        Object.defineProperty([], "0", { value: leaf, writable: true });
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;

        rejectedDataDescriptor = true;
      }

      result = matchRoute(manifest, url);
    } finally {
      if (restore) Object.defineProperty(prototype, key, restore);
      else Reflect.deleteProperty(prototype, key);
    }

    expect(rejectedDataDescriptor).toBe(true);
    expect(Object.getOwnPropertyDescriptor(prototype, key)).toStrictEqual(previous);
    expect(result?.leaf).toBe(leaf);
    expect(result?.chain).toStrictEqual([root, leaf]);
    expect(Object.getOwnPropertyDescriptor(result!.chain, "1")).toStrictEqual({
      value: leaf,
      enumerable: true,
      writable: false,
      configurable: false,
    });
    expect(Object.isFrozen(result!.chain)).toBe(true);
  }
});

test("ordinary plain-object catalogs preserve page and fallback outcomes", () => {
  const literal = ancestryNode("/literal", ["catalog", "new"]);
  const item: RouteNode = {
    ...ancestryNode("/item", ["catalog"]),
    segments: [
      { kind: "static", value: "catalog" },
      { kind: "param", value: "id" },
    ],
  };
  const section = {
    ...ancestryNode("/section", ["catalog"], [literal, item]),
    files: { notFound: "section" },
  };
  const group = ancestryNode("/group", [], [section]);
  const root = { ...ancestryNode("/", [], [group]), files: { notFound: "root" } };
  const manifest = { root, routes: [literal, item] };

  expect(matchRoute(manifest, new URL("https://example.test/catalog/new"))).toStrictEqual({
    leaf: literal,
    chain: [root, group, section, literal],
    params: {},
  });
  expect(matchRoute(manifest, new URL("https://example.test/catalog/a%2Fb"))).toStrictEqual({
    leaf: item,
    chain: [root, group, section, item],
    params: { id: "a/b" },
  });

  const miss = new URL("https://example.test/catalog/new/extra");

  expect(matchRoute(manifest, miss)).toBeNull();
  expect(matchNotFound(manifest, miss)).toStrictEqual({
    leaf: section,
    chain: [root, group, section],
    params: {},
  });
  expect(matchNotFound(manifest, new URL("https://example.test/elsewhere"))).toStrictEqual({
    leaf: root,
    chain: [root],
    params: {},
  });
});

const _guardTypeProbe: Route.Guard<"/users/[[...parts]]/[id]/[[lang]]"> = ({ params }) => {
  const parts: readonly string[] | undefined = params.parts;
  const id: string = params.id;
  const lang: string | undefined = params.lang;

  return Boolean(parts || id || lang);
};
