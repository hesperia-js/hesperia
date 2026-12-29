import { expect, test } from "bun:test";
import { resolveAppConfiguration } from "../../packages/hesperia/src/application.ts";
import {
  createDataApplication,
  createDataSecurityPartition,
} from "../../packages/hesperia/src/data/environment.ts";

test("application cache configuration preserves zero and rejects unusable limits", () => {
  expect(resolveAppConfiguration({})).toStrictEqual({ pageCacheSize: 5 });

  expect(resolveAppConfiguration({ pageCacheSize: 0 })).toStrictEqual({ pageCacheSize: 0 });

  expect(resolveAppConfiguration({ pageCacheSize: 12 })).toStrictEqual({ pageCacheSize: 12 });

  class CacheConfiguration {
    readonly pageCacheSize = 12;
  }

  for (const value of [
    new CacheConfiguration(),
    Object.assign(Object.create(null), { pageCacheSize: 12 }),
  ]) {
    expect(resolveAppConfiguration(value)).toStrictEqual({ pageCacheSize: 12 });
  }

  for (const pageCacheSize of [-1, 1.5, NaN, Infinity, 2 ** 53, "5", null, true]) {
    expect(() => resolveAppConfiguration({ pageCacheSize })).toThrow(
      "pageCacheSize must be a nonnegative safe integer",
    );
  }

  expect(() => resolveAppConfiguration({ cachePageSize: 5 })).toThrow(
    "Unknown application setting: cachePageSize",
  );

  for (const value of [null, [], "configuration", undefined]) {
    expect(() => resolveAppConfiguration(value)).toThrow(
      "app.config.ts must default-export a configuration object",
    );
  }
});

test("application configuration accepts a static-cache declaration without invoking accessors", () => {
  const application = createDataApplication();
  const partition = createDataSecurityPartition();
  const staticCache = {
    application,
    security: { kind: "partition" as const, partition },
    scope: { applicationId: "shop", publicationId: "site", partitionId: "public" },
  };
  const resolved = resolveAppConfiguration({ staticCache });

  expect(resolved).toEqual({ pageCacheSize: 5, staticCache });
  expect(resolved.staticCache).not.toBe(staticCache);
  expect(resolved.staticCache?.application).toBe(application);

  if (resolved.staticCache?.security.kind !== "partition")
    throw new Error("The declared partition was not retained");

  expect(resolved.staticCache.security.partition).toBe(partition);

  staticCache.scope.partitionId = "changed";

  expect(resolved.staticCache.scope.partitionId).toBe("public");

  let reads = 0;
  const configuration = Object.defineProperty({}, "staticCache", {
    enumerable: true,
    get() {
      reads += 1;

      return staticCache;
    },
  });

  expect(() => resolveAppConfiguration(configuration)).toThrow(
    "app.config.ts staticCache must be an own data property",
  );
  expect(reads).toBe(0);
});

test("application configuration rejects malformed static-cache declarations", () => {
  const application = createDataApplication();
  const scope = { applicationId: "shop", publicationId: "site", partitionId: "public" };
  const cases: readonly [unknown, string][] = [
    [
      { application: {}, security: { kind: "none" }, scope },
      "staticCache requires a genuine DataApplication",
    ],
    [
      { application, security: { kind: "partition", partition: {} }, scope },
      "staticCache security must explicitly select none or a genuine partition",
    ],
    [
      { application, security: { kind: "none" }, scope: { ...scope, partitionId: "" } },
      "A static-cache association requires nonempty scope identifiers",
    ],
    [
      { application, security: { kind: "none" }, scope: null },
      "staticCache scope options require own data fields",
    ],
    [
      { application, security: { kind: "none" }, scope: { ...scope, extra: true } },
      "staticCache scope options contain an unsupported field or accessor",
    ],
  ];

  for (const [staticCache, message] of cases)
    expect(() => resolveAppConfiguration({ staticCache })).toThrow(message);

  let reads = 0;
  const unsafeScope = Object.defineProperty({ ...scope }, "partitionId", {
    enumerable: true,
    get() {
      reads += 1;

      return "public";
    },
  });

  expect(() =>
    resolveAppConfiguration({
      staticCache: { application, security: { kind: "none" }, scope: unsafeScope },
    }),
  ).toThrow("staticCache scope options contain an unsupported field or accessor");
  expect(reads).toBe(0);
});
