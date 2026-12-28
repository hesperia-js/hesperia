import { expect, test } from "bun:test";
import type { Route, RouteManifest, RouteNode } from "../../packages/hesperia/src/routing/index.ts";
import {
  restoreStaticSelectedRowV1,
  selectStaticRequestV1,
  selectStaticTargetV1,
  type StaticSelectionPagePlanV1,
  type StaticSelectionConfiguredScopeV3,
} from "../../packages/hosting/src/static-selection.ts";
import {
  canonicalStaticVariantIdentityTextV2,
  canonicalStaticVariantIdentityTextV3,
} from "../../packages/hosting/src/static-identity.ts";

const leaf: RouteNode = {
  id: "items/[id]",
  pattern: "/items/[id]",
  segments: [
    { kind: "static", value: "items" },
    { kind: "param", value: "id" },
  ],
  files: { page: "/src/routes/items/[id]/+page.ts" },
  children: [],
};

const manifest: RouteManifest = {
  root: { id: "", pattern: "/", segments: [], files: {}, children: [leaf] },
  routes: [leaf],
};

const renderTarget = Object.freeze({
  producer: "ssg" as const,
  activation: "none" as const,
  delivery: "complete" as const,
  hydrationMismatch: "client-remount" as const,
});

const scope: StaticSelectionConfiguredScopeV3 = {
  kind: "configured",
  scopeKey: "selection-scope",
  configuration: {
    applicationId: "selection-app",
    publicationId: "selection-publication",
    partitionId: "selection-partition",
    publicationRevision: "revision-1",
  },
  partition: { partitionId: "selection-partition" },
};

async function routeTreeIdentity(manifest: RouteManifest): Promise<string> {
  const serialized = JSON.stringify(manifest);

  if (serialized === undefined) throw new TypeError("Expected a serializable route manifest");

  return "sha256-" + (await digestHex(serialized));
}

async function digestHex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);

  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function pagePlan(
  treeIdentity: string,
  inputsDeclaration?: Route.InputsDeclaration,
): StaticSelectionPagePlanV1 {
  return {
    version: 1,
    routeId: leaf.id,
    routeTreeIdentity: treeIdentity,
    buildIdentity: "selection-build",
    renderTarget,
    ...(inputsDeclaration === undefined ? {} : { inputsDeclaration }),
  };
}

function selected(result: Awaited<ReturnType<typeof selectStaticRequestV1>>) {
  if (result.kind !== "selected") throw new TypeError("Expected a selected static row");

  return result;
}

test("selects the matched page's resolved inputs and restores its detached row", async () => {
  let schemaCalls = 0;
  const authoredNestedValue = { label: "before" };
  const schema: Route.InputsDeclaration["$schema"] = {
    "~standard": {
      version: 1,
      vendor: "static-selection-test",
      validate(value) {
        schemaCalls++;

        const inputs = value as Record<string, unknown>;

        return {
          value: {
            locale: String(inputs.region).toLowerCase(),
            nested: authoredNestedValue,
          },
        };
      },
    },
  };
  const inputsDeclaration = {
    region: { query: "region" },
    $schema: schema,
  } as Route.InputsDeclaration;
  const treeIdentity = await routeTreeIdentity(manifest);
  const plans = [pagePlan(treeIdentity, inputsDeclaration)];
  const first = selected(
    await selectStaticRequestV1({
      request: new Request("https://app.example/shop/items/Book?region=PT"),
      manifest,
      canonicalMount: "/shop",
      plans,
      scope,
    }),
  );
  const equivalent = selected(
    await selectStaticRequestV1({
      request: new Request("https://app.example/shop/items/Book?region=pt"),
      manifest,
      canonicalMount: "/shop",
      plans,
      scope,
    }),
  );

  expect(schemaCalls).toBe(2);
  expect(first.route.id).toBe(leaf.id);
  expect(first.row.params).toStrictEqual({ id: "Book" });
  expect(first.row.inputs.locale).toBe("pt");
  expect(first.carrier.version).toBe(2);
  expect(first.carrier.scope.partition).toStrictEqual({ partitionId: "selection-partition" });
  expect(Object.isFrozen(scope)).toBe(false);
  expect(Object.isFrozen(scope.configuration)).toBe(false);
  expect(Object.isFrozen(scope.partition)).toBe(false);
  expect(Object.isFrozen(first.carrier.scope)).toBe(true);
  expect(Object.isFrozen(first.carrier.scope.partition)).toBe(true);
  if (first.carrier.scope.kind !== "configured") throw new Error("Expected a configured selection");
  expect(Object.isFrozen(first.carrier.scope.configuration)).toBe(true);

  const configuredIdentityText = canonicalStaticVariantIdentityTextV3({
    route: {
      routeId: first.route.id,
      pattern: first.route.pattern,
      segments: first.route.segments.map((segment): readonly [string, string] => [
        segment.kind,
        segment.value,
      ]),
      ancestorIds: first.carrier.routeAncestorIds,
      routeTreeIdentity: first.carrier.routeTreeIdentity,
      buildIdentity: first.carrier.buildIdentity,
    },
    params: first.row.params,
    inputs: first.row.inputs,
    renderTarget,
    scope: Object.freeze({
      ...scope,
      configuration: Object.freeze({ ...scope.configuration }),
      partition: Object.freeze({ ...scope.partition }),
    }),
  });

  expect(first.carrier.variantId).toBe(
    await digestHex("hesperia-static-variant-v3\\0" + configuredIdentityText),
  );
  expect(first.carrier.transport).toStrictEqual({
    requestUrl: "https://app.example/shop/items/Book?region=PT",
    href: "/shop/items/Book?region=PT",
    mountPath: "/shop",
    querySearch: "?region=PT",
  });
  expect(equivalent.carrier.transport.querySearch).toBe("?region=pt");
  expect(equivalent.carrier.variantId).toBe(first.carrier.variantId);

  const unrelated: RouteNode = {
    id: "archive",
    pattern: "/archive",
    segments: [{ kind: "static", value: "archive" }],
    files: { page: "/src/routes/archive/+page.ts" },
    children: [],
  };
  const changedManifest: RouteManifest = {
    root: { ...manifest.root, children: [leaf, unrelated] },
    routes: [leaf, unrelated],
  };

  await expect(
    selectStaticRequestV1({
      request: new Request("https://app.example/shop/items/Book?region=pt"),
      manifest: changedManifest,
      canonicalMount: "/shop",
      plans,
      scope,
    }),
  ).rejects.toThrow("different manifest route-tree identity");
  expect(schemaCalls).toBe(2);

  authoredNestedValue.label = "after";
  expect((first.row.inputs.nested as { readonly label: string }).label).toBe("before");
  expect(Object.isFrozen(authoredNestedValue)).toBe(false);

  const restored = await restoreStaticSelectedRowV1({
    carrier: first.carrier,
    manifest,
    canonicalMount: "/shop",
    plans,
    scope,
  });

  expect(restored.row.params).toStrictEqual(first.row.params);
  expect((restored.row.inputs.nested as { readonly label: string }).label).toBe("before");
  expect(restored.variantId).toBe(first.carrier.variantId);
  expect(schemaCalls).toBe(2);

  const standaloneScope = {
    kind: "standalone" as const,
    buildIdentity: "selection-build",
    partition: { kind: "private" as const, partitionId: "selection-build" },
  };
  const standalone = selected(
    await selectStaticRequestV1({
      request: new Request("https://app.example/shop/items/Book?region=PT"),
      manifest,
      canonicalMount: "/shop",
      plans: [pagePlan(treeIdentity)],
      scope: standaloneScope,
    }),
  );

  expect(standalone.carrier.version).toBe(1);
  expect(standalone.carrier.scope).toStrictEqual(standaloneScope);
  expect(Object.isFrozen(standaloneScope)).toBe(false);
  expect(Object.isFrozen(standaloneScope.partition)).toBe(false);
  expect(Object.isFrozen(standalone.carrier.scope)).toBe(true);
  expect(Object.isFrozen(standalone.carrier.scope.partition)).toBe(true);

  const standaloneIdentityText = canonicalStaticVariantIdentityTextV2({
    route: {
      routeId: standalone.route.id,
      pattern: standalone.route.pattern,
      segments: standalone.route.segments.map((segment): readonly [string, string] => [
        segment.kind,
        segment.value,
      ]),
      ancestorIds: standalone.carrier.routeAncestorIds,
      routeTreeIdentity: standalone.carrier.routeTreeIdentity,
      buildIdentity: standalone.carrier.buildIdentity,
    },
    params: standalone.row.params,
    inputs: standalone.row.inputs,
    renderTarget,
    scope: Object.freeze({
      ...standaloneScope,
      partition: Object.freeze({ ...standaloneScope.partition }),
    }),
  });

  expect(standalone.carrier.variantId).toBe(
    await digestHex("hesperia-static-variant-v2\\0" + standaloneIdentityText),
  );

  const oldConfiguredCarrier = {
    ...first.carrier,
    version: 1,
    scope: {
      ...scope,
      partition: { kind: "shared", partitionId: "selection-partition" },
    },
  };

  await expect(
    restoreStaticSelectedRowV1({
      carrier: oldConfiguredCarrier,
      manifest,
      canonicalMount: "/shop",
      plans,
      scope,
    }),
  ).rejects.toThrow("Version 1 configured static row carriers are unsupported");

  const tampered = { ...first.carrier, variantId: "0".repeat(64) };

  await expect(
    restoreStaticSelectedRowV1({
      carrier: tampered,
      manifest,
      canonicalMount: "/shop",
      plans,
      scope,
    }),
  ).rejects.toThrow("different canonical variant identity");
});

test("uses an empty ordinary record for absent declarations and forwards schema issues", async () => {
  const treeIdentity = await routeTreeIdentity(manifest);
  const standaloneScope = {
    kind: "standalone" as const,
    buildIdentity: "selection-build",
    partition: { kind: "private" as const, partitionId: "selection-build" },
  };

  for (const selectionScope of [scope, standaloneScope]) {
    const first = selected(
      await selectStaticRequestV1({
        request: new Request("https://app.example/shop/items/Book?tracking=a"),
        manifest,
        canonicalMount: "/shop",
        plans: [pagePlan(treeIdentity)],
        scope: selectionScope,
      }),
    );
    const second = selected(
      await selectStaticRequestV1({
        request: new Request("https://app.example/shop/items/Book?tracking=b"),
        manifest,
        canonicalMount: "/shop",
        plans: [pagePlan(treeIdentity)],
        scope: selectionScope,
      }),
    );

    expect(first.row.inputs).toStrictEqual({});
    expect(Object.getPrototypeOf(first.row.inputs)).toBe(Object.prototype);
    expect(second.row.inputs).toStrictEqual({});
    expect(second.carrier.variantId).toBe(first.carrier.variantId);
    expect(first.carrier.transport).toStrictEqual({
      requestUrl: "https://app.example/shop/items/Book?tracking=a",
      href: "/shop/items/Book?tracking=a",
      mountPath: "/shop",
      querySearch: "?tracking=a",
    });
    expect(second.carrier.transport).toStrictEqual({
      requestUrl: "https://app.example/shop/items/Book?tracking=b",
      href: "/shop/items/Book?tracking=b",
      mountPath: "/shop",
      querySearch: "?tracking=b",
    });
  }

  const schemaIssues: Route.InputsSchemaIssue[] = [{ message: "unsupported region" }];
  const issuePlan = pagePlan(treeIdentity, {
    region: { query: "region" },
    $schema: {
      "~standard": {
        version: 1,
        vendor: "static-selection-test",
        validate() {
          return { issues: schemaIssues };
        },
      },
    },
  } as Route.InputsDeclaration);
  const rejected = await selectStaticRequestV1({
    request: new Request("https://app.example/shop/items/Book?region=xx"),
    manifest,
    canonicalMount: "/shop",
    plans: [issuePlan],
    scope,
  });

  expect(rejected).toStrictEqual({ kind: "schema-issues", issues: schemaIssues });
});

test("explicit targets preserve omitted and empty request inputs as distinct variants", async () => {
  const treeIdentity = await routeTreeIdentity(manifest);
  const plans = [
    pagePlan(treeIdentity, {
      query: { query: "q" },
      language: { header: "X-Language" },
      session: { cookie: "session" },
    }),
  ];
  const cases: readonly {
    readonly search: string;
    readonly headers: Record<string, string>;
    readonly inputs: Record<string, string>;
    readonly expected: Record<string, string>;
  }[] = [
    { search: "", headers: {}, inputs: {}, expected: {} },
    { search: "?q=", headers: {}, inputs: {}, expected: { query: "" } },
    {
      search: "",
      headers: { "x-language": "" },
      inputs: { language: "" },
      expected: { language: "" },
    },
    {
      search: "",
      headers: { cookie: "session=" },
      inputs: { session: "" },
      expected: { session: "" },
    },
  ];
  const identities = new Set<string>();

  for (const item of cases) {
    const url = new URL("https://app.example/shop/items/Book" + item.search);
    const request = selected(
      await selectStaticRequestV1({
        request: new Request(url, { headers: item.headers }),
        manifest,
        canonicalMount: "/shop",
        plans,
        scope,
      }),
    );
    const target = await selectStaticTargetV1({
      canonicalURL: url,
      inputs: item.inputs,
      signal: new AbortController().signal,
      manifest,
      canonicalMount: "/shop",
      plans,
      scope,
    });

    expect(target.kind).toBe("selected");
    if (target.kind !== "selected") throw new TypeError("Expected a selected target");

    expect(request.row.inputs).toStrictEqual(item.expected);
    expect(target.row.inputs).toStrictEqual(item.expected);
    expect(target.variantId).toBe(request.carrier.variantId);
    identities.add(target.variantId);
  }

  expect(identities.size).toBe(cases.length);
});

test("explicit targets apply the schema once and refuse invalid named inputs", async () => {
  let schemaCalls = 0;
  const treeIdentity = await routeTreeIdentity(manifest);
  const plans = [
    pagePlan(treeIdentity, {
      query: { query: "q" },
      language: { header: "X-Language" },
      $schema: {
        "~standard": {
          version: 1,
          vendor: "static-selection-test",
          validate(value) {
            schemaCalls++;
            const record = value as Record<string, unknown>;

            if (record.language === undefined)
              return { issues: [{ message: "language is required" }] };

            return {
              value: {
                query: record.query ?? "default",
                language: String(record.language).toLowerCase(),
              },
            };
          },
        },
      },
    }),
  ];
  const url = new URL("https://app.example/shop/items/Book");
  const common = { manifest, canonicalMount: "/shop", plans, scope };
  const request = selected(
    await selectStaticRequestV1({
      ...common,
      request: new Request(url, { headers: { "x-language": "PT" } }),
    }),
  );

  expect(schemaCalls).toBe(1);
  const target = await selectStaticTargetV1({
    ...common,
    canonicalURL: url,
    inputs: { language: "PT" },
    signal: new AbortController().signal,
  });

  expect(schemaCalls).toBe(2);
  expect(target.kind).toBe("selected");
  if (target.kind !== "selected") throw new TypeError("Expected a selected target");

  expect(target.row.inputs).toStrictEqual({ query: "default", language: "pt" });
  expect(target.variantId).toBe(request.carrier.variantId);
  const missing = await selectStaticTargetV1({
    ...common,
    canonicalURL: url,
    signal: new AbortController().signal,
  });

  expect(missing).toStrictEqual({
    kind: "schema-issues",
    issues: [{ message: "language is required" }],
  });
  expect(schemaCalls).toBe(3);

  for (const inputs of [{ unknown: "x" }, { query: "x" }]) {
    await expect(
      selectStaticTargetV1({
        ...common,
        canonicalURL: url,
        inputs,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow();
  }

  expect(schemaCalls).toBe(3);
});

test("explicit targets honor native header and cookie aliases", async () => {
  const treeIdentity = await routeTreeIdentity(manifest);
  const plans = [
    pagePlan(treeIdentity, {
      language: { header: "X-Language" },
      languageAlias: { header: "x-language" },
      rawCookie: { header: "Cookie" },
      session: { cookie: "session" },
      sessionAlias: { cookie: "session" },
    }),
  ];
  const url = new URL("https://app.example/shop/items/Book");
  const common = { manifest, canonicalMount: "/shop", plans, scope };
  const request = selected(
    await selectStaticRequestV1({
      ...common,
      request: new Request(url, { headers: { "x-language": "pt", cookie: "session=a" } }),
    }),
  );
  const target = await selectStaticTargetV1({
    ...common,
    canonicalURL: url,
    inputs: { language: "pt", rawCookie: "session=a", session: "a" },
    signal: new AbortController().signal,
  });

  expect(target.kind).toBe("selected");
  if (target.kind !== "selected") throw new TypeError("Expected a selected target");
  expect(target.row.inputs).toStrictEqual(request.row.inputs);
  expect(target.variantId).toBe(request.carrier.variantId);

  await expect(
    selectStaticTargetV1({
      ...common,
      canonicalURL: url,
      inputs: { language: "pt", languageAlias: "en" },
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow("conflict");
  await expect(
    selectStaticTargetV1({
      ...common,
      canonicalURL: url,
      inputs: { rawCookie: "session=a", session: "b" },
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow("conflict");
});
