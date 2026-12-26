import { expect, test } from "bun:test";
import type { Route } from "../../packages/hesperia/src/routing/index.ts";
import { canonicalStaticVariantIdentityTextV2 } from "../../packages/hosting/src/static-identity.ts";
import {
  resolveStaticInputs,
  resolveStaticInputsWithVary,
  type StaticInputsResolution,
} from "../../packages/hosting/src/static-inputs.ts";

function resolvedInputs(result: StaticInputsResolution): Route.StaticInputs {
  if (result.kind !== "resolved") throw new TypeError("Expected resolved static inputs");

  return result.inputs;
}

function hasLocale(value: unknown): value is { locale: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    "locale" in value &&
    typeof value.locale === "string"
  );
}

test("extracts missing, empty, repeated, header, and case-sensitive cookie inputs", async () => {
  const headers = new Headers();

  headers.append("x-edition", "gold");
  headers.append("X-Edition", "silver");
  headers.append("cookie", "currency=; Currency=EUR");
  const declaration = {
    locale: { query: "lang" },
    absent: { query: "missing" },
    empty: { query: "empty" },
    encoded: { query: "encoded" },
    plus: { query: "plus" },
    edition: { header: "X-Edition" },
    currency: { cookie: "currency" },
  };

  Object.defineProperty(declaration, "__proto__", {
    value: { query: "prototype" },
    enumerable: true,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(declaration, "$schema", {
    value: undefined,
    enumerable: true,
    writable: true,
    configurable: true,
  });
  const request = new Request(
    "https://hesperia.test/catalog?lang=pt&lang=en&lang=pt&empty=&encoded=%2F&plus=a+b&prototype=own",
    { headers },
  );
  const result = await resolveStaticInputs(request, declaration as Route.InputsDeclaration);
  const inputs = resolvedInputs(result);

  const expected: Record<string, unknown> = {
    locale: ["pt", "en", "pt"],
    empty: "",
    encoded: "/",
    plus: "a b",
    edition: "gold, silver",
    currency: "",
  };

  Object.defineProperty(expected, "__proto__", {
    value: "own",
    enumerable: true,
    writable: true,
    configurable: true,
  });

  expect({ ...inputs }).toEqual(expected);
  expect(Object.hasOwn(inputs, "absent")).toBe(false);
  expect(Object.hasOwn(inputs, "__proto__")).toBe(true);
  expect(Object.getPrototypeOf(inputs)).toBe(Object.prototype);
});

test("returns normalized header dependencies from the same snapshot as async schema issues", async () => {
  const editionSource = { header: "X-Edition" };
  let validationStarted!: () => void;
  let completeValidation!: (result: {
    readonly issues: readonly Route.InputsSchemaIssue[];
  }) => void;
  const started = new Promise<void>((resolve) => {
    validationStarted = resolve;
  });
  const validation = new Promise<{ readonly issues: readonly Route.InputsSchemaIssue[] }>(
    (resolve) => {
      completeValidation = resolve;
    },
  );
  const schema: Route.InputsSchema = {
    "~standard": {
      version: 1,
      vendor: "hesperia-test",
      validate() {
        validationStarted();

        return validation;
      },
    },
  };
  const declaration: Route.InputsDeclaration = {
    edition: editionSource,
    repeatedEdition: { header: "x-edition" },
    headerCookie: { header: "Cookie" },
    currency: { cookie: "currency" },
    locale: { query: "lang" },
    $schema: schema,
  };
  const pending = resolveStaticInputsWithVary(
    new Request("https://hesperia.test/catalog?lang=en", {
      headers: { cookie: "currency=EUR", "X-Edition": "gold" },
    }),
    declaration,
  );

  await started;
  editionSource.header = "X-Later";
  Object.defineProperty(declaration, "later", {
    value: { header: "X-Later" },
    enumerable: true,
    writable: true,
    configurable: true,
  });
  completeValidation({ issues: [{ message: "The selected input is not eligible" }] });

  const result = await pending;

  expect(result.result.kind).toBe("schema-issues");
  expect(result.vary).toEqual(["x-edition", "cookie"]);
});

test("rejects header dependencies that native Headers cannot name", async () => {
  await expect(
    resolveStaticInputsWithVary(new Request("https://hesperia.test/catalog"), {
      edition: { header: "X Edition" },
    }),
  ).rejects.toBeInstanceOf(TypeError);
});

test("snapshots source descriptors before reading request properties", async () => {
  const source = { query: "lang" };
  const declaration = { locale: source };
  const request = new Request("https://hesperia.test/catalog?lang=selected&other=mutated");
  const requestUrl = request.url;

  Object.defineProperty(request, "url", {
    get() {
      source.query = "other";

      return requestUrl;
    },
  });
  const result = await resolveStaticInputs(request, declaration);

  expect(resolvedInputs(result).locale).toBe("selected");
});

test("rejects an input descriptor with multiple own request sources", async () => {
  const invalidDeclaration = {
    locale: { query: "lang", header: "X-Locale" },
  } as unknown as Route.InputsDeclaration;

  await expect(
    resolveStaticInputs(new Request("https://hesperia.test/catalog?lang=en"), invalidDeclaration),
  ).rejects.toBeInstanceOf(TypeError);
});

test("runs the whole-record schema once with its Standard Schema receiver", async () => {
  const output = { locale: "en-US" };
  let calls = 0;
  let validated: unknown;
  const standard = {
    version: 1 as const,
    vendor: "hesperia-test",
    async validate(this: unknown, value: unknown) {
      calls++;
      validated = value;

      expect(this).toBe(standard);

      return { value: output };
    },
  };
  const schema: Route.InputsSchema<{ readonly locale: string }> = {
    "~standard": standard,
  };
  const result = await resolveStaticInputs(new Request("https://hesperia.test/catalog?lang=en"), {
    locale: { query: "lang" },
    $schema: schema,
  });

  expect(calls).toBe(1);
  expect({ ...(validated as Record<string, unknown>) }).toEqual({ locale: "en" });
  expect(resolvedInputs(result)).toBe(output);
  expect(Object.isFrozen(output)).toBe(false);
});

test("allows the schema to transform the extracted input record in place", async () => {
  let calls = 0;
  let validatedRecord: { locale: string } | undefined;
  const schema: Route.InputsSchema<{ readonly locale: string }> = {
    "~standard": {
      version: 1,
      vendor: "hesperia-test",
      validate(value: unknown) {
        calls++;

        if (!hasLocale(value)) return { issues: [{ message: "Expected a locale input" }] };

        validatedRecord = value;
        value.locale = "en-US";

        return { value };
      },
    },
  };
  const result = await resolveStaticInputs(new Request("https://hesperia.test/catalog?lang=en"), {
    locale: { query: "lang" },
    $schema: schema,
  });
  const inputs = resolvedInputs(result);

  expect(calls).toBe(1);

  if (!validatedRecord) throw new Error("The schema did not receive a locale input record");

  expect(inputs).toBe(validatedRecord);
  expect(inputs.locale).toBe("en-US");
});

test("reports duplicate selected cookies without invoking the schema", async () => {
  let calls = 0;
  const schema: Route.InputsSchema = {
    "~standard": {
      version: 1,
      vendor: "hesperia-test",
      validate() {
        calls++;

        return { value: {} };
      },
    },
  };
  const result = await resolveStaticInputs(
    new Request("https://hesperia.test/catalog", {
      headers: { cookie: "currency=EUR; currency=USD" },
    }),
    { currency: { cookie: "currency" }, $schema: schema },
  );

  expect(result).toEqual({
    kind: "extraction-issues",
    issues: [{ kind: "ambiguous-cookie", inputName: "currency" }],
  });
  expect(calls).toBe(0);
});

test("returns the schema's issue array unchanged", async () => {
  const issue = Object.create({
    get message() {
      return "invalid input";
    },
    get path() {
      return [{ key: "locale" }, "lang", 0, Symbol.for("query")];
    },
  }) as Route.InputsSchemaIssue;
  const issues: readonly Route.InputsSchemaIssue[] = [issue];
  const failureResult = Object.create({
    get issues() {
      return issues;
    },
  });

  Object.defineProperty(failureResult, "value", {
    value: { ignored: true },
    enumerable: true,
  });
  const schema: Route.InputsSchema = {
    "~standard": {
      version: 1,
      vendor: "hesperia-test",
      validate() {
        return failureResult;
      },
    },
  };
  const result = await resolveStaticInputs(new Request("https://hesperia.test/catalog?lang=en"), {
    locale: { query: "lang" },
    $schema: schema,
  });

  expect(result.kind).toBe("schema-issues");

  if (result.kind === "schema-issues") expect(result.issues).toBe(issues);
});

test("uses the same V2 variant preimage for equivalent extracted and prebuilt inputs", async () => {
  const declaration = { locale: { query: "locale" } };
  const firstRequest = new Request(
    "https://hesperia.test/products/chair?locale=en-US&campaign=spring",
  );
  const secondRequest = new Request(
    "https://hesperia.test/products/chair?locale=en-US&campaign=summer",
  );
  const firstInputs = resolvedInputs(await resolveStaticInputs(firstRequest, declaration));
  const secondInputs = resolvedInputs(await resolveStaticInputs(secondRequest, declaration));
  const prebuiltInputs = { locale: "en-US" };
  const identityBase = {
    route: {
      routeId: "route:products/[slug]",
      pattern: "/products/[slug]",
      segments: [
        ["static", "products"],
        ["dynamic", "slug"],
      ] as const,
      ancestorIds: ["route:root", "route:products/[slug]"] as const,
      routeTreeIdentity: "tree:catalog-v1",
      buildIdentity: "build:catalog-v1",
    },
    params: { slug: "chair" },
    renderTarget: {
      producer: "ssg",
      activation: "none",
      delivery: "complete",
      hydrationMismatch: "client-remount",
    },
    scope: {
      kind: "configured",
      applicationId: "app:catalog",
      publicationId: "publication:catalog",
      partitionId: "partition:public",
    },
  };
  const identityFor = (inputs: Route.StaticInputs): string =>
    canonicalStaticVariantIdentityTextV2({ ...identityBase, inputs });
  const prebuiltIdentity = identityFor(prebuiltInputs);

  expect(new URL(firstRequest.url).search).not.toBe(new URL(secondRequest.url).search);
  expect(identityFor(firstInputs)).toBe(prebuiltIdentity);
  expect(identityFor(secondInputs)).toBe(prebuiltIdentity);
});

test("accepts an inherited accessor Standard Schema success result", async () => {
  const output = { locale: "en-US" };
  let calls = 0;
  const successResult = Object.create({
    get value() {
      return output;
    },
  });
  const schema: Route.InputsSchema<{ readonly locale: string }> = {
    "~standard": {
      version: 1,
      vendor: "hesperia-test",
      validate() {
        calls++;

        return successResult;
      },
    },
  };
  const result = await resolveStaticInputs(new Request("https://hesperia.test/catalog?lang=en"), {
    locale: { query: "lang" },
    $schema: schema,
  });

  expect(calls).toBe(1);
  expect(resolvedInputs(result)).toBe(output);
});

test("preserves nonenumerable schema output properties from a callable Standard Schema", async () => {
  const output = {};

  Object.defineProperty(output, "locale", {
    value: "en-US",
    enumerable: false,
    writable: false,
    configurable: false,
  });
  let calls = 0;
  const schema = Object.assign(() => undefined, {
    "~standard": {
      version: 1 as const,
      vendor: "hesperia-test",
      validate() {
        calls++;

        return { value: output };
      },
    },
  }) as unknown as Route.InputsSchema<{ readonly locale: string }>;
  const result = await resolveStaticInputs(new Request("https://hesperia.test/catalog?lang=en"), {
    locale: { query: "lang" },
    $schema: schema,
  });
  const inputs = resolvedInputs(result);

  expect(calls).toBe(1);
  expect(inputs).toBe(output);
  expect(Object.getOwnPropertyDescriptor(inputs, "locale")).toEqual({
    value: "en-US",
    enumerable: false,
    writable: false,
    configurable: false,
  });
});

test("rejects malformed Standard Schema protocol and issue results", async () => {
  const request = new Request("https://hesperia.test/catalog?lang=en");
  const malformedProtocols = [
    {
      version: 2,
      vendor: "hesperia-test",
      validate() {
        return { value: {} };
      },
    },
    {
      version: 1,
      vendor: 3,
      validate() {
        return { value: {} };
      },
    },
    { version: 1, vendor: "hesperia-test", validate: true },
  ];

  for (const standard of malformedProtocols) {
    const schema = { "~standard": standard } as unknown as Route.InputsSchema;

    await expect(
      resolveStaticInputs(request, { locale: { query: "lang" }, $schema: schema }),
    ).rejects.toBeInstanceOf(TypeError);
  }

  const malformedIssues = [
    [{}],
    [{ message: "invalid input", path: "locale" }],
    [{ message: "invalid input", path: [{}] }],
  ];

  for (const issues of malformedIssues) {
    const schema: Route.InputsSchema = {
      "~standard": {
        version: 1,
        vendor: "hesperia-test",
        validate() {
          return { issues } as unknown as { readonly issues: readonly Route.InputsSchemaIssue[] };
        },
      },
    };

    await expect(
      resolveStaticInputs(request, { locale: { query: "lang" }, $schema: schema }),
    ).rejects.toBeInstanceOf(TypeError);
  }
});

test("preserves an original schema protocol getter failure", async () => {
  const failure = new Error("schema protocol getter failed");
  const schema = {
    "~standard": {
      get version() {
        throw failure;
      },
      vendor: "hesperia-test",
      validate() {
        return { value: {} };
      },
    },
  } as unknown as Route.InputsSchema;

  await expect(
    resolveStaticInputs(new Request("https://hesperia.test/catalog?lang=en"), {
      locale: { query: "lang" },
      $schema: schema,
    }),
  ).rejects.toBe(failure);
});

test("preserves the original synchronous schema failure", async () => {
  const failure = new Error("validator failed");
  const schema: Route.InputsSchema = {
    "~standard": {
      version: 1,
      vendor: "hesperia-test",
      validate() {
        throw failure;
      },
    },
  };

  await expect(
    resolveStaticInputs(new Request("https://hesperia.test/catalog?lang=en"), {
      locale: { query: "lang" },
      $schema: schema,
    }),
  ).rejects.toBe(failure);
});

test("preserves the original rejected schema validation", async () => {
  const failure = new Error("async validator failed");
  const schema: Route.InputsSchema = {
    "~standard": {
      version: 1,
      vendor: "hesperia-test",
      async validate() {
        throw failure;
      },
    },
  };

  await expect(
    resolveStaticInputs(new Request("https://hesperia.test/catalog?lang=en"), {
      locale: { query: "lang" },
      $schema: schema,
    }),
  ).rejects.toBe(failure);
});

test("rejects a malformed schema output record", async () => {
  const schema: Route.InputsSchema = {
    "~standard": {
      version: 1,
      vendor: "hesperia-test",
      validate() {
        return { value: ["not", "a", "record"] } as unknown as {
          readonly value: Route.StaticInputs;
        };
      },
    },
  };

  await expect(
    resolveStaticInputs(new Request("https://hesperia.test/catalog?lang=en"), {
      locale: { query: "lang" },
      $schema: schema,
    }),
  ).rejects.toBeInstanceOf(TypeError);
});

test("checks cancellation after the original schema validation settles", async () => {
  const controller = new AbortController();
  const failure = new Error("request aborted");
  const output = { locale: "en-US" };
  let calls = 0;
  let completeValidation!: (result: { readonly value: typeof output }) => void;
  const validation = new Promise<{ readonly value: typeof output }>((resolve) => {
    completeValidation = resolve;
  });
  const schema: Route.InputsSchema<{ readonly locale: string }> = {
    "~standard": {
      version: 1,
      vendor: "hesperia-test",
      validate() {
        calls++;

        return validation;
      },
    },
  };
  const operation = resolveStaticInputs(
    new Request("https://hesperia.test/catalog?lang=en", { signal: controller.signal }),
    { locale: { query: "lang" }, $schema: schema },
  );

  expect(calls).toBe(1);
  controller.abort(failure);
  completeValidation({ value: output });

  await expect(operation).rejects.toBe(failure);
  expect(calls).toBe(1);
});

test("checks cancellation before extraction and schema invocation", async () => {
  const controller = new AbortController();
  const failure = new Error("request already aborted");
  let calls = 0;
  const schema: Route.InputsSchema = {
    "~standard": {
      version: 1,
      vendor: "hesperia-test",
      validate() {
        calls++;

        return { value: {} };
      },
    },
  };
  const request = new Request("https://hesperia.test/catalog?lang=en", {
    signal: controller.signal,
  });

  controller.abort(failure);

  await expect(
    resolveStaticInputs(request, { locale: { query: "lang" }, $schema: schema }),
  ).rejects.toBe(failure);
  expect(calls).toBe(0);
});
