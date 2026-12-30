import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, dirname, join } from "node:path";
import { scanRoutes, scanRouteFiles, RouteScanError } from "../../packages/compiler/src/scanner.ts";
import {
  matchNativeRequestRoute,
  matchRoute,
  matchNotFound,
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
  expect(matchNativeRequestRoute(manifest, missing)).toBeNull();
  expect(matchNotFound(manifest, missing)!.params).toStrictEqual({ lang: "fr" });

  for (const [path, params] of [
    ["/docs/fr/%6Eews", { lang: "fr" }],
    ["/docs/intro", {}],
    ["/docs//intro", { lang: "" }],
    ["/docs/fr/intro", { lang: "fr" }],
  ] as const) {
    const url = new URL(path, "https://example.test");
    const ordinary = matchRoute(manifest, url)!;
    const native = matchNativeRequestRoute(manifest, url)!;

    expect(ordinary.params).toStrictEqual(params);
    expect(native.params).toStrictEqual(ordinary.params);
    expect(native.leaf.id).toBe(ordinary.leaf.id);
    const chain = ordinary.chain.map((node) => node.id);

    expect(native.chain.map((node) => node.id)).toStrictEqual(chain);
    expect(Object.isFrozen(native.params)).toBe(true);
  }
});

test("native matching does not read an inherited negative index for an empty path", async () => {
  const root = await files(["[[lang]]/intro/+page.tsx"]);
  const manifest = await scanRoutes(root);

  const positive = matchNativeRequestRoute(manifest, new URL("https://example.test/fr/intro"))!;

  expect(positive.params).toStrictEqual({ lang: "fr" });

  const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, "-1");
  let reads = 0;
  let result: ReturnType<typeof matchNativeRequestRoute>;

  try {
    Object.defineProperty(Array.prototype, "-1", {
      configurable: true,
      get() {
        reads++;
        throw new Error("Unexpected inherited negative index");
      },
    });

    result = matchNativeRequestRoute(manifest, new URL("https://example.test/"));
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
  expect(
    matchNativeRequestRoute(manifest, new URL("https://example.test/docs/%E0%A4/intro")),
  ).toBeNull();

  expect(matchRoute(manifest, new URL("https://example.test/docs//intro"))!.params).toStrictEqual({
    lang: "",
  });

  expect(matchRoute(manifest, new URL("https://example.test/required"))).toBeNull();
  expect(matchNativeRequestRoute(manifest, new URL("https://example.test/required"))).toBeNull();

  expect(
    matchRoute(manifest, new URL("https://example.test/required/a%2Fb/c"))!.params,
  ).toStrictEqual({ parts: ["a/b", "c"] });

  const optionalAbsent = matchRoute(manifest, new URL("https://example.test/optional"))!;

  expect(optionalAbsent.params).toStrictEqual({});

  expect(optionalAbsent.params.parts).toBeUndefined();
  const nativeAbsent = matchNativeRequestRoute(manifest, new URL("https://example.test/optional"))!;

  expect(nativeAbsent.params).toStrictEqual(optionalAbsent.params);
  expect(nativeAbsent.params.parts).toBeUndefined();

  const optionalPresent = matchRoute(manifest, new URL("https://example.test/optional/a%2Fb/c"))!;

  expect(optionalPresent.params).toStrictEqual({ parts: ["a/b", "c"] });

  expect(Object.isFrozen(optionalPresent.params.parts)).toBe(true);
  const nativeRequired = matchNativeRequestRoute(
    manifest,
    new URL("https://example.test/required/a%2Fb/c"),
  )!;
  const nativeOptional = matchNativeRequestRoute(
    manifest,
    new URL("https://example.test/optional/a%2Fb/c"),
  )!;

  expect(nativeRequired.params).toStrictEqual({ parts: ["a/b", "c"] });
  expect(nativeOptional.params).toStrictEqual(optionalPresent.params);
  expect(Object.isFrozen(nativeRequired.params.parts)).toBe(true);
  expect(Object.isFrozen(nativeOptional.params.parts)).toBe(true);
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
  ]);

  for (const url of [
    "https://example.test/files/a%2Fb/edit/edit",
    "https://example.test/reports/team%2Fone/2026/%73how/42",
    "https://example.test/logs/by/show/3",
    "https://example.test/logs/a/by/mon/show/3",
    "https://example.test/reports/show/42",
    "https://example.test/files/%E0%A4/edit/42",
    "https://example.test/reports//show/42",
  ]) {
    const ordinary = matchRoute(manifest, new URL(url));
    const native = matchNativeRequestRoute(manifest, new URL(url));

    expect(native?.leaf.id ?? null).toBe(ordinary?.leaf.id ?? null);
    expect(native?.params ?? null).toStrictEqual(ordinary?.params ?? null);
  }

  const page = matchRoute(manifest, new URL("https://example.test/files/a%2Fb/edit/edit"))!;

  expect(page.params).toStrictEqual({ parts: ["a/b"], id: "edit" });
  expect(Object.isFrozen(page.params.parts)).toBe(true);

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
});

test("terminal rest matching does not read an inherited pattern index", () => {
  const root = resolve("routes");
  const middle = Array(62).fill("a").join("/");
  const manifest = scanRouteFiles(root, [resolve(root, `guard/${middle}/[...parts]/+page.tsx`)]);
  const segments = manifest.routes[0]!.segments;
  const url = new URL(`https://example.test/guard/${middle}/last`);
  const previous = Object.getOwnPropertyDescriptor(Array.prototype, "64");
  let ordinary: ReturnType<typeof matchRoute>;
  let native: ReturnType<typeof matchNativeRequestRoute>;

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
    native = matchNativeRequestRoute(manifest, url);
  } finally {
    if (previous) Object.defineProperty(Array.prototype, "64", previous);
    else Reflect.deleteProperty(Array.prototype, "64");
  }

  expect(ordinary?.params).toStrictEqual({ parts: ["last"] });
  expect(native?.params).toStrictEqual(ordinary?.params);
});

test("native rest matching ignores inherited indices beyond the decoded path", () => {
  const root = resolve("routes");
  const manifest = scanRouteFiles(root, [
    resolve(root, "guard/[[...parts]]/edit/[[tail]]/+page.tsx"),
  ]);
  const url = new URL("https://example.test/guard/" + Array(63).fill("a").join("/"));
  const probe: string[] = [];

  probe.length = 64;
  let observed: string | undefined;
  const key = "64";
  const previous = Object.getOwnPropertyDescriptor(Array.prototype, key);
  let reads = 0;
  let result: ReturnType<typeof matchNativeRequestRoute>;

  try {
    Object.defineProperty(Array.prototype, key, {
      configurable: true,
      get() {
        reads++;
        return "edit";
      },
    });
    observed = probe[64];
    reads = 0;
    result = matchNativeRequestRoute(manifest, url);
  } finally {
    if (previous) Object.defineProperty(Array.prototype, key, previous);
    else Reflect.deleteProperty(Array.prototype, key);
  }

  expect(result).toBeNull();
  expect(observed).toBe("edit");
  expect(reads).toBe(0);
});

test("ordinary not-found rest retains inherited prefix lookup behavior", () => {
  const root = resolve("routes");
  const manifest = scanRouteFiles(root, [resolve(root, "guard/[[...parts]]/edit/+not-found.tsx")]);
  const url = new URL("https://example.test/guard/" + Array(63).fill("a").join("/"));
  const previous = Object.getOwnPropertyDescriptor(Array.prototype, "64");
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
  }

  expect(reads).toBe(1);
  expect(result?.params.parts).toStrictEqual(Array(63).fill("a"));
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

const _guardTypeProbe: Route.Guard<"/users/[[...parts]]/[id]/[[lang]]"> = ({ params }) => {
  const parts: readonly string[] | undefined = params.parts;
  const id: string = params.id;
  const lang: string | undefined = params.lang;

  return Boolean(parts || id || lang);
};
