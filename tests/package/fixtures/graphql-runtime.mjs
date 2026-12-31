import assert from "node:assert/strict";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

if (process.versions.node !== "22.23.2")
  throw new Error(`Expected Node 22.23.2; received ${process.versions.node}`);

const developmentDocumentAssertions = process.argv[2] === "--development-document-assertions";
const [
  graphqlUrl,
  controlUrl,
  graphqlWsUrl,
  checkoutRoot,
  expectedInstanceId,
  expectedVersionsJson,
] = process.argv.slice(developmentDocumentAssertions ? 3 : 2);

if (
  !graphqlUrl ||
  !controlUrl ||
  !graphqlWsUrl ||
  !checkoutRoot ||
  !expectedInstanceId ||
  !expectedVersionsJson
)
  throw new Error(
    "Expected GraphQL URL, control URL, GraphQL WebSocket URL, checkout root, fixture id, and direct package pins",
  );

if (!isAbsolute(checkoutRoot)) throw new Error("Expected an absolute source checkout root");

const subscriptionUrl = graphqlWsUrl;

/** @typedef {{ board: { __typename?: "Board", id: string, detail: string } }} IncrementalData */
/** @typedef {{ entry: string, root: string, version: string }} InstalledPackage */
/** @typedef {{ instanceId: string, revision: number, writes: string[], resolverCalls: { state: number } }} FixtureState */
/** @typedef {{ writeAtGate: { revision: number, writes: string[] } }} NativeOptimismWriteData */
/** @typedef {import("@hesperia/graphql").GraphQLResult<StateData>} NativeOptimismStateEnvelope */
/** @typedef {{ revision: number, writes: string[] }} NativeOptimismState */
/** @typedef {{ id: string }} NativeOptimismWriteVariables */
/** @typedef {import("@apollo/client").TypedDocumentNode<NativeOptimismWriteData, NativeOptimismWriteVariables>} NativeOptimismWriteDocument */
/** @typedef {{ partial: { ok: string, broken: string | null } }} PartialData */
/** @typedef {{ state: { revision: number, writes: string[] } }} StateData */
/** @typedef {{ writeThenFail: { value: string, failure: string | null } | null }} FailedWriteData */
/** @typedef {{ value: string }} FailedWriteVariables */
/** @typedef {{ events: { sequence: number, value: string, broken: string | null, fatal: string } | null }} NativeEventData */
/** @typedef {{ id: string }} NativeEventVariables */
/** @typedef {{ id: string, started: number, finally: number, emitted: number, protocolComplete: number, clientComplete: number, socketClose: number, active: boolean }} SubscriptionSnapshot */
/** @typedef {import("@hesperia/graphql").GraphQLResult<NativeEventData>} NativeEventEnvelope */
/** @typedef {import("hesperia/aeolia").Feed<NativeEventEnvelope>} NativeEventFeed */
/** @typedef {(envelope: NativeEventEnvelope | undefined) => boolean} NativeEventEnvelopePredicate */
/** @typedef {import("@apollo/client").TypedDocumentNode<PartialData, Record<string, never>>} PartialDocument */
/** @typedef {import("@apollo/client").TypedDocumentNode<StateData, Record<string, never>>} StateDocument */
/** @typedef {import("@apollo/client").TypedDocumentNode<FailedWriteData, FailedWriteVariables>} FailedWriteDocument */
/** @typedef {import("@apollo/client").TypedDocumentNode<NativeEventData, NativeEventVariables>} NativeEventDocument */
/** @typedef {import("@hesperia/graphql").GraphQLResultError<FailedWriteData>} FailedWriteError */

/** @type {Record<string, string>} */
const expectedVersions = JSON.parse(expectedVersionsJson);
const appRoot = await realpath(process.cwd());
const checkoutPath = await realpath(checkoutRoot);
const nodeModulesRoot = await realpath(join(appRoot, "node_modules"));

/** @param {string} parent @param {string} child */
function isInside(parent, child) {
  const path = relative(parent, child);

  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

if (!isInside(appRoot, nodeModulesRoot))
  throw new Error(`Installed node_modules escaped the consumer app: ${nodeModulesRoot}`);

let ancestor = dirname(appRoot);

while (true) {
  const ancestorNodeModules = join(ancestor, "node_modules");
  let exists = false;

  try {
    await stat(ancestorNodeModules);
    exists = true;
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
  }

  if (exists)
    throw new Error(
      `Found an ancestor node_modules outside the isolated consumer app: ${ancestorNodeModules}`,
    );

  const parent = dirname(ancestor);

  if (parent === ancestor) break;

  ancestor = parent;
}

/**
 * @param {string} packageName
 * @param {string} [specifier]
 * @returns {Promise<InstalledPackage>}
 */
async function resolveInstalledPackage(packageName, specifier = packageName) {
  const entry = await realpath(fileURLToPath(import.meta.resolve(specifier)));

  if (!isInside(nodeModulesRoot, entry))
    throw new Error(
      `${specifier} did not resolve inside the consumer's installed node_modules: ${entry}`,
    );

  if (isInside(checkoutPath, entry))
    throw new Error(`${specifier} resolved back into the source checkout: ${entry}`);

  let directory = dirname(entry);

  while (directory !== nodeModulesRoot && isInside(nodeModulesRoot, directory)) {
    try {
      /** @type {{ name?: string, version?: string }} */
      const manifest = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));

      if (manifest.name === packageName && typeof manifest.version === "string")
        return { entry, root: directory, version: manifest.version };
    } catch {
      // This directory is not a package root; continue toward node_modules.
    }

    directory = dirname(directory);
  }

  throw new Error(`Could not find installed package metadata for ${packageName} from ${entry}`);
}

/** @type {Record<string, InstalledPackage>} */
const entrypoints = {};

/** @param {string} name */
function installedEntry(name) {
  const entry = entrypoints[name];

  if (!entry || !Object.hasOwn(entrypoints, name))
    throw new Error("Missing installed package entry for " + name);

  return entry;
}

for (const packageName of Object.keys(expectedVersions))
  entrypoints[packageName] = await resolveInstalledPackage(packageName);

Object.assign(entrypoints, {
  "@hesperia/graphql/browser-build": await resolveInstalledPackage(
    "@hesperia/graphql",
    "@hesperia/graphql/browser-build",
  ),
  "@hesperia/graphql/client": await resolveInstalledPackage(
    "@hesperia/graphql",
    "@hesperia/graphql/client",
  ),
  "@apollo/client/link": await resolveInstalledPackage("@apollo/client", "@apollo/client/link"),
  "@apollo/client/link/http": await resolveInstalledPackage(
    "@apollo/client",
    "@apollo/client/link/http",
  ),
  "@apollo/client/link/subscriptions": await resolveInstalledPackage(
    "@apollo/client",
    "@apollo/client/link/subscriptions",
  ),
  "@apollo/client/errors": await resolveInstalledPackage("@apollo/client", "@apollo/client/errors"),
  "hesperia/runtime": await resolveInstalledPackage("hesperia", "hesperia/runtime"),
  "hesperia/aeolia": await resolveInstalledPackage("hesperia", "hesperia/aeolia"),
  aeolia: await resolveInstalledPackage("aeolia"),
  "aeolia/contract": await resolveInstalledPackage("aeolia", "aeolia/contract"),
  graphql: await resolveInstalledPackage("graphql"),
  rxjs: await resolveInstalledPackage("rxjs"),
});

assert.equal(
  installedEntry("@hesperia/graphql").root,
  installedEntry("@hesperia/graphql/client").root,
);
assert.equal(
  installedEntry("@apollo/client/link").root,
  installedEntry("@apollo/client/link/http").root,
);
assert.equal(
  installedEntry("@apollo/client/link/http").root,
  installedEntry("@apollo/client/errors").root,
);
assert.equal(
  installedEntry("@apollo/client/link/http").root,
  installedEntry("@apollo/client/link/subscriptions").root,
);
assert.equal(installedEntry("@hesperia/graphql").version, expectedVersions["@hesperia/graphql"]);
assert.equal(installedEntry("hesperia/runtime").root, installedEntry("hesperia").root);
assert.equal(installedEntry("hesperia/aeolia").root, installedEntry("hesperia").root);
assert.equal(installedEntry("aeolia/contract").root, installedEntry("aeolia").root);

const [
  graphqlRoot,
  graphqlClient,
  apolloLink,
  http,
  subscriptions,
  apolloErrors,
  graphqlLanguage,
  aeolia,
  aeoliaContract,
  apollo,
  hesperia,
  hesperiaRuntime,
  hesperiaAeolia,
  happyDom,
  graphqlWs,
  ws,
  rxjs,
] = await Promise.all([
  import("@hesperia/graphql"),
  import("@hesperia/graphql/client"),
  import("@apollo/client/link"),
  import("@apollo/client/link/http"),
  import("@apollo/client/link/subscriptions"),
  import("@apollo/client/errors"),
  import("graphql"),
  import("aeolia"),
  import("aeolia/contract"),
  import("@apollo/client"),
  import("hesperia"),
  import("hesperia/runtime"),
  import("hesperia/aeolia"),
  import("happy-dom"),
  import("graphql-ws"),
  import("ws"),
  import("rxjs"),
]);

assert.equal(graphqlRoot.createGraphQLClient, graphqlClient.createGraphQLClient);

const installedVersions = Object.fromEntries(
  Object.keys(expectedVersions).map((packageName) => [
    packageName,
    installedEntry(packageName).version,
  ]),
);

assert.deepEqual(installedVersions, expectedVersions);

const developmentCondition = process.execArgv.includes("--conditions=development");

assert.equal(
  developmentCondition,
  developmentDocumentAssertions,
  "Node conditions must match the selected installed consumer run",
);

const expectedGraphQLEntries = developmentDocumentAssertions
  ? {
      package: join("dist", "development", "index.js"),
      client: join("dist", "development", "client.js"),
    }
  : {
      package: join("dist", "index.js"),
      client: join("dist", "client.js"),
    };

assert.equal(
  relative(installedEntry("@hesperia/graphql").root, installedEntry("@hesperia/graphql").entry),
  expectedGraphQLEntries.package,
);
assert.equal(
  relative(
    installedEntry("@hesperia/graphql/client").root,
    installedEntry("@hesperia/graphql/client").entry,
  ),
  expectedGraphQLEntries.client,
);

const buildEntry = installedEntry("@hesperia/graphql/browser-build");

assert.equal(buildEntry.root, installedEntry("@hesperia/graphql").root);
assert.equal(
  relative(buildEntry.root, buildEntry.entry),
  join(dirname(expectedGraphQLEntries.client), "browser-build.js"),
);

const { graphqlBrowser } = await import("@hesperia/graphql/browser-build");
const selection = graphqlBrowser();

assert.equal(selection, graphqlBrowser());
assert.ok(Object.isFrozen(selection));
assert.equal(selection.name, "@hesperia/graphql/browser-build");

const anchor = join(appRoot, "hesperia.config.ts");
const language = installedEntry("graphql");
const languageRoot = language.root;

assert.equal(
  dirname(language.entry),
  developmentCondition ? join(languageRoot, "__dev__") : languageRoot,
);

const dependencyInputs = await selection.prepareBrowserInputs(anchor);
const apolloRoot = installedEntry("@apollo/client").root;
const expectedInputs = new Set([
  join(apolloRoot, "utilities/internal/globals/global.js"),
  join(apolloRoot, "cache/inmemory/writeToStore.js"),
  join(apolloRoot, "core/ApolloClient.js"),
  join(languageRoot, "diagnostics.mjs"),
]);

for (const { filename, original, browser } of dependencyInputs) {
  assert.ok(expectedInputs.delete(filename), "Unexpected or duplicate dependency " + filename);
  assert.equal(original, await readFile(filename, "utf8"));
  assert.notEqual(browser, original);
  assert.doesNotMatch(browser, /^\/\/# sourceMappingURL=/m);
}

assert.equal(expectedInputs.size, 0);

if (!developmentCondition) await checkBrowserDependencyRefusals();

async function checkBrowserDependencyRefusals() {
  const isolated = await mkdtemp(join(appRoot, "browser-inputs-"));
  const modules = join(isolated, "node_modules");
  const config = join(isolated, "hesperia.config.ts");
  const resolve = createRequire(anchor).resolve;

  /** @param {string} source @param {string} target */
  async function duplicate(source, target) {
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, target);
  }

  try {
    await copyFile(anchor, config);
    const adapter = installedEntry("@hesperia/graphql").root;
    const packages = [
      { name: "@hesperia/graphql", root: adapter, entry: resolve("@hesperia/graphql/client") },
      { name: "@apollo/client", root: apolloRoot, entry: resolve("@apollo/client") },
      { name: "graphql", root: languageRoot, entry: resolve("graphql") },
    ];

    for (const { name, root, entry } of packages) {
      await duplicate(join(root, "package.json"), join(modules, name, "package.json"));
      await duplicate(entry, join(modules, name, relative(root, entry)));
    }

    const copies = [];

    for (const input of dependencyInputs) {
      const name = isInside(apolloRoot, input.filename) ? "@apollo/client" : "graphql";
      const root = name === "graphql" ? languageRoot : apolloRoot;
      const file = join(modules, name, relative(root, input.filename));

      await duplicate(input.filename, file);
      copies.push({ file, original: input.original });
    }

    const baseline = await selection.prepareBrowserInputs(config);

    assert.equal(baseline.length, copies.length);
    assert.ok(baseline.every(({ filename }) => isInside(modules, filename)));

    for (const { file, original } of copies) {
      await writeFile(file, original + " ");
      await assert.rejects(
        selection.prepareBrowserInputs(config),
        /Unrecognized browser dependency source/,
      );
      await writeFile(file, original);
    }

    for (const { name, root, entry } of packages.slice(1)) {
      const manifest = join(modules, name, "package.json");
      const original = await readFile(manifest, "utf8");

      await writeFile(manifest, JSON.stringify({ ...JSON.parse(original), version: "0.0.0" }));
      await assert.rejects(
        selection.prepareBrowserInputs(config),
        /Unsupported browser dependency/,
      );
      await writeFile(manifest, original);

      // A fresh anchor avoids reusing Node's resolution cache from the positive control.
      const nested = await mkdtemp(join(isolated, "duplicate-"));
      const second = join(nested, "node_modules", name);
      const secondConfig = join(nested, "hesperia.config.ts");

      await copyFile(anchor, secondConfig);
      await duplicate(manifest, join(second, "package.json"));
      await duplicate(entry, join(second, relative(root, entry)));
      await assert.rejects(selection.prepareBrowserInputs(secondConfig), {
        message: "The app and adapter must share one " + name + " installation",
      });
    }

    assert.deepEqual(await selection.prepareBrowserInputs(config), baseline);
  } finally {
    await rm(isolated, { recursive: true });
  }
}

const { createGraphQLClient } = graphqlClient;
const { ApolloLink } = apolloLink;
const { HttpLink } = http;
const { GraphQLWsLink } = subscriptions;
const { CombinedGraphQLErrors } = apolloErrors;
const { parse } = graphqlLanguage;
const { affects, computed, createGraph, createQuery, defineContract, subscribe } = aeolia;
const { ApolloClient, InMemoryCache } = apollo;
const { createDataApplication } = hesperia;
const { mount, defineComponent, component, bindImported, registerNativeQueryProfile, text } =
  hesperiaRuntime;
const { withAeolia } = hesperiaAeolia;
const { Window } = happyDom;
const { createClient } = graphqlWs;
const WebSocket = ws.default;
const { Observable } = rxjs;

async function checkInstalledDocumentAssertions() {
  let nativeLinkCalls = 0;
  const assertionClient = createGraphQLClient({
    link: new ApolloLink(() => {
      nativeLinkCalls += 1;

      return new Observable((observer) => observer.complete());
    }),
    nativeCache: undefined,
  });
  /** @typedef {"query" | "mutation" | "subscription"} DeclarationOperation */
  /** @type {Record<DeclarationOperation, string>} */
  const assertionMessages = {
    query: "HES-DEV-GRAPHQL-QUERY-DOCUMENT: expected a non-null object or function",
    mutation: "HES-DEV-GRAPHQL-MUTATION-DOCUMENT: expected a non-null object or function",
    subscription: "HES-DEV-GRAPHQL-SUBSCRIPTION-DOCUMENT: expected a non-null object or function",
  };
  /** @type {DeclarationOperation[]} */
  const operations = ["query", "mutation", "subscription"];
  /** @type {Array<{ label: string, hasDocument: boolean, document?: unknown }>} */
  const documentCases = [
    { label: "missing", hasDocument: false },
    { label: "null", hasDocument: true, document: null },
    { label: "primitive", hasDocument: true, document: 1 },
  ];

  /**
   * @param {DeclarationOperation} operation
   * @param {string} name
   * @param {unknown} document
   * @param {boolean} [hasDocument]
   * @returns {Record<string, unknown>}
   */
  function declarationInput(operation, name, document, hasDocument = true) {
    return {
      name,
      ...(operation === "mutation" ? { affects: [] } : { key: () => name }),
      ...(hasDocument ? { document } : {}),
    };
  }

  /** @param {DeclarationOperation} operation @param {unknown} input */
  function declare(operation, input) {
    if (operation === "query")
      return Reflect.apply(assertionClient.query, assertionClient, [input]);

    if (operation === "mutation")
      return Reflect.apply(assertionClient.mutation, assertionClient, [input]);

    return Reflect.apply(assertionClient.subscription, assertionClient, [input]);
  }

  let rejectedDeclarations = 0;
  let returnedDeclarations = 0;
  let rejectedGetterDeclarations = 0;
  let returnedGetterDeclarations = 0;
  let objectFunctionCategoriesAccepted = false;

  try {
    for (const operation of operations) {
      for (const testCase of documentCases) {
        const name = `installed-runtime.assertion-${operation}-${testCase.label}`;
        const invoke = () =>
          declare(
            operation,
            declarationInput(operation, name, testCase.document, testCase.hasDocument),
          );

        if (developmentDocumentAssertions) {
          assert.throws(invoke, {
            name: "TypeError",
            message: assertionMessages[operation],
          });
          rejectedDeclarations += 1;
        } else {
          assert.ok(invoke());
          returnedDeclarations += 1;
        }
      }

      const invalidPolicyInput = declarationInput(
        operation,
        `installed-runtime.assertion-${operation}-policy-precedence`,
        null,
      );

      invalidPolicyInput.errorPolicy = "unsupported";
      assert.throws(() => declare(operation, invalidPolicyInput), {
        name: "TypeError",
        message: "Unsupported GraphQL error policy: unsupported",
      });
    }

    const documentGetterReads = { query: 0, mutation: 0, subscription: 0 };

    for (const operation of operations) {
      const getterDocumentInput = declarationInput(
        operation,
        `installed-runtime.assertion-${operation}-document-getter`,
        null,
        false,
      );

      Object.defineProperty(getterDocumentInput, "document", {
        get() {
          documentGetterReads[operation] += 1;

          return null;
        },
      });

      if (developmentDocumentAssertions) {
        assert.throws(() => declare(operation, getterDocumentInput), {
          name: "TypeError",
          message: assertionMessages[operation],
        });
        rejectedGetterDeclarations += 1;
      } else {
        assert.ok(declare(operation, getterDocumentInput));
        returnedGetterDeclarations += 1;
      }
    }

    let categoryFieldReads = 0;
    let functionDocumentCalls = 0;
    const rejectDocumentFieldRead = () => {
      categoryFieldReads += 1;
      throw new Error("The declaration guard must not inspect document fields");
    };
    const objectDocument = new Proxy(
      {},
      {
        get: rejectDocumentFieldRead,
        ownKeys: rejectDocumentFieldRead,
      },
    );
    const functionDocument = new Proxy(
      function document() {
        functionDocumentCalls += 1;
        throw new Error("The declaration guard must not invoke the document");
      },
      {
        get: rejectDocumentFieldRead,
        ownKeys: rejectDocumentFieldRead,
      },
    );

    for (const operation of operations) {
      assert.ok(
        declare(
          operation,
          declarationInput(
            operation,
            `installed-runtime.assertion-${operation}-object-category`,
            objectDocument,
          ),
        ),
      );
      assert.ok(
        declare(
          operation,
          declarationInput(
            operation,
            `installed-runtime.assertion-${operation}-function-category`,
            functionDocument,
          ),
        ),
      );
    }

    assert.equal(categoryFieldReads, 0);
    assert.equal(functionDocumentCalls, 0);
    objectFunctionCategoriesAccepted = true;

    /**
     * @param {unknown} value
     * @returns {value is import("aeolia").QueryDefinition<unknown, unknown, string>}
     */
    function isQueryDefinition(value) {
      return value !== null && typeof value === "object" && Reflect.get(value, "kind") === "query";
    }

    const nativeInvalidDefinition = Reflect.apply(assertionClient.query, assertionClient, [
      declarationInput("query", "installed-runtime.assertion-native-document-control", {}),
    ]);

    if (!isQueryDefinition(nativeInvalidDefinition))
      throw new TypeError("The GraphQL query factory returned a non-query definition");

    const nativeInvalidGraph = createGraph({
      contract: defineContract({
        namespace: "installed-runtime.assertion-native-document-control",
        operations: { invalid: nativeInvalidDefinition },
      }),
    });
    let nativeValidationError;

    try {
      await nativeInvalidGraph.api.invalid({}).ready;
    } catch (error) {
      nativeValidationError = error;
    } finally {
      nativeInvalidGraph.dispose();
    }

    assert(nativeValidationError instanceof Error);
    assert.equal(nativeValidationError.name, "Invariant Violation");
    assert.equal(nativeLinkCalls, 0);

    return {
      condition: developmentDocumentAssertions ? "development" : "default",
      factoryIdentity: true,
      declarationCases: operations.length * documentCases.length,
      rejectedDeclarations,
      returnedDeclarations,
      policyPrecedence: true,
      policyPrecedenceCases: operations.length,
      documentGetterReads,
      rejectedGetterDeclarations,
      returnedGetterDeclarations,
      categoryFieldReads,
      functionDocumentCalls,
      objectFunctionCategoriesAccepted,
      nativeDocumentRejected: true,
      nativeDocumentErrorName: nativeValidationError.name,
      nativeLinkCalls,
    };
  } finally {
    assertionClient.stop();
  }
}

const documentAssertionReceipt = await checkInstalledDocumentAssertions();

if (developmentDocumentAssertions) {
  const developmentReceipt = {
    nodeVersion: process.versions.node,
    condition: "development",
    entrypoints: Object.fromEntries(
      Object.entries(entrypoints).map(([name, value]) => [name, value.entry]),
    ),
    installedVersions,
    factoryIdentity: true,
    documentAssertions: documentAssertionReceipt,
  };
  /** @type {Promise<void>} */
  const outputFlushed = new Promise((resolveOutput, rejectOutput) => {
    process.stdout.write(`${JSON.stringify(developmentReceipt)}\n`, (error) => {
      if (error) rejectOutput(error);
      else resolveOutput();
    });
  });

  await outputFlushed;

  process.exit(0);
}

/** @param {unknown} error @returns {error is FailedWriteError} */
function isFailedWriteError(error) {
  return error instanceof Error && Object.hasOwn(error, "result");
}

const graphql = createGraphQLClient({ link: new HttpLink({ uri: graphqlUrl }) });
const partialDocument = /** @type {PartialDocument} */ (
  parse(`query InstalledPartial { partial { ok broken } }`)
);
const partial = graphql.query({
  name: "installed-runtime.partial",
  document: partialDocument,
  key: () => "partial",
});
const stateDocument = /** @type {StateDocument} */ (
  parse(`query InstalledState { state { revision writes } }`)
);
/** @type {number} */
let stateKeyCalls = 0;
/** @type {number | undefined} */
let resetOnStateKeyCall;
/** @type {Promise<unknown> | undefined} */
let partialReset;
/** @type {(() => Promise<unknown>) | undefined} */
let resetGraph;
const state = graphql.query({
  name: "installed-runtime.state",
  document: stateDocument,
  key: () => {
    stateKeyCalls++;

    if (resetOnStateKeyCall === stateKeyCalls) {
      resetOnStateKeyCall = undefined;
      if (resetGraph === undefined) throw new Error("The installed graph reset was not captured");
      partialReset = resetGraph();
      void partialReset.catch(() => undefined);
    }

    return "state";
  },
});
const failedWriteDocument = /** @type {FailedWriteDocument} */ (
  parse(`
    mutation InstalledFailedWrite($value: String!) {
      writeThenFail(value: $value) {
        value
        failure
      }
    }
  `)
);
const nativeEventDocument = /** @type {NativeEventDocument} */ (
  parse(`
    subscription NativeEvents($id: ID!) {
      events(id: $id) {
        sequence
        value
        broken
        fatal
      }
    }
  `)
);
const failedWrite = graphql.mutation({
  name: "installed-runtime.failed-write",
  document: failedWriteDocument,
  affects: [
    affects(state, {
      select: () => ({}),
      on: "revalidate",
      optimistic: () => ({
        data: { state: { revision: 1, writes: ["predicted-installed-write"] } },
      }),
    }),
  ],
});
const contract = defineContract({
  namespace: "installed-runtime",
  operations: { partial, state, failedWrite },
});
const graph = createGraph({ contract });

resetGraph = () => graph.reset();
const partialStore = graph.api.partial({}, {});
const stateStore = graph.api.state({}, {});
/** @type {(() => void) | undefined} */
let stopStateObservation;

/** @returns {Promise<FixtureState>} */
async function readFixtureState() {
  const response = await fetch(`${controlUrl}/state`, {
    signal: AbortSignal.timeout(5_000),
  });

  assert.equal(response.status, 200);

  return /** @type {FixtureState} */ (await response.json());
}

/** @param {string} route @param {string} session @param {string} id @param {{ method?: string, query?: Record<string, string>, body?: unknown }} [options] */
async function requestSubscriptionControl(route, session, id, options = {}) {
  const url = new URL(`${controlUrl}/${route}`);

  url.searchParams.set("session", session);
  url.searchParams.set("id", id);

  for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value);

  const response = await fetch(url, {
    method: options.method ?? "GET",
    ...(options.body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(options.body) }),
    signal: AbortSignal.timeout(8_000),
  });
  const text = await response.text();

  if (response.status !== 200)
    throw new Error(`Subscription control ${route} failed (${response.status}): ${text}`);

  return /** @type {Record<string, unknown>} */ (text ? JSON.parse(text) : {});
}

/** @param {string} session @param {string} id @param {string} phase @param {number} [count] @returns {Promise<SubscriptionSnapshot>} */
async function waitForSubscription(session, id, phase, count = 1) {
  return /** @type {Promise<SubscriptionSnapshot>} */ (
    requestSubscriptionControl("wait-subscription", session, id, {
      query: { phase, count: String(count) },
    })
  );
}

/** @param {Record<string, unknown> | undefined} extensions */
function readFixtureInstanceId(extensions) {
  const fixture = extensions?.fixture;

  if (typeof fixture !== "object" || fixture === null || !("instanceId" in fixture))
    return undefined;

  return typeof fixture.instanceId === "string" ? fixture.instanceId : undefined;
}

/** @type {Record<string, unknown> | undefined} */
let report;

async function checkInstalledIncrementalQuery() {
  const {
    buildSchema,
    experimentalExecuteIncrementally,
    GraphQLDeferDirective,
    GraphQLSchema,
    GraphQLStreamDirective,
    isObjectType,
  } = graphqlLanguage;
  const baseSchema = buildSchema(
    "type Query { board(initial: ID!): Board! } type Board { id: ID!, detail: String! } type Mutation { revise(initial: ID!): String! }",
  );
  const schema = new GraphQLSchema({
    ...baseSchema.toConfig(),
    directives: [...baseSchema.getDirectives(), GraphQLDeferDirective, GraphQLStreamDirective],
  });
  const board = schema.getType("Board");
  const boardField = schema.getQueryType()?.getFields().board;

  const reviseField = schema.getMutationType()?.getFields().revise;

  if (!isObjectType(board) || !boardField || !reviseField)
    throw new Error("Missing incremental fixture fields");

  let release = () => {};
  const gate = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  let queryCalls = 0;
  let deferredCalls = 0;
  let mutationCalls = 0;
  let detail = "resolved";
  /** @type {string[]} */
  const received = [];

  reviseField.resolve = (_source, { initial }) => {
    mutationCalls += 1;
    detail = "updated " + initial;
    return detail;
  };

  boardField.resolve = (_source, { initial }) => {
    queryCalls += 1;
    return { id: initial };
  };

  const detailField = board.getFields().detail;

  if (!detailField) throw new Error("Missing the deferred Board.detail field");
  detailField.resolve = async () => {
    deferredCalls += 1;
    await gate;
    return detail;
  };
  const server = createServer(async (request, response) => {
    try {
      let body = "";

      request.setEncoding("utf8");
      for await (const chunk of request) body += chunk;
      const input = JSON.parse(body);

      assert.deepEqual(input.variables, { initial: "installed" });
      received.push(input.operationName);
      const result = await experimentalExecuteIncrementally({
        schema,
        document: parse(input.query),
        variableValues: input.variables,
      });

      if (input.operationName === "Revise") {
        assert.ok(!("initialResult" in result));
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(result));
        return;
      }

      assert.equal(input.operationName, "Board");
      if (!("initialResult" in result)) throw new Error("Expected a deferred GraphQL response");
      response.writeHead(200, {
        "content-type": 'multipart/mixed; boundary="graphql"; incrementalSpec=v0.2',
      });
      response.write(
        `--graphql\r\nContent-Type: application/json; charset=utf-8\r\n\r\n${JSON.stringify(result.initialResult)}\r\n--graphql\r\n`,
      );

      for await (const next of result.subsequentResults) {
        response.write(
          `Content-Type: application/json; charset=utf-8\r\n\r\n${JSON.stringify(next)}\r\n--graphql${next.hasNext ? "\r\n" : "--\r\n"}`,
        );
      }

      response.end();
    } catch (error) {
      response.destroy(error instanceof Error ? error : new Error(String(error)));
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(undefined));
  });
  const address = server.address();

  if (!address || typeof address === "string")
    throw new Error("Missing incremental server address");

  const client = createGraphQLClient({
    link: new HttpLink({ uri: `http://127.0.0.1:${address.port}/graphql` }),
    experimentalIncremental: { profile: "graphql17-v0.2" },
  });
  const document =
    /** @type {import("@apollo/client").TypedDocumentNode<IncrementalData, { initial: string }>} */ (
      parse(
        'query Board($initial: ID!) { board(initial: $initial) { id ... @defer(label: "detail") { detail } } }',
      )
    );
  const query = client.query({
    name: "installed-incremental",
    document,
    key: ({ initial }) => initial,
  });
  const revisionDocument =
    /** @type {import("@apollo/client").TypedDocumentNode<{ revise: string }, { initial: string }>} */ (
      parse("mutation Revise($initial: ID!) { revise(initial: $initial) }")
    );
  const revise = client.mutation({
    name: "installed-revise",
    document: revisionDocument,
    affects: [affects(query, { select: ({ initial }) => ({ initial }), on: "revalidate" })],
  });
  const contract = defineContract({
    namespace: "installed-incremental",
    operations: { query, revise },
  });
  const graph = createGraph({ contract });
  const imported = withAeolia(graph, contract);
  const window = new Window({ url: "https://installed-incremental.test/" });
  /** @type {ReturnType<typeof imported.query> | undefined} */
  let view;
  /** @type {ReturnType<typeof imported.revise> | undefined} */
  let task;
  /** @type {{ value: () => boolean, status: () => string } | undefined} */
  let progress;
  let notifyStreaming = () => {};
  const streaming = new Promise((resolve) => {
    notifyStreaming = () => resolve(undefined);
  });
  const Consumer = defineComponent((owner) => {
    const api = /** @type {typeof imported} */ (bindImported(owner, imported));

    view = api.query({ initial: "installed" });
    task = api.revise();
    progress = view.project({
      kind: "reduce",
      initial: false,
      step(previous, value) {
        if (value.dataState === "streaming") {
          assert.equal(value.data?.board?.id, "installed");
          notifyStreaming();
        }

        return previous || value.dataState === "streaming";
      },
    });
    return text(owner, () => "installed incremental consumer");
  });
  const application = mount(
    /** @type {Element} */ (/** @type {unknown} */ (window.document.body)),
    Consumer,
    {},
  );

  try {
    if (!view || !progress || !task)
      throw new Error("The installed component did not bind its query");

    const ready = view.ready;

    await Promise.race([
      streaming,
      ready.then(() => {
        throw new Error("Installed query completed before streaming");
      }),
    ]);
    const streamingBeforeCompletion = progress.value();

    release();
    const result = await ready;

    const first = {
      caller: "hesperia-bound",
      streamingBeforeCompletion,
      finalData: result.data,
      finalStatus: progress.status(),
      queryCalls,
      deferredCalls,
    };
    const source = view.source;

    if (!source) throw new Error("The installed Query lost its Store");
    assert.equal(source.key, "installed");
    let refreshed = () => {};
    const update = new Promise((resolve) => {
      refreshed = () => resolve(undefined);
    });
    const stop = subscribe(source.value, (value) => {
      if (value?.data?.board.detail === "updated installed") refreshed();
    });

    try {
      const write = await task.run({ initial: "installed" });

      assert.equal(write.data?.revise, "updated installed");
      await update;
      const next = await view.ready;

      assert.equal(view.source, source);
      assert.equal(view.key, "installed");
      assert.deepEqual(received, ["Board", "Revise", "Board"]);
      return {
        ...first,
        refresh: {
          result: write.data.revise,
          key: view.key,
          data: next.data,
          queryCalls,
          deferredCalls,
          mutationCalls,
          received,
        },
      };
    } finally {
      stop();
    }
  } finally {
    release();
    application.dispose();
    graph.dispose();
    client.stop();
    window.close();
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve(undefined))),
    );
  }
}

async function checkNativeCacheContract() {
  const cache = new InMemoryCache();
  const nativeCacheClient = createGraphQLClient({
    link: new HttpLink({ uri: graphqlUrl }),
    nativeCache: { cache },
  });
  const query = nativeCacheClient.query({
    name: "installed-runtime.cache-registration",
    document: partialDocument,
    key: () => "cached-partial",
    validation: {
      output: {
        "~standard": {
          version: 1,
          vendor: "installed-consumer",
          validate(value) {
            const data =
              typeof value === "object" && value !== null ? Reflect.get(value, "data") : undefined;
            const partial =
              typeof data === "object" && data !== null ? Reflect.get(data, "partial") : undefined;
            const ok =
              typeof partial === "object" && partial !== null
                ? Reflect.get(partial, "ok")
                : undefined;

            return typeof ok === "string"
              ? { value: `bound:${ok}` }
              : { issues: [{ message: "Expected partial.ok" }] };
          },
        },
      },
    },
  });
  const contract = defineContract({ namespace: "installed-cache", operations: { query } });
  const graph = createGraph({ contract });
  const imported = withAeolia(graph, contract);
  const window = new Window({ url: "https://installed-graphql.test/" });
  /** @type {{ view?: ReturnType<typeof imported.query> }} */
  const binding = {};
  /** @type {import("hesperia/runtime").MountedApplication | undefined} */
  let application;
  /** @type {(() => void) | undefined} */
  let stopRawObservation;

  try {
    const raw = graph.api.query({});
    const envelope = await raw.ready;

    assert.equal(envelope.data?.partial.ok, "partial-ok");
    assert.equal(envelope.errors?.[0]?.message, "fixture partial field failure");
    cache.writeQuery({
      query: partialDocument,
      variables: {},
      data: { partial: { ok: "external-cache", broken: null } },
    });
    const rawUnchangedBeforeMount = raw.value.get() === envelope;

    assert.equal(rawUnchangedBeforeMount, true);

    const diff = cache.diff({ query: partialDocument, variables: {}, optimistic: false });
    const cacheData = diff.result?.partial?.ok;

    assert.equal(diff.complete, true);
    assert.equal(cacheData, "external-cache");

    const Consumer = defineComponent((owner) => {
      const api = /** @type {typeof imported} */ (bindImported(owner, imported));
      const view = api.query({});

      binding.view = view;

      return text(owner, () => view.value() ?? "pending");
    });

    application = mount(
      /** @type {Element} */ (/** @type {unknown} */ (window.document.body)),
      Consumer,
      {},
      { dataBinding: { application: createDataApplication(), security: () => ({ kind: "none" }) } },
    );

    const view = binding.view;

    if (!view) throw new Error("The installed Hesperia component did not bind its query");

    const source = view.source;

    if (!source) throw new Error("The installed Hesperia query has no acquired source");

    assert.equal(source.value, raw.value);

    /** @type {PromiseWithResolvers<import("@hesperia/graphql").GraphQLResult<PartialData>>} */
    const initialCacheValue = Promise.withResolvers();
    /** @type {PromiseWithResolvers<import("@hesperia/graphql").GraphQLResult<PartialData>>} */
    const externalValue = Promise.withResolvers();

    stopRawObservation = subscribe(source.value, (value) => {
      if (value?.data?.partial.ok === "external-cache") initialCacheValue.resolve(value);
      if (value?.data?.partial.ok === "external-bound-cache") externalValue.resolve(value);
    });

    const initialPublished = await initialCacheValue.promise;

    assert.equal(raw.value.get(), initialPublished);
    assert.equal(await view.ready, "bound:external-cache");

    cache.writeQuery({
      query: partialDocument,
      variables: {},
      data: { partial: { ok: "external-bound-cache", broken: null } },
    });

    const published = await externalValue.promise;

    await application.settled();

    const activeRawUpdated = raw.value.get() === published && published !== envelope;

    assert.equal(activeRawUpdated, true);
    assert.equal(view.source, source);
    assert.equal(source.value.get(), published);
    assert.equal(await source.ready, published);
    assert.equal(published.errors, undefined);
    assert.equal(await view.ready, "bound:external-bound-cache");
    assert.equal(view.value(), "bound:external-bound-cache");
    assert.equal(view.observationIssue(), undefined);
    assert.equal(window.document.body.textContent, "bound:external-bound-cache");

    return {
      rawEnvelope: true,
      rawUnchangedBeforeMount,
      activeRawUpdated,
      cacheData,
      boundValue: view.value(),
      renderedValue: window.document.body.textContent,
    };
  } finally {
    stopRawObservation?.();
    application?.dispose();
    graph.dispose();
    nativeCacheClient.stop();
    window.close();
  }
}

async function checkBorrowedQueryRetirement() {
  const window = new Window({ url: "https://installed-borrowed-query.test/" });
  const heldContainer = window.document.createElement("div");
  const siblingContainer = window.document.createElement("div");

  window.document.body.append(heldContainer, siblingContainer);

  /** @type {PromiseWithResolvers<string>} */
  const original = Promise.withResolvers();
  /** @type {PromiseWithResolvers<AbortSignal>} */
  const originalStarted = Promise.withResolvers();
  /** @type {PromiseWithResolvers<string>} */
  const siblingResult = Promise.withResolvers();
  /** @type {PromiseWithResolvers<void>} */
  const siblingStarted = Promise.withResolvers();
  /** @type {string[]} */
  const calls = [];
  const definition = createQuery({
    name: "installed-borrowed-query",
    key: (/** @type {string} */ input) => "installed-borrowed-query/" + input,
    fetch(input, { abortSignal }) {
      calls.push(input);

      if (input === "held") {
        originalStarted.resolve(abortSignal);

        return original.promise;
      }

      if (input === "sibling") {
        siblingStarted.resolve();

        return siblingResult.promise;
      }

      return Promise.resolve("value:" + input);
    },
  });
  const query = registerNativeQueryProfile(definition, {
    output: {
      "~standard": {
        version: 1,
        vendor: "installed-borrowed-query",
        validate: (/** @type {unknown} */ value) =>
          typeof value === "string" ? { value } : { issues: [{ message: "Expected text" }] },
      },
    },
  });
  const contract = defineContract({
    namespace: "installed-borrowed-query",
    operations: { query },
  });
  const graph = createGraph({ contract });
  const imported = withAeolia(graph, contract);

  /**
   * @typedef {{
   *   api?: typeof imported,
   *   view?: ReturnType<typeof imported.query>
   * }} QueryBinding
   */

  /** @type {QueryBinding} */
  const firstBinding = {};
  /** @type {QueryBinding} */
  const siblingBinding = {};
  /** @type {import("hesperia/runtime").MountedApplication | undefined} */
  let first;
  /** @type {import("hesperia/runtime").MountedApplication | undefined} */
  let sibling;
  /** @type {unknown[]} */
  const failures = [];
  let observation;

  /**
   * @param {Element} container
   * @param {string} input
   * @param {QueryBinding} binding
   * @param {AbortSignal} [abortSignal]
   */
  function mountQuery(container, input, binding, abortSignal) {
    const Consumer = defineComponent((owner) => {
      const api = /** @type {typeof imported} */ (bindImported(owner, imported));
      const view = abortSignal ? api.query(input, { abortSignal }) : api.query(input);

      binding.api = api;
      binding.view = view;

      return text(owner, () => view.value() ?? "pending");
    });

    return mount(
      container,
      Consumer,
      {},
      {
        dataBinding: { application: createDataApplication(), security: () => ({ kind: "none" }) },
      },
    );
  }

  try {
    const caller = new AbortController();

    first = mountQuery(
      /** @type {Element} */ (/** @type {unknown} */ (heldContainer)),
      "held",
      firstBinding,
      caller.signal,
    );

    const held = firstBinding.view;

    if (!held) throw new Error("The installed first component did not acquire its Query");

    assert.equal(held.graph, graph.id);

    const readiness = held.ready.then(
      () => ({ status: "fulfilled", name: undefined }),
      (/** @type {unknown} */ reason) => ({
        status: "rejected",
        name: reason instanceof Error ? reason.name : undefined,
      }),
    );
    const originalSignal = await originalStarted.promise;

    sibling = mountQuery(
      /** @type {Element} */ (/** @type {unknown} */ (siblingContainer)),
      "sibling",
      siblingBinding,
    );

    const live = siblingBinding.view;
    const siblingApi = siblingBinding.api;

    if (!live || !siblingApi)
      throw new Error("The installed sibling component did not bind its Query");

    assert.equal(live.graph, graph.id);

    const siblingReady = live.ready;

    void siblingReady.catch(() => undefined);
    await siblingStarted.promise;

    const nextTurn = () => new Promise((resolve) => setImmediate(() => resolve(undefined)));

    assert.equal(await Promise.race([readiness, nextTurn()]), undefined);
    const close = first.dispose(new Error("Close the installed Query view"));
    let closeSettled = false;

    void close.then(
      () => {
        closeSettled = true;
      },
      () => {
        closeSettled = true;
      },
    );

    const outcome = await Promise.race([readiness, nextTurn()]);

    assert.ok(outcome);
    assert.equal(outcome.status, "rejected");
    assert.equal(outcome.name, "AbortError");
    assert.equal(closeSettled, false);
    const abortedAtViewClose = originalSignal.aborted;

    assert.equal(abortedAtViewClose, false);
    const reason = new Error("Cancel the installed caller's original request");

    caller.abort(reason);
    assert.equal(originalSignal.aborted, true);
    assert.equal(originalSignal.reason, reason);

    siblingResult.resolve("value:sibling");

    const whileHeld = await siblingReady;

    assert.equal(whileHeld, "value:sibling");
    await sibling.settled();

    const renderedSibling = siblingContainer.textContent;
    const closeSettledBeforeRelease = closeSettled;

    assert.equal(renderedSibling, "value:sibling");
    assert.equal(closeSettledBeforeRelease, false);
    assert.deepEqual(calls, ["held", "sibling"]);

    original.resolve("original provider finished");
    await close;

    const callerOutcome = outcome.status;
    const afterClose = await siblingApi.query("after-close").ready;

    assert.equal(callerOutcome, "rejected");
    assert.equal(afterClose, "value:after-close");
    assert.deepEqual(calls, ["held", "sibling", "after-close"]);

    observation = {
      callerOutcome,
      callerError: outcome.name,
      abortedAtViewClose,
      providerAborted: originalSignal.aborted,
      providerReasonPreserved: originalSignal.reason === reason,
      closeSettledBeforeRelease,
      whileHeld,
      renderedSibling,
      afterClose,
      calls,
    };
  } catch (cause) {
    failures.push(cause);
  }

  original.resolve("released during cleanup");
  siblingResult.resolve("released during cleanup");

  const disposal = await Promise.allSettled([
    Promise.resolve().then(() => first?.dispose()),
    Promise.resolve().then(() => sibling?.dispose()),
  ]);

  for (const result of disposal) {
    if (result.status === "rejected") failures.push(result.reason);
  }

  try {
    await graph.retire();
  } catch (cause) {
    failures.push(cause);
  }

  try {
    await window.happyDOM.close();
  } catch (cause) {
    failures.push(cause);
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1)
    throw new AggregateError(failures, "The installed borrowed Query or its cleanup failed");

  assert.ok(observation);
  return observation;
}

async function checkInstalledSynchronousOptimism() {
  /** @typedef {{ __typename: "MutationState", id: string, shade: string, revision: number }} ColorState */
  /** @typedef {{ state: ColorState, gate: string }} ColorData */
  const query =
    /** @type {import("@apollo/client").TypedDocumentNode<{ state: { __typename: "MutationState", id: string, shade: string, revision: number }, gate: string }, { gateId: string }>} */ (
      parse(
        "query InstalledCurrentColor($gateId: ID!) { state { __typename id shade: color revision } gate(id: $gateId) }",
      )
    );
  const mutation =
    /** @type {import("@apollo/client").TypedDocumentNode<{ writeAtGate: { __typename: "MutationState", id: string, paint: string } }, { id: string }>} */ (
      parse(
        "mutation InstalledConfirmColor($id: ID!) { writeAtGate(id: $id) { __typename id paint: color } }",
      )
    );

  /** @param {boolean} edit */
  async function run(edit, checkOrder = 0) {
    const session = checkOrder
      ? "installed-sync-checked-" + checkOrder
      : edit
        ? "installed-sync-edit"
        : "installed-sync-pair";
    const variables = { gateId: "installed-sync-refresh" };
    const cache = new graphqlRoot.GraphQLNativeOptimismCache();
    /** @type {Array<{ name: string | undefined, data: unknown }>} */
    const replies = [];
    let refreshReceived = false;
    let nativeOrdinal = 0;
    /** @type {PromiseWithResolvers<boolean>} */
    const forwardRefresh = Promise.withResolvers();
    /** @type {{ query?: { origin: "hesperia", ordinal: number, data: unknown }, returned?: boolean }} */
    const receipts = {};
    const audit = new ApolloLink((operation, forward) => {
      if (!forward) throw new Error("Missing HTTP link");
      return forward(operation).pipe(
        rxjs.tap((result) => {
          replies.push({ name: operation.operationName, data: structuredClone(result.data) });
        }),
      );
    });
    const link = ApolloLink.from([
      audit,
      new HttpLink({ uri: graphqlUrl, headers: { "x-fixture-session": session } }),
    ]);
    const nativeRequests = new ApolloLink((operation, forward) => {
      if (!forward) throw new Error("Missing native HTTP link");

      if (
        operation.operationName !== "InstalledCurrentColor" ||
        operation.variables.gateId !== variables.gateId ||
        Object.keys(operation.variables).length !== 1
      )
        return forward(operation);

      const ordinal = ++nativeOrdinal;
      const response =
        edit && ordinal === 2
          ? rxjs
              .from(forwardRefresh.promise)
              .pipe(rxjs.mergeMap((allowed) => (allowed ? forward(operation) : rxjs.EMPTY)))
          : forward(operation);

      return response.pipe(
        rxjs.tap((result) => {
          if (edit && ordinal === 2) {
            refreshReceived = true;
            receipts.query = { origin: "hesperia", ordinal, data: structuredClone(result.data) };
          }
        }),
      );
    });
    const client = createGraphQLClient({
      link: ApolloLink.from([
        nativeRequests,
        audit,
        new HttpLink({ uri: graphqlUrl, headers: { "x-fixture-session": session } }),
      ]),
      nativeCache: { cache, ...(edit ? { fetchPolicy: "network-only" } : {}) },
    });
    const actualClient = new ApolloClient({ cache, link, queryDeduplication: false });
    let peerRequests = 0;
    const peerClient = checkOrder
      ? createGraphQLClient({
          link: ApolloLink.from([
            new ApolloLink((operation, forward) => {
              peerRequests++;
              if (!forward) throw new Error("Missing checked peer HTTP link");
              return forward(operation);
            }),
            link,
          ]),
          nativeCache: { cache, fetchPolicy: "cache-first" },
        })
      : client;
    const select = () => variables;
    /** @param {{ data: ColorData }} current @param {{ id: string }} input */
    const predict = (current, input) => ({
      ...current,
      data: {
        ...current.data,
        state: {
          ...current.data.state,
          ...(input.id.endsWith("-a") ? { shade: "blue" } : { revision: -1 }),
        },
      },
    });
    const readRaw = () => binding.view?.source?.value.get();
    /** @param {import("@hesperia/graphql").GraphQLResult<ColorData> | undefined} current @param {{ id: string }} input */
    const rawOptimistic = (current, input) => {
      if (!current?.data) throw new Error("Missing committed installed Query");
      return predict(/** @type {{ data: ColorData }} */ (current), input);
    };
    const validationGates = [Promise.withResolvers(), Promise.withResolvers()];
    const validationStarted = [Promise.withResolvers(), Promise.withResolvers()];
    const validationIssues = [{ message: "Installed checked consumer denied the result" }];
    const validationCalls = [0, 0];
    const refreshedStarted = [Promise.withResolvers(), Promise.withResolvers()];
    const newerGates = [Promise.withResolvers(), Promise.withResolvers()];
    const newerStarted = [Promise.withResolvers(), Promise.withResolvers()];
    const newerCalls = [0, 0];
    /** @type {Array<Promise<unknown>>} */
    const olderResults = [];
    /** @type {Array<Promise<{ value: import("@hesperia/graphql").GraphQLResult<ColorData> }> | undefined>} */
    const refreshedResults = [undefined, undefined];
    /** @param {number} index @param {import("@hesperia/graphql").GraphQLResult<ColorData>} value */
    const validateOverlapping = (index, value) => {
      const item = value.data?.state;

      if (item?.shade !== "red" || ![-1, 2, 102].includes(item.revision)) return { value };

      if (item.revision === 102) {
        assert.equal(++newerCalls[index], 1);
        newerStarted[index].resolve();
        return newerGates[index].promise.then(() => ({ value }));
      }

      if (item.revision === -1) {
        assert.equal(++validationCalls[index], 1);
        validationStarted[index].resolve();
      } else refreshedStarted[index].resolve();

      const original = validationGates[index].promise.then(() => {
        if ((checkOrder - 4) % 2 === 0 ? index === 1 : index === 0)
          throw new Error("Late superseded validation");

        return { value };
      });

      if (item.revision === 2) {
        assert.equal(refreshedResults[index], undefined);
        refreshedResults[index] = original;
      }

      olderResults.push(original);
      void original.catch(() => undefined);
      return original;
    };
    /** @type {Array<Promise<unknown> | undefined>} */
    const validationResults = [];
    let secondRenders = 0;
    let checkedWatchDeliveries = 0;
    /** @type {number | undefined} */
    let readingView;
    /** @template T @param {number} index @param {() => T} read @returns {T} */
    const readView = (index, read) => {
      const previous = readingView;

      readingView = index;

      try {
        return read();
      } finally {
        readingView = previous;
      }
    };
    /** @template T @param {Promise<T>} promise @param {string} description */
    const bounded = async (promise, description) => {
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let timeout;

      try {
        return await Promise.race([
          promise,
          new Promise((_, reject) => {
            timeout = setTimeout(
              () => reject(new Error("Timed out waiting for " + description)),
              8_000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timeout);
      }
    };
    /** @param {number} index @param {import("@hesperia/graphql").GraphQLResult<ColorData>} envelope */
    const validateChecked = (index, envelope) => {
      if (checkOrder >= 4) return validateOverlapping(index, envelope);

      if (envelope.data?.state.shade !== "red" || envelope.data.state.revision !== -1)
        return { value: envelope };

      if (++validationCalls[index] !== 1)
        throw new Error("Repeated validation for checked caller " + index);

      validationStarted[index].resolve();
      const result = validationGates[index].promise.then(() =>
        index === 0 ? { value: envelope } : { issues: validationIssues },
      );

      validationResults[index] = result;
      return result;
    };
    const state = client.query({
      name: "installed-sync-color.state",
      document: query,
      key: () => "installed-sync-color",
      ...(checkOrder
        ? {
            validation: {
              output: {
                "~standard": {
                  version: /** @type {const} */ (1),
                  vendor: "installed-independent-color",
                  /** @param {unknown} value */
                  validate(value) {
                    const envelope =
                      /** @type {import("@hesperia/graphql").GraphQLResult<ColorData>} */ (value);

                    return validateChecked(0, envelope);
                  },
                },
              },
            },
          }
        : {}),
    });
    const source = client.mutation({
      name: "installed-sync-color.write",
      document: mutation,
      affects: [affects(state, { select, on: "revalidate", optimistic: rawOptimistic })],
    });
    const finish = Promise.withResolvers();
    const confirming = Promise.withResolvers();
    /** @type {object | undefined} */
    let selectedWatch;
    let atConfirmation;
    /** @type {{ view?: ReturnType<typeof imported.state>, second?: ReturnType<typeof imported.state>, secondOwner?: import("hesperia/runtime").Owner, originalPeer?: ReturnType<typeof imported.state>, originalPeerOwner?: import("hesperia/runtime").Owner }} */
    const binding = {};
    const display = () => cache.readQuery({ query, variables, optimistic: true })?.state;
    /** @type {Array<{ source: string, boundary: string, revisions: Array<number | undefined> }>} */
    const samples = [];
    /** @type {Array<{ boundary: string, payload: unknown, revisions: Array<number | undefined> }>} */
    const mountedSamples = [];
    let observeRefresh = false;
    let editBoundary = "before";
    /** @type {Array<{ source: string, cache: ColorState | undefined, raw: ColorState | undefined, secondRaw: ColorState | undefined, statuses: Array<string | undefined>, values: Array<unknown> }>} */
    const editDeliveries = [];
    /** @type {Array<{ source: string, cache: unknown, raw: unknown, mounted: unknown, second: unknown, status: unknown, secondStatus: unknown }>} */
    const outward = [];
    /** @type {Array<{ phase: string, payload: unknown, current: Array<number | undefined> }>} */
    const watchNotifications = [];
    let armed = false;
    /** @param {string} source */
    const observeDelivery = (source) => {
      if (checkOrder >= 4 && editBoundary === "editing") {
        editDeliveries.push({
          source,
          cache: structuredClone(display()),
          raw: structuredClone(readRaw()?.data?.state),
          secondRaw: structuredClone(binding.second?.source?.value.get()?.data?.state),
          statuses: [
            readView(0, () => binding.view?.status()),
            readView(1, () => binding.second?.status()),
          ],
          values: [
            readView(0, () => binding.view?.value()),
            readView(1, () => binding.second?.value()),
          ],
        });
      }

      if (armed) {
        if (checkOrder) {
          assert.deepEqual(readRaw()?.data?.state, display());
          assert.deepEqual(binding.second?.source?.value.get()?.data?.state, display());

          assert.equal(
            readView(0, () => binding.view?.value()),
            undefined,
          );
          assert.equal(
            readView(0, () => binding.view?.status()),
            "validating",
          );
          assert.equal(
            readView(1, () => binding.second?.value()),
            undefined,
          );
          assert.equal(
            readView(1, () => binding.second?.status()),
            "validating",
          );
        }

        outward.push({
          source,
          cache: structuredClone(display()),
          raw: structuredClone(readRaw()?.data?.state),
          mounted: structuredClone(readView(0, () => binding.view?.value()?.data?.state)),
          second: structuredClone(readView(1, () => binding.second?.value()?.data?.state)),
          status: readView(0, () => binding.view?.status()),
          secondStatus: readView(1, () => binding.second?.status()),
        });
      }
    };
    /** @param {string} source */
    const sample = (source) => {
      samples.push({
        source,
        boundary: editBoundary,
        revisions: [
          readRaw()?.data?.state.revision,
          binding.view?.value()?.data?.state.revision,
          display()?.revision,
        ],
      });
    };
    const driver = graphqlRoot.createGraphQLNativeOptimismDirectCacheDriver({
      cache,
      source,
      client: actualClient,
      optimistic(target, input) {
        const prior = target.readQuery({ query, variables, optimistic: true });

        if (!prior) throw new Error("Missing normalized installed Query");
        target.writeQuery({ query, variables, data: predict({ data: prior }, input).data });
      },
      options: {
        refetchQueries: ["InstalledCurrentColor"],
        onQueryUpdated(watch) {
          if (watch !== selectedWatch) return false;
          observeDelivery("onQueryUpdated");
          atConfirmation = {
            cache: display(),
            raw: readRaw()?.data?.state,
            mounted: binding.view?.value()?.data?.state,
          };
          confirming.resolve();
          return finish.promise;
        },
      },
    });
    const writer = graphqlRoot.createGraphQLNativeOptimismWriter({
      cache,
      source,
      driver,
      effect: { query: state, select, rawOptimistic },
    });
    const contract = defineContract({
      namespace: "installed-sync-color",
      operations: { state, source, carrier: writer.definition },
    });
    const graph = graphqlRoot.createGraphQLNativeOptimismGraph({ contract });
    const imported = withAeolia(graph, contract);
    const secondContract = checkOrder
      ? defineContract({
          namespace: "installed-sync-color-second",
          operations: {
            state: peerClient.query({
              name: "installed-sync-color.second-state",
              document: query,
              key: () => "installed-sync-color",
              validation: {
                output: {
                  "~standard": {
                    version: /** @type {const} */ (1),
                    vendor: "installed-independent-color-second",
                    /** @param {unknown} input */
                    validate(input) {
                      return validateChecked(
                        1,
                        /** @type {import("@hesperia/graphql").GraphQLResult<ColorData>} */ (input),
                      );
                    },
                  },
                },
              },
            }),
          },
        })
      : contract;
    const secondGraph = checkOrder
      ? graphqlRoot.createGraphQLNativeOptimismGraph({ contract: secondContract })
      : graph;
    const secondImported = checkOrder ? withAeolia(secondGraph, secondContract) : imported;
    const window = new Window({ url: "https://installed-sync-color.test/" });
    /** @type {import("hesperia/runtime").Owner | undefined} */
    let owner;
    /** @type {import("hesperia/runtime").MountedApplication | undefined} */
    let application;
    /** @type {import("hesperia/runtime").MountedApplication | undefined} */
    let secondApplication;
    /** @type {import("hesperia/runtime").MountedApplication | undefined} */
    let originalPeerApplication;
    /** @type {import("hesperia/runtime").MountedApplication | undefined} */
    let foreignApplication;
    /** @type {(() => void) | undefined} */
    let stopAdmissionProbe;
    let watching;
    /** @type {(() => void) | undefined} */
    let stopRaw;
    /** @type {(() => void) | undefined} */
    let stopBound;
    /** @type {(() => void) | undefined} */
    let stopSecondBound;
    /** @type {(() => void) | undefined} */
    let stopCache;
    /** @type {(() => void) | undefined} */
    let stopOther;
    const abortA = new AbortController();
    const abortB = new AbortController();
    const joins = [];
    const failures = [];
    let observed;
    let edited = false;
    const aId = edit ? "installed-color-edit-a" : "installed-color-pair-a";
    const bId = "installed-color-pair-b";
    /** @param {string} id @param {string} phase @param {number} [count] */
    const waitGate = async (id, phase, count = 1) => {
      const url = new URL(controlUrl + "/wait");

      for (const [key, value] of Object.entries({ gate: id, phase, count: String(count), session }))
        url.searchParams.set(key, value);

      const response = await fetch(url, { signal: AbortSignal.timeout(8_000) });

      assert.equal(response.status, 200);
      return response.json();
    };
    /** @param {string} id @param {boolean} [cleanup] */
    const release = async (id, cleanup = false) => {
      const url = new URL(controlUrl + "/release");

      url.searchParams.set("gate", id);
      url.searchParams.set("session", session);
      const response = await fetch(url, { method: "POST", signal: AbortSignal.timeout(8_000) });

      if (!cleanup) assert.equal(response.status, 200);
    };

    try {
      const Consumer = defineComponent((consumer) => {
        owner = consumer;
        const api = /** @type {typeof imported} */ (bindImported(consumer, imported));

        binding.view = api.state(variables);
        return text(consumer, () => {
          const value = readView(0, () => binding.view?.value()?.data?.state);

          return value ? value.shade + "/" + value.revision : "pending";
        });
      });

      const Second = defineComponent((consumer) => {
        binding.secondOwner = consumer;
        const api = /** @type {typeof imported} */ (bindImported(consumer, secondImported));

        binding.second = api.state(variables);
        return text(consumer, () => {
          if (checkOrder === 3) secondRenders++;
          return readView(1, () => binding.second?.value()?.data?.state.shade) ?? "pending";
        });
      });

      const OriginalPeer = defineComponent((consumer) => {
        binding.originalPeerOwner = consumer;
        const api = /** @type {typeof imported} */ (bindImported(consumer, secondImported));

        binding.originalPeer = api.state(variables);
        return text(consumer, () => "");
      });

      application = mount(
        /** @type {Element} */ (/** @type {unknown} */ (window.document.body)),
        Consumer,
        {},
        {
          dataBinding: { application: createDataApplication(), security: () => ({ kind: "none" }) },
        },
      );
      const view = binding.view;

      if (!owner || !view) throw new Error("Missing mounted installed Query");
      await waitGate(variables.gateId, "started");
      await release(variables.gateId);
      const seed = (await view.ready)?.data;

      if (!seed) throw new Error("Missing installed seed");
      assert.equal(seed.state.shade, "red");
      cache.writeQuery({ query, variables, data: seed });

      if (checkOrder) {
        const peerDataApplication = createDataApplication();

        if (checkOrder === 3) {
          const originalPeerRoot = window.document.createElement("div");

          window.document.body.appendChild(originalPeerRoot);
          originalPeerApplication = mount(
            /** @type {Element} */ (/** @type {unknown} */ (originalPeerRoot)),
            OriginalPeer,
            {},
            {
              dataBinding: {
                application: peerDataApplication,
                security: () => ({ kind: "none" }),
              },
            },
          );
          if (!binding.originalPeer) throw new Error("Missing original peer provider");
          assert.deepEqual((await binding.originalPeer.ready)?.data, seed);
        }

        const secondRoot = window.document.createElement("div");

        window.document.body.appendChild(secondRoot);
        secondApplication = mount(
          /** @type {Element} */ (/** @type {unknown} */ (secondRoot)),
          Second,
          {},
          {
            dataBinding: {
              application: peerDataApplication,
              security: () => ({ kind: "none" }),
            },
          },
        );
        if (!binding.second) throw new Error("Missing second installed checked consumer");
        assert.deepEqual((await binding.second.ready)?.data, seed);

        if (!binding.second.source || binding.second.source === view.source)
          throw new Error("The checked peer did not acquire its own raw Store");

        assert.equal(peerRequests, 0, "The checked peer must read the seeded cache");
      }

      const raw = view.source;

      if (!raw) throw new Error("Missing mounted installed Query source");
      if (!seed) throw new Error("Missing installed seed");
      const committed = (source = raw) => {
        let value;
        const stop = aeolia.observeQueryCommits(source, (snapshot) => {
          if (snapshot.hasValue) value = snapshot.value.data?.state;
        });

        stop();
        return value;
      };

      if (checkOrder === 3) {
        const originalPeer = binding.originalPeer?.source;
        const peerStore = binding.second?.source;

        if (!originalPeer || !peerStore) throw new Error("Missing admitted peer Stores");

        assert.notEqual(originalPeer, peerStore);
        assert.equal(originalPeer.value, peerStore.value);

        const admitted = peerStore.value.get();

        assert.deepEqual(admitted?.data, seed);
        assert.deepEqual(committed(peerStore), seed.state);

        // Keep the same Graph, key and security. Only the application is foreign.
        const foreignRoot = window.document.createElement("div");
        /** @type {{ view?: ReturnType<typeof secondImported.state> }} */
        const foreign = {};
        const Foreign = defineComponent((consumer) => {
          const api = /** @type {typeof secondImported} */ (bindImported(consumer, secondImported));

          foreign.view = api.state(variables);
          return text(consumer, () => "");
        });

        let deliveries = 0;

        stopAdmissionProbe = subscribe(peerStore.value, () => {
          deliveries++;
        });
        const initialDeliveries = deliveries;

        window.document.body.appendChild(foreignRoot);
        foreignApplication = mount(
          /** @type {Element} */ (/** @type {unknown} */ (foreignRoot)),
          Foreign,
          {},
          {
            dataBinding: {
              application: createDataApplication(),
              security: () => ({ kind: "none" }),
            },
          },
        );
        if (!foreign.view) throw new Error("Missing foreign Query consumer");

        await assert.rejects(bounded(foreign.view.ready, "foreign Query admission"), {
          name: "RenderFault",
          kind: "query-environment-expired",
          message: "The raw Query Store belongs to another Data partition",
        });
        assert.equal(foreign.view.source, undefined);

        const closing = foreignApplication.dispose();

        foreignApplication = undefined;
        await bounded(closing, "foreign Query cleanup");

        assert.equal(peerRequests, 0, "The denied application must not fetch");
        assert.equal(deliveries, initialDeliveries, "Foreign admission must not publish");
        assert.equal(binding.originalPeer?.source, originalPeer);
        assert.equal(binding.second?.source, peerStore);
        assert.equal(peerStore.value.get(), admitted);
        assert.deepEqual(peerStore.value.get()?.data, seed);
        assert.deepEqual(committed(peerStore), seed.state);
        stopAdmissionProbe();
        stopAdmissionProbe = undefined;
      }

      // Exercise the packed contract against the actual mounted Store before
      // any writer starts. Each edit consumes a different publication witness.
      if (!edit && !checkOrder) {
        const { prepareQueryPrediction, predictionEditReceipt } = aeoliaContract;
        const layer = prepareQueryPrediction(raw, "7", (base, facts) => {
          if (!base?.data) throw new Error("Missing the installed projection base");

          return {
            ...base,
            data: { ...base.data, state: { ...base.data.state, revision: Number(facts) } },
          };
        });
        const opened = predictionEditReceipt();

        assert.equal(layer.install(opened), "installed");
        assert.equal(opened.installed, true);
        assert.equal(raw.value.get()?.data?.state.revision, 7);
        assert.deepEqual(committed(), seed.state);
        assert.deepEqual((await bounded(raw.ready, "installed committed seed"))?.data, seed);
        const replaced = predictionEditReceipt();

        assert.equal(layer.replace(0n, "8", replaced), "installed");
        assert.equal(replaced.installed, true);
        const stale = predictionEditReceipt();

        assert.equal(layer.remove(0n, stale), "refused");
        assert.equal(stale.installed, false);
        assert.equal(raw.value.get()?.data?.state.revision, 8);
        const withdrawn = predictionEditReceipt();

        assert.equal(layer.remove(1n, withdrawn), "removed");
        assert.equal(withdrawn.installed, true);
        assert.deepEqual(raw.value.get()?.data, seed);
        const detached = predictionEditReceipt();

        assert.equal(layer.remove(1n, detached), "unavailable");
        assert.equal(detached.installed, false);
        assert.deepEqual(committed(), seed.state);
        assert.deepEqual(display(), seed.state);
      }

      const enrollment = await graphqlRoot.enrollGraphQLNativeOptimismQuery(
        graph,
        owner,
        contract,
        "state",
        cache,
        raw,
      );
      const registered = writer.register(
        graph,
        owner,
        contract,
        {
          source: "source",
          carrier: "carrier",
          query: "state",
        },
        enrollment,
      );

      watching = actualClient.watchQuery({ query, variables, fetchPolicy: "cache-first" });
      selectedWatch = watching;
      const watchingReady = Promise.withResolvers();
      const subscription = watching.subscribe({
        next(result) {
          if (checkOrder === 3) checkedWatchDeliveries++;
          observeDelivery("watchNext");

          if (armed || (edit && observeRefresh))
            watchNotifications.push({
              phase: armed ? "confirmation" : !refreshReceived ? "awaiting" : editBoundary,
              payload: structuredClone(result.data?.state),
              current: [
                readRaw()?.data?.state.revision,
                view?.value()?.data?.state.revision,
                display()?.revision,
              ],
            });

          if (result.data?.state?.shade === "red") watchingReady.resolve();
        },
        error: watchingReady.reject,
      });

      stopOther = () => subscription.unsubscribe();
      await watchingReady.promise;
      stopCache = cache.watch({
        query,
        variables,
        optimistic: true,
        callback() {
          observeDelivery("cache");
          if (edited) sample("cache");
        },
      });
      const a = (await registered.prepare({ id: aId }, { abortSignal: abortA.signal })).start();
      /** @param {typeof a} operation */
      const observe = (operation) =>
        Promise.allSettled([
          operation.actual,
          operation.result,
          operation.raw,
          operation.retirement,
        ]);

      assert.ok(a.actual);
      assert.ok(a.retirement);
      const aJoined = observe(a);

      joins.push(aJoined);
      await waitGate(aId, "started");
      assert.deepEqual(display(), { ...seed.state, shade: "blue" });
      let b;
      let bJoined;

      {
        b = (await registered.prepare({ id: bId }, { abortSignal: abortB.signal })).start();
        assert.ok(b.actual);
        assert.ok(b.retirement);
        assert.notEqual(a.actual, b.actual);
        bJoined = observe(b);
        joins.push(bJoined);
        await waitGate(bId, "started");
        const both = { ...seed.state, shade: "blue", revision: -1 };

        assert.deepEqual(display(), both);
        assert.deepEqual(raw.value.get()?.data?.state, both);
        assert.deepEqual(view.value()?.data?.state, both);
      }
      /** @type {Array<ColorState | undefined>} */
      const rawNotifications = [];

      stopBound = subscribe(
        computed(() => readView(0, () => view.value())),
        (value) => {
          observeDelivery("mounted");

          if (edit && observeRefresh)
            mountedSamples.push({
              boundary: !refreshReceived ? "awaiting" : editBoundary,
              payload: structuredClone(value?.data?.state),
              revisions: [
                view.value()?.data?.state.revision,
                readRaw()?.data?.state.revision,
                display()?.revision,
              ],
            });
        },
      );

      if (checkOrder >= 4 && binding.second) {
        const second = binding.second;

        stopSecondBound = subscribe(
          computed(() => readView(1, () => second.value())),
          () => {
            if (editBoundary === "editing") observeDelivery("secondMounted");
          },
        );
      }

      stopRaw = subscribe(raw.value, (envelope) => {
        observeDelivery("raw");

        if (!edit) {
          rawNotifications.push(envelope?.data?.state);
          return;
        }

        if (edited) {
          sample("store");
          return;
        }

        if (envelope?.data?.state.revision !== 2) return;
        edited = true;
        sample("refresh");
        if (checkOrder >= 4) return;
        editBoundary = "editing";
        const data = cache.readQuery({ query, variables, optimistic: false });

        if (!data) throw new Error("Missing refreshed Apollo base");
        cache.writeQuery({
          query,
          variables,
          data: { ...data, state: { ...data.state, revision: 102 } },
        });
        editBoundary = "accepted";
        sample("returned");
        receipts.returned = true;
      });
      armed = true;
      await release(aId);
      await bounded(confirming.promise, "mutation confirmation");
      const expectedWrite = { __typename: "MutationState", id: seed.state.id, paint: "red" };

      assert.deepEqual(
        replies.filter((r) => r.name === "InstalledConfirmColor").map((r) => r.data),
        [{ writeAtGate: expectedWrite }],
      );
      const remaining = { ...seed.state, shade: "red", revision: -1 };

      {
        assert.deepEqual(atConfirmation, {
          cache: remaining,
          raw: remaining,
          mounted: checkOrder ? undefined : remaining,
        });
        assert.deepEqual(committed(), seed.state);
        assert.ok(outward.length > 0);
        assert.ok(outward.some((event) => event.source === "onQueryUpdated"));

        for (const event of outward)
          assert.deepEqual(
            {
              cache: event.cache,
              raw: event.raw,
              mounted: event.mounted,
              second: event.second,
              status: event.status,
              secondStatus: event.secondStatus,
            },
            {
              cache: remaining,
              raw: remaining,
              mounted: checkOrder ? undefined : remaining,
              second: undefined,
              status: checkOrder ? "validating" : "ready",
              secondStatus: checkOrder ? "validating" : undefined,
            },
          );

        armed = false;

        if (checkOrder) {
          const second = binding.second;

          if (!second?.source) throw new Error("Missing second installed checked consumer");
          const peerStore = second.source;

          assert.deepEqual(committed(peerStore), seed.state);
          assert.deepEqual((await bounded(second.ready, "peer committed readiness"))?.data, seed);
          await bounded(
            Promise.all(validationStarted.map((gate) => gate.promise)),
            "both checked callers",
          );
          assert.deepEqual(validationCalls, [1, 1]);
          /** @param {typeof view} target @param {string} expected */
          const waitStatus = async (target, expected) => {
            const reached = Promise.withResolvers();
            const index = target === view ? 0 : 1;
            const stop = subscribe(
              computed(() => readView(index, () => target.status())),
              (status) => {
                if (status === expected) reached.resolve();
              },
            );

            try {
              await bounded(reached.promise, "checked caller status " + expected);
            } finally {
              stop();
            }
          };

          if (checkOrder >= 4) {
            if (!edit) throw new Error("Missing controlled refresh for overlapping validation");
            assert.equal(view.status(), "validating");
            assert.equal(second.status(), "validating");
            assert.equal(view.value(), undefined);
            assert.equal(second.value(), undefined);
            assert.deepEqual(second.source?.value.get()?.data?.state, remaining);
          } else if (checkOrder === 3) {
            const retiringOwner = binding.secondOwner;

            if (!retiringOwner) throw new Error("Missing second checked owner");
            assert.equal(view.status(), "validating");
            assert.equal(second.status(), "validating");
            assert.equal(view.value(), undefined);
            assert.equal(second.value(), undefined);
            assert.deepEqual(display(), remaining);
            assert.deepEqual(readRaw()?.data?.state, remaining);
            const originalValidation = validationResults[1];

            if (!originalValidation) throw new Error("Missing original second validation");
            // The first peer acquisition hosts the physical Watch shared with the
            // still-mounted checked caller. Its retirement must never expose the base.
            const firstPeer = binding.originalPeerOwner;
            const originalPeer = binding.originalPeer?.source;
            const peerStore = second.source;

            if (!firstPeer || !originalPeer || !peerStore)
              throw new Error("Missing the first provider on the shared peer Query");

            assert.notEqual(originalPeer, peerStore);
            assert.equal(originalPeer.value, peerStore.value);
            assert.deepEqual(peerStore.value.get()?.data?.state, remaining);
            /** @type {Array<ColorState | undefined>} */
            const peerDeliveries = [];
            const preparedBeforeClose = aeoliaContract.prepareQueryPrediction(
              originalPeer,
              "reserved",
              (base) => {
                if (!base) throw new Error("Missing the peer provider base");
                return base;
              },
            );
            const stopPeer = subscribe(peerStore.value, (value) => {
              peerDeliveries.push(value?.data?.state);
            });

            try {
              const retiring = firstPeer.dispose();

              assert.equal(firstPeer.signal.aborted, true);
              assert.deepEqual(peerStore.value.get()?.data?.state, remaining);
              await bounded(retiring, "first peer provider retirement");
              const expired = aeoliaContract.predictionEditReceipt();

              assert.equal(preparedBeforeClose.install(expired), "unavailable");
              assert.equal(expired.installed, false);
              assert.deepEqual(peerStore.value.get()?.data?.state, remaining);
              assert.deepEqual(committed(peerStore), seed.state);
              assert.equal(second.status(), "validating");
              assert.equal(second.value(), undefined);
              for (const delivered of peerDeliveries) assert.deepEqual(delivered, remaining);
            } finally {
              stopPeer();
            }

            const closing = retiringOwner.dispose(new Error("Retire the held checked owner"));

            void closing.catch(() => undefined);
            const rendersAtClose = secondRenders;

            validationGates[0]?.resolve();
            await waitStatus(view, "ready");
            assert.deepEqual(view.value()?.data?.state, remaining);
            assert.deepEqual(display(), remaining);
            assert.deepEqual(readRaw()?.data?.state, remaining);
            const rawAtRelease = rawNotifications.length;
            const watchAtRelease = checkedWatchDeliveries;

            validationGates[1]?.resolve();
            assert.deepEqual(await bounded(originalValidation, "retired original validation"), {
              issues: validationIssues,
            });
            await new Promise((resolve) => setImmediate(resolve));
            await bounded(closing, "retired checked owner cleanup");
            assert.equal(secondRenders, rendersAtClose);
            assert.equal(rawNotifications.length, rawAtRelease);
            assert.equal(checkedWatchDeliveries, watchAtRelease);
            assert.deepEqual(view.value()?.data?.state, remaining);
            assert.deepEqual(display(), remaining);
            assert.deepEqual(readRaw()?.data?.state, remaining);
            assert.deepEqual(validationCalls, [1, 1]);
          } else if (checkOrder === 1) {
            validationGates[0]?.resolve();
            await waitStatus(view, "ready");
            assert.equal(second.status(), "validating");
            validationGates[1]?.resolve();
          } else {
            validationGates[1]?.resolve();
            await waitStatus(second, "failed");
            assert.equal(view.status(), "validating");
            validationGates[0]?.resolve();
          }

          if (checkOrder < 3) {
            await waitStatus(view, "ready");
            await waitStatus(second, "failed");
            assert.deepEqual(view.value()?.data?.state, remaining);
            assert.equal(second.value(), undefined);
            const secondError = second.error();

            assert.ok(secondError instanceof Error);
            assert.equal(secondError.name, "OperationValidationError");
            assert.deepEqual(validationCalls, [1, 1]);
          }
        }

        abortB.abort(new DOMException("Discard pending revision", "AbortError"));
        assert.ok(bJoined);
        const outcomes = await bounded(bJoined, "sibling operation retirement");

        assert.deepEqual(
          outcomes.map((/** @type {PromiseSettledResult<unknown>} */ outcome) => outcome.status),
          ["rejected", "rejected", "rejected", "fulfilled"],
        );
        await waitGate(bId, "aborted");
        assert.deepEqual(display(), { ...seed.state, shade: "red" });
        assert.deepEqual(raw.value.get()?.data?.state, { ...seed.state, shade: "red" });
        assert.deepEqual(view.value()?.data?.state, { ...seed.state, shade: "red" });

        if (checkOrder && checkOrder !== 3) {
          const peer = binding.second?.source;

          if (!peer) throw new Error("Missing live checked peer after prediction withdrawal");
          assert.deepEqual(peer.value.get()?.data?.state, { ...seed.state, shade: "red" });
          assert.deepEqual(committed(peer), seed.state);
        }

        await release(bId);
        await waitGate(bId, "lateCompletion");
        assert.deepEqual(display(), { ...seed.state, shade: "red" });
        assert.deepEqual(raw.value.get()?.data?.state, { ...seed.state, shade: "red" });
        assert.deepEqual(view.value()?.data?.state, { ...seed.state, shade: "red" });
      }

      if (edit) {
        const stateUrl = new URL(controlUrl + "/state");

        stateUrl.searchParams.set("session", session);
        const response = await fetch(stateUrl);

        assert.equal(response.status, 200);
        const server = /** @type {{ revision: number, writes: string[] }} */ (
          await response.json()
        );

        assert.equal(server.revision, 2);
        assert.deepEqual(server.writes, [aId, bId]);
        forwardRefresh.resolve(true);
      }

      finish.resolve();
      await waitGate(variables.gateId, "started", 2);
      observeRefresh = true;
      const ready = edit ? view.ready : undefined;

      void ready?.catch(() => undefined);
      await release(variables.gateId);
      const outcomes = await bounded(aJoined, "original operation retirement");

      assert.deepEqual(
        outcomes.map((/** @type {PromiseSettledResult<unknown>} */ outcome) => outcome.status),
        ["fulfilled", "fulfilled", "fulfilled", "fulfilled"],
      );

      if (checkOrder >= 4) {
        const second = binding.second;

        if (!second) throw new Error("Missing second independently checked consumer");
        await bounded(
          Promise.all(refreshedStarted.map((gate) => gate.promise)),
          "both original refresh validations",
        );
        const refreshed = { ...seed.state, revision: 2 };

        assert.deepEqual(display(), refreshed);
        assert.deepEqual(readRaw()?.data?.state, refreshed);
        assert.deepEqual(second.source?.value.get()?.data?.state, refreshed);
        assert.equal(view.status(), "validating");
        assert.equal(second.status(), "validating");
        assert.equal(view.value(), undefined);
        assert.equal(second.value(), undefined);
        const data = cache.readQuery({ query, variables, optimistic: false });

        if (!data) throw new Error("Missing refreshed Apollo base");
        editBoundary = "editing";
        cache.writeQuery({
          query,
          variables,
          data: { ...data, state: { ...data.state, revision: 102 } },
        });
        editBoundary = "accepted";
        receipts.returned = true;
        await bounded(
          Promise.all(newerStarted.map((gate) => gate.promise)),
          "both newer validations",
        );
        const expected = { ...seed.state, revision: 102 };
        const firstEditDelivery = editDeliveries[0];

        assert.ok(firstEditDelivery, "Missing synchronous outward edit delivery");
        assert.deepEqual(
          {
            cache: firstEditDelivery.cache,
            raw: firstEditDelivery.raw,
            secondRaw: firstEditDelivery.secondRaw,
            statuses: firstEditDelivery.statuses,
            values: firstEditDelivery.values,
          },
          {
            cache: expected,
            raw: expected,
            secondRaw: expected,
            statuses: ["validating", "validating"],
            values: [undefined, undefined],
          },
          firstEditDelivery.source,
        );
        const assertPending = () => {
          assert.deepEqual(display(), expected);
          assert.deepEqual(readRaw()?.data?.state, expected);
          assert.deepEqual(second.source?.value.get()?.data?.state, expected);

          for (const [index, target] of [view, second].entries()) {
            const status = target.status();

            if (status !== "validating")
              throw new Error(
                `Checked caller ${index} is ${status} while 102 is held (new validation calls: ${newerCalls.join(", ")})`,
                { cause: target.error() },
              );
          }

          assert.equal(view.value(), undefined);
          assert.equal(second.value(), undefined);
          assert.equal(view.error(), undefined);
          assert.equal(second.error(), undefined);
        };

        assertPending();
        assert.equal(receipts.query?.ordinal, 2);
        const response = /** @type {{ state?: { revision: number } }} */ (receipts.query?.data);

        assert.equal(response?.state?.revision, 2);
        assert.deepEqual(newerCalls, [1, 1]);
        const firstOriginal = refreshedResults[0];
        const secondOriginal = refreshedResults[1];

        if (!firstOriginal || !secondOriginal)
          throw new Error("Missing original refresh validations");

        assert.notEqual(firstOriginal, secondOriginal);
        /** @type {Array<{ index: number, status: string, revision: number | undefined, error: unknown }>} */
        const deliveries = [];
        const views = [view, second];
        const stops = views.map((target, index) =>
          subscribe(
            computed(() =>
              readView(index, () => ({
                status: target.status(),
                revision: target.value()?.data?.state.revision,
                error: target.error(),
              })),
            ),
            (snapshot) => deliveries.push({ index, ...snapshot }),
          ),
        );

        /** @param {boolean} afterReady */
        const settleOriginals = async (afterReady) => {
          const startDelivery = deliveries.length;

          for (const gate of validationGates) gate.resolve();
          const old = await bounded(
            Promise.allSettled(olderResults),
            "superseded original validations",
          );

          assert.ok(
            old.every(
              (/** @type {PromiseSettledResult<unknown>} */ result) =>
                result.status === "fulfilled" || result.status === "rejected",
            ),
          );
          const originals = await bounded(
            Promise.allSettled([firstOriginal, secondOriginal]),
            "original refresh by view",
          );
          const successfulIndex = (checkOrder - 4) % 2 === 0 ? 0 : 1;
          const successful = originals[successfulIndex];
          const rejected = originals[1 - successfulIndex];

          assert.equal(successful.status, "fulfilled");

          if (successful.status !== "fulfilled")
            throw new Error("Original refresh validation did not succeed");

          assert.equal(successful.value.value.data?.state.revision, 2);
          assert.equal(rejected.status, "rejected");

          if (rejected.status !== "rejected")
            throw new Error("Original refresh validation did not reject");

          assert.match(String(rejected.reason), /Late superseded validation/);
          await new Promise((resolve) => setImmediate(resolve));

          if (afterReady) {
            for (const target of views) {
              assert.equal(target.status(), "ready");
              assert.deepEqual(target.value()?.data?.state, expected);
              assert.equal(target.error(), undefined);
            }

            assert.deepEqual(display(), expected);
            assert.deepEqual(readRaw()?.data?.state, expected);
            assert.deepEqual(second.source?.value.get()?.data?.state, expected);

            for (const delivery of deliveries.slice(startDelivery)) {
              assert.equal(delivery.status, "ready");
              assert.equal(delivery.revision, 102);
              assert.equal(delivery.error, undefined);
            }
          } else {
            assertPending();

            for (const delivery of deliveries.slice(startDelivery)) {
              assert.equal(delivery.status, "validating");
              assert.equal(delivery.revision, undefined);
              assert.equal(delivery.error, undefined);
            }
          }
        };

        try {
          if (checkOrder < 6) await settleOriginals(false);

          const first = (checkOrder - 4) % 2 === 0 ? 0 : 1;
          const secondIndex = 1 - first;
          /** @param {number} index */
          const waitComplete = async (index) => {
            const target = views[index];
            const reached = Promise.withResolvers();
            const stop = subscribe(
              computed(() => readView(index, () => target.status())),
              (status) => {
                if (status === "ready") reached.resolve();
              },
            );

            try {
              await bounded(reached.promise, "newer checked completion");
            } finally {
              stop();
            }
          };

          newerGates[first].resolve();
          await waitComplete(first);
          assert.deepEqual(views[first].value()?.data?.state, expected);
          assert.equal(views[secondIndex].status(), "validating");
          assert.equal(views[secondIndex].value(), undefined);
          newerGates[secondIndex].resolve();
          await waitComplete(secondIndex);
          for (const target of views) assert.deepEqual(target.value()?.data?.state, expected);
          assert.deepEqual(display(), expected);
          assert.deepEqual(readRaw()?.data?.state, expected);
          assert.deepEqual(second.source?.value.get()?.data?.state, expected);

          if (checkOrder >= 6) await settleOriginals(true);
        } finally {
          for (const stop of stops) stop();
        }

        observed = { serverRevision: 2, latestRevision: 102, independentlyChecked: true };
      } else if (edit) {
        const expected = { ...seed.state, revision: 102 };

        if (!ready) throw new Error("Missing pending installed Query readiness");
        const readyResult = await ready;
        const receipt = receipts.query;

        assert.ok(receipt);
        assert.equal(receipt.origin, "hesperia");
        assert.equal(receipt.ordinal, 2);
        const response = /** @type {{ state?: { revision: number } } | null | undefined} */ (
          receipt.data
        );

        assert.equal(response?.state?.revision, 2);
        assert.equal(receipts.returned, true);
        assert.deepEqual(readyResult?.data?.state, expected);
        assert.equal(edited, true);
        assert.deepEqual(samples.find((s) => s.source === "refresh")?.revisions, [2, 2, 2]);
        assert.ok(samples.some((s) => s.source === "store"));
        assert.ok(samples.some((s) => s.source === "returned" && s.boundary === "accepted"));

        for (const item of samples.slice(samples.findIndex((s) => s.source === "refresh") + 1)) {
          if (item.boundary === "editing") continue;
          assert.equal(item.boundary, "accepted");
          assert.deepEqual(item.revisions, [102, 102, 102]);
        }

        assert.deepEqual(committed(), expected);
        assert.deepEqual(raw.value.get()?.data?.state, expected);
        assert.deepEqual(view.value()?.data?.state, expected);
        assert.deepEqual((await view.ready)?.data?.state, expected);
        assert.deepEqual(cache.readQuery({ query, variables, optimistic: false })?.state, expected);
        observeRefresh = false;

        // Apollo may deliver a queued payload after the current reads have advanced.
        for (const { phase, current } of watchNotifications) {
          if (phase === "confirmation" || phase === "editing") continue;

          if (phase === "before") {
            assert.ok(
              current.every((revision) => revision === seed.state.revision) ||
                current.every((revision) => revision === 2),
            );
          } else {
            /** @type {number} */
            const revision = phase === "awaiting" ? seed.state.revision : 102;

            assert.deepEqual(current, [revision, revision, revision]);
          }
        }

        for (const { boundary, revisions } of mountedSamples) {
          if (boundary === "editing") continue;

          if (boundary === "before") {
            assert.ok(
              revisions.every((revision) => revision === seed.state.revision) ||
                revisions.every((revision) => revision === 2),
            );
          } else {
            /** @type {number} */
            const expectedRevision = boundary === "awaiting" ? seed.state.revision : 102;

            assert.deepEqual(revisions, [expectedRevision, expectedRevision, expectedRevision]);
          }
        }
      } else {
        assert.deepEqual(
          display(),
          cache.readQuery({ query, variables, optimistic: false })?.state,
        );
        assert.deepEqual(raw.value.get()?.data?.state, display());
        assert.deepEqual(view.value()?.data?.state, display());
        assert.ok(
          rawNotifications.every((value) => value?.shade !== "blue" || value.revision === -1),
        );
      }

      observed = edit
        ? { serverRevision: 2, latestRevision: 102, synchronous: true }
        : { firstCallbackAgrees: true, siblingRetired: true, lateResultIgnored: true };
    } catch (cause) {
      failures.push(cause);
    } finally {
      armed = false;
      abortA.abort();
      abortB.abort();
      forwardRefresh.resolve(false);
      finish.resolve();
      for (const gate of [...validationGates, ...newerGates]) gate.resolve();

      for (const id of [aId, bId, variables.gateId]) {
        try {
          await release(id, true);
        } catch (cause) {
          failures.push(cause);
        }
      }

      try {
        await bounded(Promise.all(joins), "operation cleanup");
      } catch (cause) {
        failures.push(cause);
      }

      for (const close of [
        () => stopRaw?.(),
        () => stopBound?.(),
        () => stopSecondBound?.(),
        () => stopCache?.(),
        () => stopOther?.(),
        () => stopAdmissionProbe?.(),
        () => foreignApplication?.dispose(),
        () => secondApplication?.dispose(),
        () => originalPeerApplication?.dispose(),
        () => application?.dispose(),
        () => graph.retire(),
        () => (secondGraph === graph ? undefined : secondGraph.retire()),
        () => (peerClient === client ? undefined : peerClient.stop()),
        () => client.stop(),
        () => actualClient.stop(),
        () => window.happyDOM.close(),
      ]) {
        try {
          await bounded(Promise.resolve().then(close), "fixture cleanup");
        } catch (cause) {
          failures.push(cause);
        }
      }
    }

    if (failures.length === 1) throw failures[0];

    if (failures.length)
      throw new AggregateError(failures, "Installed synchronous optimism failed");

    assert.ok(observed);
    return observed;
  }

  await checkNestedPublication();
  return {
    paired: await run(false),
    reentrant: await run(true),
    checkedSuccessFirst: await run(false, 1),
    checkedRejectionFirst: await run(false, 2),
    checkedRetirement: await run(false, 3),
    checkedOverlapResolveFirst: await run(true, 4),
    checkedOverlapRejectFirst: await run(true, 5),
    checkedOverlapLateReject: await run(true, 6),
    checkedOverlapLateResolve: await run(true, 7),
  };
}

// Exercise Apollo's veto and reentrant policy reads against independent checked Stores.
async function checkNestedPublication() {
  /** @typedef {{ __typename: "MutationState", id: string, shade: string, revision: number }} State */
  /** @typedef {{ state: State }} Data */
  const query =
    /** @type {import("@apollo/client").TypedDocumentNode<Data, Record<string, never>>} */ (
      parse("query InstalledNestedState { state { __typename id shade: color revision } }")
    );
  const seedQuery = parse(
    "query InstalledNestedSeed { state { __typename id color revision trigger } }",
  );
  const unrelated = parse("query InstalledNestedUnrelated { unrelatedRevision }");

  /** @param {"veto" | "nested"} mode */
  async function run(mode) {
    let nestedArmed = false;
    let nestedEdits = 0;
    let vetoes = 0;
    let network = 0;
    let observing = false;
    const gates = [0, 1].map(() => ({
      old: Promise.withResolvers(),
      latest: Promise.withResolvers(),
      oldStarted: Promise.withResolvers(),
      latestStarted: Promise.withResolvers(),
    }));
    /** @type {Array<Promise<unknown>>} */
    const originals = [];
    /** @type {Array<{ source: string, cache: number | undefined, raw: Array<number | undefined>, status: string[], values: Array<number | undefined> }>} */
    const samples = [];
    /** @type {InstanceType<typeof graphqlRoot.GraphQLNativeOptimismCache>} */
    const cache = new graphqlRoot.GraphQLNativeOptimismCache({
      typePolicies: {
        MutationState: {
          fields: {
            color: {
              read(existing, { readField }) {
                const revision = readField("revision");

                // The extra dependency invalidates this read on the later trigger edit.
                readField("trigger");

                if (nestedArmed && revision === 102) {
                  nestedArmed = false;
                  nestedEdits++;
                  const id = cache.identify({ __typename: "MutationState", id: "nested" });

                  if (!id || !cache.modify({ id, fields: { revision: () => 103 } }))
                    throw new Error("The nested Apollo edit did not change its entity");
                }

                return existing;
              },
            },
          },
        },
      },
    });
    const link = ApolloLink.from([
      new ApolloLink((operation, forward) => {
        network++;
        if (!forward) throw new Error("Missing nested-publication HTTP link");
        return forward(operation);
      }),
      new HttpLink({ uri: graphqlUrl }),
    ]);
    const client = createGraphQLClient({
      link,
      nativeCache: { cache, fetchPolicy: "cache-first" },
    });
    const initial = {
      __typename: "MutationState",
      id: "nested",
      color: "red",
      revision: 2,
      trigger: 0,
    };

    cache.writeQuery({ query: seedQuery, data: { state: initial } });

    const contracts = gates.map((gate, index) =>
      defineContract({
        namespace: "installed-nested-" + index,
        operations: {
          state: client.query({
            name: "installed-nested.state-" + index,
            document: query,
            key: () => "state",
            validation: {
              output: {
                "~standard": {
                  version: /** @type {const} */ (1),
                  vendor: "installed-nested-check-" + index,
                  /** @param {unknown} input */
                  validate(input) {
                    const value = /** @type {import("@hesperia/graphql").GraphQLResult<Data>} */ (
                      input
                    );
                    const revision = value.data?.state.revision;

                    if (revision !== 102 && revision !== 103) return { value };
                    const started = revision === 102 ? gate.oldStarted : gate.latestStarted;
                    const release = revision === 102 ? gate.old : gate.latest;

                    started.resolve();
                    const result = release.promise.then(() => {
                      if (revision === 102 && index === 1)
                        throw new Error("Old nested check rejected");

                      return { value };
                    });

                    if (revision === 102) originals[index] = result;
                    void result.catch(() => undefined);
                    return result;
                  },
                },
              },
            },
          }),
        },
      }),
    );
    const pairs = contracts.map((contract) => {
      const graph = graphqlRoot.createGraphQLNativeOptimismGraph({ contract });

      return { graph, imported: withAeolia(graph, contract) };
    });
    /** @type {Array<ReturnType<(typeof pairs)[number]["imported"]["state"]>>} */
    const views = [];
    const window = new Window({ url: "https://installed-nested-publication.test/" });
    /** @type {import("hesperia/runtime").MountedApplication | undefined} */
    let application;
    /** @type {Array<() => void>} */
    const stops = [];
    /** @template T @param {Promise<T>} promise @param {string} description */
    const bounded = async (promise, description) => {
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let timeout;

      try {
        return await Promise.race([
          promise,
          new Promise((_, reject) => {
            timeout = setTimeout(
              () => reject(new Error("Timed out waiting for " + description)),
              8_000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timeout);
      }
    };
    const current = () => cache.readQuery({ query, optimistic: false })?.state.revision;
    /** @param {string} source */
    const sample = (source) => {
      if (!observing || views.length !== 2) return;
      samples.push({
        source,
        cache: current(),
        raw: views.map((view) => view.source?.value.get()?.data?.state.revision),
        status: views.map((view) => view.status()),
        values: views.map((view) => view.value()?.data?.state.revision),
      });
    };
    const onApollo = () => sample("apollo");

    stops.push(cache.watch({ query, optimistic: false, callback: onApollo }));
    /** @param {number} index @param {string} status */
    const waitStatus = async (index, status) => {
      const reached = Promise.withResolvers();
      const view = views[index];
      const stop = subscribe(
        computed(() => view.status()),
        (actual) => {
          if (actual === status) reached.resolve();
        },
      );

      try {
        await bounded(reached.promise, "checked view " + index + " " + status);
      } finally {
        stop();
      }
    };

    try {
      const consumers = pairs.map(({ imported }, index) =>
        defineComponent((owner) => {
          const api = /** @type {typeof imported} */ (bindImported(owner, imported));
          const view = api.state({});

          views[index] = view;
          return text(owner, () => view.status());
        }),
      );
      const Pair = defineComponent((root) =>
        consumers.map((consumer, index) => component(root, consumer, {}, String(index))),
      );

      application = mount(
        /** @type {Element} */ (/** @type {unknown} */ (window.document.body)),
        Pair,
        {},
        {
          dataBinding: { application: createDataApplication(), security: () => ({ kind: "none" }) },
        },
      );
      assert.equal(views.length, 2);
      const raws = views.map((view) => view.source);

      if (!raws[0] || !raws[1] || raws[0] === raws[1])
        throw new Error("Missing distinct nested Stores");

      await bounded(Promise.all(views.map((view) => view.ready)), "initial checked views");
      assert.deepEqual(
        raws.map((raw) => raw?.value.get()?.data?.state.revision),
        [2, 2],
      );
      assert.deepEqual(
        views.map((view) => view.value()?.data?.state.revision),
        [2, 2],
      );
      assert.equal(network, 0);

      for (const raw of raws) {
        if (!raw) throw new Error("Missing nested raw Store");
        stops.push(subscribe(raw.value, () => sample("raw")));
      }

      for (const view of views)
        stops.push(subscribe(computed(view.value), () => sample("checked")));

      /** @param {number} revision */
      const write = (revision) =>
        cache.writeQuery({
          query,
          data: { state: { __typename: "MutationState", id: "nested", shade: "red", revision } },
        });

      observing = true;

      if (mode === "veto") {
        cache.batch({
          update: () => write(102),
          onWatchUpdated(watch, diff) {
            const state = /** @type {Data | undefined} */ (diff.complete ? diff.result : undefined);

            if (watch.callback === onApollo && state?.state.revision === 102) {
              vetoes++;
              return false;
            }
          },
        });
      } else {
        write(102);
      }

      await bounded(
        Promise.all(gates.map((gate) => gate.oldStarted.promise)),
        "both original checks",
      );
      assert.equal(current(), 102);
      assert.deepEqual(
        raws.map((raw) => raw?.value.get()?.data?.state.revision),
        [102, 102],
      );
      assert.deepEqual(
        views.map((view) => view.status()),
        ["validating", "validating"],
      );
      assert.deepEqual(
        views.map((view) => view.value()),
        [undefined, undefined],
      );

      if (mode === "veto") {
        assert.ok(vetoes > 0, "Apollo did not veto the selected watch");
        write(2);
        cache.writeQuery({ query: unrelated, data: { unrelatedRevision: 1 } });
        assert.equal(current(), 2);
        assert.deepEqual(
          raws.map((raw) => raw?.value.get()?.data?.state.revision),
          [2, 2],
        );
        assert.deepEqual(
          views.map((view) => view.value()?.data?.state.revision),
          [2, 2],
        );
      } else {
        nestedArmed = true;
        const id = cache.identify(initial);

        if (!id || !cache.modify({ id, fields: { trigger: () => 1 } }))
          throw new Error("The policy dependency did not change");

        assert.equal(nestedEdits, 1, "The 102 policy read did not perform its nested edit");
        await bounded(
          Promise.all(gates.map((gate) => gate.latestStarted.promise)),
          "both nested checks",
        );
        assert.equal(current(), 103);
        assert.deepEqual(
          raws.map((raw) => raw?.value.get()?.data?.state.revision),
          [103, 103],
        );
        assert.deepEqual(
          views.map((view) => view.status()),
          ["validating", "validating"],
        );
        assert.deepEqual(
          views.map((view) => view.value()),
          [undefined, undefined],
        );
        gates[0].latest.resolve();
        await waitStatus(0, "ready");
        assert.equal(views[1].status(), "validating");
        assert.equal(views[1].value(), undefined);
        gates[1].latest.resolve();
        await waitStatus(1, "ready");
      }

      for (const gate of gates) gate.old.resolve();
      const old = await bounded(Promise.allSettled(originals), "superseded original checks");

      assert.equal(old.length, 2);
      assert.equal(old[0].status, "fulfilled");
      assert.equal(old[1].status, "rejected");
      await new Promise((resolve) => setImmediate(resolve));
      const expected = mode === "veto" ? 2 : 103;

      assert.equal(current(), expected);
      assert.deepEqual(
        raws.map((raw) => raw?.value.get()?.data?.state.revision),
        [expected, expected],
      );
      assert.deepEqual(
        views.map((view) => view.value()?.data?.state.revision),
        [expected, expected],
      );
      assert.ok(samples.length > 0, "No outward nested-publication observations");

      for (const event of samples) {
        assert.deepEqual(event.raw, [event.cache, event.cache], event.source);

        for (const [index, status] of event.status.entries()) {
          if (status === "validating") assert.equal(event.values[index], undefined, event.source);
          else {
            assert.equal(status, "ready", event.source);
            assert.equal(event.values[index], event.cache, event.source);
          }
        }
      }

      assert.equal(network, 0);
    } finally {
      observing = false;
      nestedArmed = false;

      for (const gate of gates) {
        gate.old.resolve();
        gate.latest.resolve();
      }

      for (const stop of stops) stop();
      await application?.dispose();
      await Promise.all(pairs.map(({ graph }) => graph.retire()));
      await client.stop();
      await window.happyDOM.close();
    }
  }
  await run("veto");
  await run("nested");
}

async function checkNativeOptimismContract() {
  let mutationRequests = 0;
  let predictionCalls = 0;
  let optimisticLayers = 0;

  class ConsumerCache extends graphqlRoot.GraphQLNativeOptimismCache {
    /**
     * @param {Parameters<import("@apollo/client").InMemoryCache["recordOptimisticTransaction"]>[0]} update
     * @param {string} id
     */
    recordOptimisticTransaction(update, id) {
      optimisticLayers++;
      super.recordOptimisticTransaction(update, id);
    }
  }

  const cache = new ConsumerCache();
  let stateRequests = 0;
  let stateResponses = 0;
  let stateCompletions = 0;
  let stateFailures = 0;
  let requestThreshold = Number.MAX_SAFE_INTEGER;
  let responseThreshold = Number.MAX_SAFE_INTEGER;
  let completionThreshold = Number.MAX_SAFE_INTEGER;
  let failureThreshold = Number.MAX_SAFE_INTEGER;
  /** @type {PromiseWithResolvers<void> | undefined} */
  let requestWaiter;
  /** @type {PromiseWithResolvers<void> | undefined} */
  let responseWaiter;
  /** @type {PromiseWithResolvers<void> | undefined} */
  let completionWaiter;
  const stateAudit = new ApolloLink((operation, forward) => {
    if (!forward) throw new Error("The native optimism link chain did not provide its next link");
    if (operation.operationName === "InstalledNativeOptimismWrite") mutationRequests++;

    if (operation.operationName !== "InstalledNativeOptimismState") return forward(operation);

    stateRequests += 1;
    if (stateRequests >= requestThreshold) requestWaiter?.resolve();

    return new Observable((observer) => {
      const subscription = forward(operation).subscribe({
        next(value) {
          stateResponses += 1;
          if (stateResponses >= responseThreshold) responseWaiter?.resolve();
          observer.next(value);
        },
        error(error) {
          stateFailures += 1;

          if (stateFailures >= failureThreshold) {
            responseWaiter?.resolve();
            completionWaiter?.resolve();
          }

          observer.error(error);
        },
        complete() {
          stateCompletions += 1;
          if (stateCompletions >= completionThreshold) completionWaiter?.resolve();
          observer.complete();
        },
      });

      return () => subscription.unsubscribe();
    });
  });
  const nativeCacheClient = createGraphQLClient({
    link: ApolloLink.from([stateAudit, new HttpLink({ uri: graphqlUrl })]),
    nativeCache: { cache },
  });
  const apolloClient = new ApolloClient({
    cache,
    link: ApolloLink.from([stateAudit, new HttpLink({ uri: graphqlUrl })]),
    queryDeduplication: false,
  });
  const stateDocument = /** @type {StateDocument} */ (
    parse("query InstalledNativeOptimismState { state { revision writes } }")
  );
  const writeDocument = /** @type {NativeOptimismWriteDocument} */ (
    parse(
      "mutation InstalledNativeOptimismWrite($id: ID!) { writeAtGate(id: $id) { revision writes } }",
    )
  );
  const serverBefore = await readFixtureState();
  const operationId = "installed-native-optimism";
  const expectedState = {
    revision: serverBefore.revision + 1,
    writes: [...serverBefore.writes, operationId],
  };
  /** @type {import("hesperia/runtime").NativeQuerySchemas<Record<string, never>, NativeOptimismStateEnvelope, Record<string, never>, StateData["state"]>["output"]} */
  const output = {
    "~standard": {
      version: 1,
      vendor: "installed-native-optimism-consumer",
      /** @param {unknown} value */
      validate(value) {
        const data =
          typeof value === "object" && value !== null ? Reflect.get(value, "data") : undefined;
        const state =
          typeof data === "object" && data !== null ? Reflect.get(data, "state") : undefined;

        if (typeof state !== "object" || state === null)
          return { issues: [{ message: "Expected an installed state result" }] };

        const revision = Reflect.get(state, "revision");
        const writesValue = Reflect.get(state, "writes");

        if (!Number.isSafeInteger(revision) || !Array.isArray(writesValue))
          return { issues: [{ message: "Expected an installed state revision and write list" }] };
        /** @type {string[]} */

        const writes = [];

        for (const item of writesValue) {
          if (typeof item !== "string")
            return { issues: [{ message: "Expected installed state write identifiers" }] };

          writes.push(item);
        }

        return { value: { revision, writes } };
      },
    },
  };
  let resetAtAdmission = false;
  let admissionReset;
  const query = nativeCacheClient.query({
    name: "installed-runtime.native-optimism.state",
    document: stateDocument,
    key: () => {
      if (resetAtAdmission) {
        resetAtAdmission = false;
        admissionReset = graph.reset();
        void admissionReset.catch(() => undefined);
      }

      return "installed-native-optimism/state";
    },
    revalidateAfterMs: 60_000,
    validation: { output },
  });
  const select = () => ({});
  const source = nativeCacheClient.mutation({
    name: "installed-runtime.native-optimism.write-at-gate",
    document: writeDocument,
    errorPolicy: "none",
    affects: [affects(query, { select, on: "revalidate" })],
  });
  /** @type {NonNullable<import("@apollo/client").ApolloClient.MutateOptions<NativeOptimismWriteData, NativeOptimismWriteVariables>["update"]>} */
  const update = (target, result, options) => {
    const variables = options.variables;

    if (!variables || typeof variables.id !== "string")
      throw new TypeError("The installed Apollo mutation lost its actual variables");

    const state = result.data?.writeAtGate;

    if (!state) return;

    target.writeQuery({ query: stateDocument, variables: {}, data: { state } });
  };
  const options = {
    optimisticResponse: () => {
      predictionCalls++;
      return { writeAtGate: expectedState };
    },
    update,
  };
  const driver = graphqlRoot.createGraphQLNativeOptimismApolloDriver({
    source,
    cache,
    client: apolloClient,
    options,
  });
  const writer = graphqlRoot.createGraphQLNativeOptimismWriter({
    cache,
    source,
    effect: { query, select },
    driver,
  });
  const contract = defineContract({
    namespace: "installed-runtime-native-optimism",
    operations: { state: query, write: source, carrier: writer.definition },
  });
  const graph = graphqlRoot.createGraphQLNativeOptimismGraph({ contract });
  const imported = withAeolia(graph, contract);
  const window = new Window({ url: "https://installed-native-optimism.test/" });
  /** @type {{ view?: ReturnType<typeof imported.state> }} */
  const binding = {};
  /** @type {import("hesperia/runtime").Owner | undefined} */
  let owner;
  /** @type {import("hesperia/runtime").MountedApplication | undefined} */
  let application;
  /** @type {Array<{ phase: "seed" | "change", view: "raw" | "bound", writes: string[] | undefined, actualState: "not-started" | "pending" | "fulfilled" | "rejected", baseWrites: string[] }>} */
  const transitions = [];
  /** @type {Array<{ actualState: "not-started" | "pending" | "fulfilled" | "rejected", baseWrites: string[] }>} */
  const basePublications = [];
  /** @type {{ value: "not-started" | "pending" | "fulfilled" | "rejected" }} */
  const actualStateCell = { value: "not-started" };
  /** @returns {"not-started" | "pending" | "fulfilled" | "rejected"} */
  const readActualState = () => actualStateCell.value;
  /**
   * @template Value
   * @param {Promise<Value>} promise
   * @returns {Promise<
   *   | { status: "fulfilled", value: Value }
   *   | { status: "rejected", reason: unknown }
   * >}
   */
  const observeOutcome = (promise) =>
    promise.then(
      (value) => ({ status: /** @type {"fulfilled"} */ ("fulfilled"), value }),
      (reason) => ({ status: /** @type {"rejected"} */ ("rejected"), reason }),
    );
  const baseState = () => {
    const diff = cache.diff({ query: stateDocument, variables: {}, optimistic: false });

    return diff.complete ? diff.result.state : undefined;
  };
  /** @param {"seed" | "change"} phase @param {"raw" | "bound"} view @param {NativeOptimismState | undefined} state */
  const record = (phase, view, state) => {
    transitions.push({
      phase,
      view,
      writes: state === undefined ? undefined : [...state.writes],
      actualState: readActualState(),
      baseWrites: [...(baseState()?.writes ?? [])],
    });
  };
  /** @type {(() => void) | undefined} */
  let stopRaw;
  /** @type {(() => void) | undefined} */
  let stopBound;
  /** @type {(() => void) | undefined} */
  let stopBaseWatch;
  /** @type {unknown[]} */
  const failures = [];
  let observed;

  try {
    const Consumer = defineComponent((consumer) => {
      owner = consumer;
      const api = /** @type {typeof imported} */ (bindImported(consumer, imported));
      const view = api.state({});

      binding.view = view;

      return text(consumer, () => view.value()?.writes.join(",") ?? "pending");
    });

    application = mount(
      /** @type {Element} */ (/** @type {unknown} */ (window.document.body)),
      Consumer,
      {},
      { dataBinding: { application: createDataApplication(), security: () => ({ kind: "none" }) } },
    );
    const view = binding.view;

    if (!owner || !view)
      throw new Error("The installed native optimism owner did not bind its query");

    await view.ready;
    const boundStore = view.source;

    if (!boundStore) throw new Error("The installed native optimism view has no bound store");
    const rawStore = graph.api.state({});

    assert.equal(rawStore.value, boundStore.value);
    await Promise.all([rawStore.ready, view.ready]);
    const initialEnvelope = rawStore.value.get();
    const initialState = initialEnvelope?.data?.state;

    if (!initialState) throw new Error("The installed raw query returned no state");
    assert.equal(initialState.revision, serverBefore.revision);
    assert.deepEqual(initialState.writes, serverBefore.writes);
    const initialBound = view.value();

    if (!initialBound) throw new Error("The installed bound query returned no initial state");
    assert.equal(initialBound.revision, initialState.revision);
    assert.deepEqual(initialBound.writes, initialState.writes);

    const enrollment = await graphqlRoot.enrollGraphQLNativeOptimismQuery(
      graph,
      owner,
      contract,
      "state",
      cache,
      boundStore,
    );

    cache.writeQuery({ query: stateDocument, variables: {}, data: { state: initialState } });
    record("seed", "raw", initialState);
    record("seed", "bound", view.value());
    stopBaseWatch = cache.watch({
      query: stateDocument,
      variables: {},
      optimistic: false,
      immediate: false,
      callback(diff) {
        if (!diff.complete) return;
        const state = diff.result.state;

        if (!state) return;
        basePublications.push({ actualState: readActualState(), baseWrites: [...state.writes] });
      },
    });
    stopRaw = subscribe(rawStore.value, (envelope) =>
      record("change", "raw", envelope?.data?.state),
    );
    stopBound = subscribe(computed(view.value), (state) => record("change", "bound", state));
    await application.settled();

    let competingCalls = 0;
    const competingEffect = {
      query,
      select,
      boundOptimistic() {
        competingCalls++;
        return expectedState;
      },
    };
    const invalidEffect = {
      name: "TypeError",
      message: "Native optimism must preserve the exact original query effect",
    };

    assert.throws(
      () =>
        graphqlRoot.createGraphQLNativeOptimismWriter({
          cache,
          source,
          driver,
          effect: competingEffect,
        }),
      invalidEffect,
    );

    // Use the same function on both sides so only Apollo's single-prediction rule can reject it.
    const predict = () => {
      competingCalls++;
      return { data: { state: expectedState } };
    };
    const predictedSource = nativeCacheClient.mutation({
      name: "installed-runtime.native-optimism.duplicate-prediction",
      document: writeDocument,
      errorPolicy: "none",
      affects: [affects(query, { select, on: "revalidate", optimistic: predict })],
    });
    const predictedDriver = graphqlRoot.createGraphQLNativeOptimismApolloDriver({
      source: predictedSource,
      cache,
      client: apolloClient,
      options,
    });

    assert.throws(
      () =>
        graphqlRoot.createGraphQLNativeOptimismWriter({
          cache,
          source: predictedSource,
          driver: predictedDriver,
          effect: { query, select, rawOptimistic: predict },
        }),
      invalidEffect,
    );

    const beforeDispatch = { competingCalls, predictionCalls, mutationRequests, optimisticLayers };

    assert.deepEqual(beforeDispatch, {
      competingCalls: 0,
      predictionCalls: 0,
      mutationRequests: 0,
      optimisticLayers: 0,
    });

    const registered = writer.register(
      graph,
      owner,
      contract,
      { source: "write", carrier: "carrier", query: "state" },
      enrollment,
    );
    const prepared = await registered.prepare({ id: operationId });
    const operationView = prepared.operation;

    void operationView.result;
    const operationRequestsBeforeRead = stateRequests;

    if (operationView.raw !== undefined || "bound" in operationView)
      throw new Error("The installed prepared operation exposed an unissued member promise");

    if (stateRequests !== operationRequestsBeforeRead)
      throw new Error("Reading the installed operation view started query work");

    // One real raw Query is revalidated; retain the actual request counts.
    const expectedRefreshCount = 1;
    const requestThresholdBefore = stateRequests;
    const responseThresholdBefore = stateResponses;
    const completionThresholdBefore = stateCompletions;
    const failureThresholdBefore = stateFailures;

    requestThreshold = requestThresholdBefore + expectedRefreshCount;
    responseThreshold = responseThresholdBefore + expectedRefreshCount;
    completionThreshold = completionThresholdBefore + expectedRefreshCount;
    failureThreshold = failureThresholdBefore + 1;
    requestWaiter = Promise.withResolvers();
    responseWaiter = Promise.withResolvers();
    completionWaiter = Promise.withResolvers();

    const execution = prepared.start();

    if (
      operationView.result !== execution.result ||
      operationView.raw !== execution.raw ||
      "bound" in execution ||
      operationView.actual !== execution.actual ||
      operationView.retirement !== execution.retirement ||
      operationView.protocolFailure !== execution.protocolFailure ||
      operationView.retirementFailure !== execution.retirementFailure
    )
      throw new Error("The installed operation view changed an original execution handle");

    const actual = execution.actual;
    const resultOutcomePromise = observeOutcome(execution.result);
    const rawOutcomePromise = observeOutcome(execution.raw);

    if (!actual)
      throw new Error("The installed native operation did not expose its actual promise");

    const actualPromise = actual instanceof Promise;

    if (!actualPromise)
      throw new Error("The installed native operation did not expose a genuine promise");

    actualStateCell.value = "pending";
    const actualOutcomePromise = actual.then(
      (value) => {
        actualStateCell.value = "fulfilled";
        return { status: /** @type {"fulfilled"} */ ("fulfilled"), value };
      },
      (reason) => {
        actualStateCell.value = "rejected";
        return { status: /** @type {"rejected"} */ ("rejected"), reason };
      },
    );
    const retirement = execution.retirement;
    const retirementOutcomePromise =
      retirement === undefined ? undefined : observeOutcome(retirement);
    const requestReached = requestWaiter;
    const responseReached = responseWaiter;
    const completionReached = completionWaiter;

    if (!requestReached || !responseReached || !completionReached)
      throw new Error("The installed native query did not retain its request waiters");

    const gateWaitUrl = new URL(controlUrl + "/wait");

    gateWaitUrl.searchParams.set("gate", operationId);
    gateWaitUrl.searchParams.set("phase", "started");
    const gateWait = await fetch(gateWaitUrl, { signal: AbortSignal.timeout(5_000) });

    assert.equal(gateWait.status, 200);
    const gateStarted = await gateWait.json();
    const heldCacheDiff = cache.diff({ query: stateDocument, variables: {}, optimistic: true });
    const heldPhase = {
      cache: heldCacheDiff.complete ? heldCacheDiff.result.state : undefined,
      raw: rawStore.value.get()?.data?.state,
      bound: view.value(),
      committedReady: await view.ready,
      rendered: window.document.body.textContent,
      actualState: readActualState(),
    };

    const released = await fetch(controlUrl + "/release?gate=" + encodeURIComponent(operationId), {
      method: "POST",
      signal: AbortSignal.timeout(5_000),
    });

    assert.equal(released.status, 200);
    const gateCompleted = await fetch(
      new URL(controlUrl + "/wait?gate=" + encodeURIComponent(operationId) + "&phase=completed"),
      { signal: AbortSignal.timeout(5_000) },
    );

    assert.equal(gateCompleted.status, 200);
    const completed = await gateCompleted.json();

    const [actualOutcome, resultOutcome, rawOutcome] = await Promise.all([
      actualOutcomePromise,
      resultOutcomePromise,
      rawOutcomePromise,
    ]);

    if (actualOutcome.status !== "fulfilled") throw actualOutcome.reason;
    if (resultOutcome.status !== "fulfilled") throw resultOutcome.reason;
    if (rawOutcome.status !== "fulfilled") throw rawOutcome.reason;
    await Promise.all([requestReached.promise, responseReached.promise, completionReached.promise]);
    const retirementOutcome =
      retirementOutcomePromise === undefined
        ? "not-owned"
        : (await retirementOutcomePromise).status;
    const nativeProtocolFailure = execution.protocolFailure;
    const nativeRetirementFailure = execution.retirementFailure;
    const result = resultOutcome.value;
    const rawResult = rawOutcome.value;
    const actualResult = actualOutcome.value;
    const refreshRequests = stateRequests - requestThresholdBefore;
    const refreshResponses = stateResponses - responseThresholdBefore;
    const refreshCompletions = stateCompletions - completionThresholdBefore;
    const refreshFailures = stateFailures - failureThresholdBefore;
    const rawCommitted = await rawStore.ready;
    const boundCommitted = await view.ready;

    await application.settled();
    const serverAfter = await readFixtureState();
    const pendingBaseWrites = basePublications.filter(
      ({ actualState: state, baseWrites }) =>
        state === "pending" && baseWrites.includes(operationId),
    );
    /** @param {"raw" | "bound"} view */
    const contributionsFor = (view) =>
      transitions
        .filter(
          (transition) =>
            transition.phase === "change" &&
            transition.view === view &&
            transition.actualState === "pending" &&
            transition.baseWrites.includes(operationId),
        )
        .map((transition) => transition.writes?.filter((id) => id === operationId).length ?? 0);

    const rawContributions = contributionsFor("raw");
    const boundContributions = contributionsFor("bound");
    /** @param {NativeOptimismState | undefined} actual @param {NativeOptimismState} expected */
    const matchesState = (actual, expected) =>
      actual?.revision === expected.revision &&
      JSON.stringify(actual?.writes) === JSON.stringify(expected.writes);
    const mutationResultsMatch = [actualResult, result, rawResult].every((mutationResult) =>
      matchesState(mutationResult.data?.writeAtGate, expectedState),
    );
    const heldProjectionCorrect =
      matchesState(heldPhase.cache, expectedState) &&
      matchesState(heldPhase.raw, initialState) &&
      matchesState(heldPhase.bound, expectedState) &&
      matchesState(heldPhase.committedReady, initialState) &&
      heldPhase.rendered === expectedState.writes.join(",") &&
      heldPhase.actualState === "pending";
    const rawSingleContribution =
      rawContributions.length > 0 && rawContributions.every((count) => count === 1);
    const boundSingleContribution =
      boundContributions.length > 0 && boundContributions.every((count) => count === 1);

    assert.equal(gateStarted.started, 1);
    assert.equal(completed.completed, 1);
    assert.equal(actualPromise, true);
    assert.equal(readActualState(), "fulfilled");
    assert.equal(nativeProtocolFailure, undefined);
    assert.equal(retirementOutcome, "fulfilled");
    assert.equal(nativeRetirementFailure, undefined);
    assert.equal(mutationResultsMatch, true);
    assert.equal(refreshRequests, expectedRefreshCount);
    assert.equal(refreshResponses, expectedRefreshCount);
    assert.equal(refreshCompletions, expectedRefreshCount);
    assert.equal(refreshFailures, 0);
    assert.equal(result.data?.writeAtGate !== undefined, true);
    assert.equal(pendingBaseWrites.length, 1);
    assert.equal(pendingBaseWrites[0]?.actualState, "pending");
    assert.equal(heldProjectionCorrect, true);
    assert.equal(rawSingleContribution, true);
    assert.equal(boundSingleContribution, true);
    assert.equal(matchesState(rawCommitted.data?.state, expectedState), true);
    assert.equal(matchesState(boundCommitted, expectedState), true);
    assert.equal(serverAfter.instanceId, serverBefore.instanceId);
    assert.equal(serverAfter.revision, expectedState.revision);
    assert.deepEqual(serverAfter.writes, expectedState.writes);
    assert.equal(serverAfter.resolverCalls.state - serverBefore.resolverCalls.state, stateRequests);

    const partialPrepared = await registered.prepare({ id: operationId + "-partial-start" });
    const partialOperation = partialPrepared.operation;
    const partialResultOutcomePromise = observeOutcome(partialOperation.result);

    resetAtAdmission = true;
    let partialStartFailure;

    try {
      partialPrepared.start();
    } catch (cause) {
      partialStartFailure = cause;
    }

    if (resetAtAdmission || admissionReset === undefined)
      throw new Error("The actual enrolled Query key did not trigger the admission reset");

    if (!partialStartFailure)
      throw new Error("Admission after the actual Graph reset did not fail");

    if ("bound" in partialOperation || partialOperation.actual !== undefined)
      throw new Error("The failed admission manufactured an operation handle");

    const partialResultOutcome = await partialResultOutcomePromise;

    if (
      partialResultOutcome.status !== "rejected" ||
      partialResultOutcome.reason !== partialStartFailure
    )
      throw new Error("The failed admission changed the original result failure");

    if (partialOperation.raw !== undefined) {
      const partialRawOutcome = await observeOutcome(partialOperation.raw);

      if (
        partialRawOutcome.status !== "rejected" ||
        partialRawOutcome.reason !== partialStartFailure
      )
        throw new Error("The issued raw operation changed the original admission failure");
    }

    if (partialOperation.retirement !== undefined) await partialOperation.retirement;
    await admissionReset;
    const partialStart = {
      startThrew: true,
      resetTriggered: true,
      boundAbsent: !("bound" in partialOperation),
      actualAbsent: partialOperation.actual === undefined,
      resultRejected: partialResultOutcome.status === "rejected",
    };

    const afterAdmissionReset = {
      competingCalls,
      predictionCalls,
      mutationRequests,
      optimisticLayers,
    };

    assert.deepEqual(afterAdmissionReset, {
      competingCalls: 0,
      predictionCalls: 1,
      mutationRequests: 1,
      optimisticLayers: 1,
    });

    observed = {
      gateStarted: gateStarted.started,
      gateCompleted: completed.completed,
      beforeDispatch,
      afterAdmissionReset,
      partialStart,
      actualPromise,
      actualOutcome: actualOutcome.status,
      resultOutcome: resultOutcome.status,
      rawOutcome: rawOutcome.status,
      actualConfirmed: readActualState() === "fulfilled",
      actualPendingAtBaseWrite: pendingBaseWrites[0]?.actualState === "pending",
      heldProjectionCorrect,
      rawSingleContribution,
      boundSingleContribution,
      mutationResultsMatch,
      protocolFailure: nativeProtocolFailure !== undefined,
      retirementOutcome,
      retirementFailure: nativeRetirementFailure !== undefined,
      refreshRequests,
      refreshResponses,
      refreshCompletions,
      refreshFailures,
      rawReady: matchesState(rawCommitted.data?.state, expectedState),
      boundReady: matchesState(boundCommitted, expectedState),
      finalState: expectedState,
    };
  } catch (cause) {
    failures.push(cause);
  }

  for (const close of [
    () => stopRaw?.(),
    () => stopBound?.(),
    () => stopBaseWatch?.(),
    () => application?.dispose(),
    () => graph.retire(),
    () => nativeCacheClient.stop(),
    () => apolloClient.stop(),
    () => window.happyDOM.close(),
  ]) {
    try {
      await close();
    } catch (cause) {
      failures.push(cause);
    }
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length)
    throw new AggregateError(failures, "Installed Apollo operation or cleanup failed");

  assert.ok(observed);
  return observed;
}

async function checkNativeSubscriptionContract() {
  const session = "installed-graphql-subscription";
  const noneId = "installed-error-policy-none";
  const allId = "installed-error-policy-all";
  const cancelId = "installed-operation-cancel";
  const nativeWsClient = createClient({
    url: subscriptionUrl,
    webSocketImpl: WebSocket,
    connectionParams: () => ({ session }),
    lazy: false,
  });
  /** @type {import("@hesperia/graphql/client").GraphQLClient | undefined} */
  let subscriptionClient = createGraphQLClient({
    link: new GraphQLWsLink(nativeWsClient),
  });
  const events = subscriptionClient.subscription({
    name: "installed-runtime.native-events",
    document: nativeEventDocument,
    key: ({ id }) => `native-events/${id}`,
  });
  const allEvents = subscriptionClient.subscription({
    name: "installed-runtime.native-events-all",
    document: nativeEventDocument,
    key: ({ id }) => `native-events-all/${id}`,
    errorPolicy: "all",
  });
  const contract = defineContract({
    namespace: "installed-runtime-subscriptions",
    operations: { events, allEvents },
  });
  /** @type {import("aeolia").Graph<typeof contract> | undefined} */
  let graph = createGraph({ contract });
  const imported = withAeolia(graph, contract);
  const window = new Window({ url: "https://installed-subscriptions.test/" });
  /** @type {{ none?: import("hesperia/aeolia").Feed<import("@hesperia/graphql").GraphQLResult<NativeEventData>>, all?: import("hesperia/aeolia").Feed<import("@hesperia/graphql").GraphQLResult<NativeEventData>>, cancel?: import("hesperia/aeolia").Feed<import("@hesperia/graphql").GraphQLResult<NativeEventData>> }} */
  const bindings = {};
  /** @type {import("hesperia/runtime").MountedApplication | undefined} */
  let application;
  let socketDisposed = false;

  try {
    const Consumer = defineComponent((owner) => {
      const api = /** @type {typeof imported} */ (bindImported(owner, imported));
      const none = api.events({ id: noneId });
      const all = api.allEvents({ id: allId });
      const cancel = api.events({ id: cancelId });

      Object.assign(bindings, { none, all, cancel });

      return text(owner, () => {
        none.status();
        cancel.status();

        return all.value()?.data?.events?.value ?? "pending";
      });
    });

    application = mount(
      /** @type {Element} */ (/** @type {unknown} */ (window.document.body)),
      Consumer,
      {},
      { dataBinding: { application: createDataApplication(), security: () => ({ kind: "none" }) } },
    );

    const noneFeed = bindings.none;
    const allFeed = bindings.all;

    if (!noneFeed || !allFeed || !bindings.cancel)
      throw new Error("The installed Hesperia component did not bind its subscription feeds");

    /**
     * @param {NativeEventFeed} feed
     * @param {NativeEventEnvelopePredicate} matches
     * @param {string} description
     * @returns {Promise<NativeEventEnvelope>}
     */
    const waitForEnvelope = (feed, matches, description) => {
      const source = feed.source;

      if (!source) throw new Error("The installed Hesperia subscription has no acquired source");

      return new Promise((resolve, reject) => {
        /** @type {() => void} */
        let stop = () => undefined;
        let settled = false;
        const timeout = setTimeout(() => {
          if (settled) return;

          settled = true;
          stop();
          reject(new Error(`Subscription ${description} was not observed`));
        }, 6_000);

        try {
          stop = subscribe(source.value, (envelope) => {
            if (settled || !envelope || !matches(envelope)) return;

            settled = true;
            clearTimeout(timeout);
            stop();
            resolve(envelope);
          });

          if (settled) stop();
        } catch (error) {
          settled = true;
          clearTimeout(timeout);
          stop();
          reject(error);
        }
      });
    };

    const [noneStarted, allStarted, cancelStarted] = await Promise.all([
      waitForSubscription(session, noneId, "started"),
      waitForSubscription(session, allId, "started"),
      waitForSubscription(session, cancelId, "started"),
    ]);

    assert.equal(noneStarted.active, true);
    assert.equal(allStarted.active, true);
    assert.equal(cancelStarted.active, true);

    const noneEvent = waitForEnvelope(
      noneFeed,
      (envelope) => envelope?.errors?.[0]?.message === "fixture subscription field failure",
      "error-policy-none event envelope",
    );
    const allEvent = waitForEnvelope(
      allFeed,
      (envelope) => envelope?.data?.events?.sequence === 2,
      "error-policy-all event envelope",
    );

    await requestSubscriptionControl("subscription-event", session, noneId, {
      method: "POST",
      body: { sequence: 1, value: "installed-none-event", broken: true },
    });
    await requestSubscriptionControl("subscription-event", session, allId, {
      method: "POST",
      body: { sequence: 2, value: "installed-all-event", broken: true },
    });

    const [noneEnvelope, allEnvelope] = await Promise.all([noneEvent, allEvent]);
    const noneError = noneEnvelope.errors?.[0];
    const allError = allEnvelope.errors?.[0];
    const noneExtensionInstanceId = readFixtureInstanceId(noneEnvelope.extensions);
    const allExtensionInstanceId = readFixtureInstanceId(allEnvelope.extensions);

    assert.equal(Object.hasOwn(noneEnvelope, "data"), false);
    assert.equal(noneError?.message, "fixture subscription field failure");
    assert.equal(noneExtensionInstanceId, expectedInstanceId);
    assert.equal(allEnvelope.data?.events?.sequence, 2);
    assert.equal(allEnvelope.data?.events?.value, "installed-all-event");
    assert.equal(allEnvelope.data?.events?.broken, null);
    assert.equal(allEnvelope.data?.events?.fatal, "ok");
    assert.equal(allError?.message, "fixture subscription field failure");
    assert.deepEqual(allError?.path, ["events", "broken"]);
    assert.equal(allExtensionInstanceId, expectedInstanceId);

    await application.settled();

    assert.equal(window.document.body.textContent, "installed-all-event");

    await requestSubscriptionControl("subscription-finish", session, noneId, { method: "POST" });
    await requestSubscriptionControl("subscription-finish", session, allId, { method: "POST" });
    const [noneComplete, allComplete] = await Promise.all([
      waitForSubscription(session, noneId, "protocolComplete"),
      waitForSubscription(session, allId, "protocolComplete"),
    ]);
    const [noneFinished, allFinished] = await Promise.all([
      waitForSubscription(session, noneId, "finally"),
      waitForSubscription(session, allId, "finally"),
    ]);

    assert.equal(noneComplete.protocolComplete, 1);
    assert.equal(allComplete.protocolComplete, 1);
    assert.equal(noneFinished.emitted, 1);
    assert.equal(allFinished.emitted, 1);
    assert.equal(noneFinished.active, false);
    assert.equal(allFinished.active, false);

    application.dispose();
    application = undefined;
    graph.dispose();
    graph = undefined;
    subscriptionClient.stop();
    subscriptionClient = undefined;

    const clientComplete = await waitForSubscription(session, cancelId, "clientComplete");

    assert.equal(clientComplete.clientComplete, 1);
    assert.equal(clientComplete.socketClose, 0);

    await requestSubscriptionControl("subscription-cancel", session, cancelId, {
      method: "POST",
    });
    const cancelled = await waitForSubscription(session, cancelId, "finally");

    assert.equal(cancelled.clientComplete, 1);
    assert.equal(cancelled.emitted, 0);
    assert.equal(cancelled.protocolComplete, 0);
    assert.equal(cancelled.socketClose, 0);
    assert.equal(cancelled.active, false);

    await nativeWsClient.dispose();
    socketDisposed = true;
    const socketClosed = await waitForSubscription(session, cancelId, "socketClose");

    assert.equal(socketClosed.socketClose, 1);

    return {
      none: {
        dataOmitted: !Object.hasOwn(noneEnvelope, "data"),
        errorMessage: noneError?.message,
        extensionInstanceId: noneExtensionInstanceId,
        emitted: noneFinished.emitted,
        protocolComplete: noneFinished.protocolComplete,
        generatorFinally: noneFinished.finally,
      },
      all: {
        sequence: allEnvelope.data?.events?.sequence,
        value: allEnvelope.data?.events?.value,
        broken: allEnvelope.data?.events?.broken,
        errorMessage: allError?.message,
        errorPath: allError?.path,
        extensionInstanceId: allExtensionInstanceId,
        emitted: allFinished.emitted,
        protocolComplete: allFinished.protocolComplete,
        generatorFinally: allFinished.finally,
      },
      cancellation: {
        clientComplete: cancelled.clientComplete,
        emitted: cancelled.emitted,
        generatorFinally: cancelled.finally,
        socketCloseBeforeCallerDisposal: cancelled.socketClose,
        socketCloseAfterCallerDisposal: socketClosed.socketClose,
      },
    };
  } finally {
    application?.dispose();
    graph?.dispose();
    subscriptionClient?.stop();
    if (!socketDisposed) await nativeWsClient.dispose();
    window.close();
  }
}

try {
  stopStateObservation = subscribe(stateStore.value, () => undefined);

  await Promise.all([partialStore.ready, stateStore.ready]);

  const partialEnvelope = partialStore.value.get();
  const partialData = partialEnvelope?.data?.partial;
  const partialError = partialEnvelope?.errors?.[0];
  const partialExtensionInstanceId = readFixtureInstanceId(partialEnvelope?.extensions);

  if (!partialData || !partialError || !partialExtensionInstanceId)
    throw new Error("The native partial query did not retain its data, error, and extension");

  assert.equal(partialData.ok, "partial-ok");
  assert.equal(partialData.broken, null);
  assert.equal(partialError.message, "fixture partial field failure");
  assert.deepEqual(partialError.path, ["partial", "broken"]);
  assert.equal(partialExtensionInstanceId, expectedInstanceId);

  const initialState = stateStore.value.get()?.data?.state;
  const serverBefore = await readFixtureState();

  if (!initialState) throw new Error("The native state query returned no data");

  assert.equal(initialState.revision, 0);
  assert.deepEqual(initialState.writes, []);
  assert.equal(serverBefore.instanceId, expectedInstanceId);
  assert.equal(serverBefore.resolverCalls.state, 1);

  /** @type {unknown} */
  let failure;

  try {
    await graph.api.failedWrite({ value: "installed-failed-write" });
  } catch (error) {
    failure = error;
  }

  if (!isFailedWriteError(failure))
    throw new Error("The default mutation policy did not return its captured result on rejection", {
      cause: failure,
    });

  if (!CombinedGraphQLErrors.is(failure.cause))
    throw new Error("The rejected mutation did not retain Apollo's native GraphQL error as cause");

  const failureEnvelope = failure.result;
  const failureData = failureEnvelope?.data?.writeThenFail;
  const failureError = failureEnvelope?.errors?.[0];
  const failureExtensionInstanceId = readFixtureInstanceId(failureEnvelope?.extensions);

  if (!failureData || !failureError || !failureExtensionInstanceId)
    throw new Error("The rejected mutation did not retain its partial envelope");

  assert.ok(failure.message.includes("fixture mutation field failure"));
  assert.equal(failure.constructor, Error);
  assert.equal(failureData.value, "installed-failed-write");
  assert.equal(failureData.failure, null);
  assert.equal(failureError.message, "fixture mutation field failure");
  assert.deepEqual(failureError.path, ["writeThenFail", "failure"]);
  assert.equal(failureExtensionInstanceId, expectedInstanceId);

  const stateAfterFailure = stateStore.value.get()?.data?.state;
  const serverAfter = await readFixtureState();

  if (!stateAfterFailure)
    throw new Error("The observed state query lost its result after mutation rejection");

  assert.equal(stateAfterFailure.revision, 0);
  assert.deepEqual(stateAfterFailure.writes, []);
  assert.equal(serverAfter.revision, 1);
  assert.deepEqual(serverAfter.writes, ["installed-failed-write"]);
  assert.equal(serverAfter.resolverCalls.state, 1);
  const nativeCacheRawContract = await checkNativeCacheContract();
  const borrowedQueryRetirement = await checkBorrowedQueryRetirement();
  const nativeOptimism = await checkNativeOptimismContract();
  const synchronousOptimism = await checkInstalledSynchronousOptimism();
  const nativeSubscription = await checkNativeSubscriptionContract();
  const incremental = await checkInstalledIncrementalQuery();

  report = {
    nodeVersion: process.versions.node,
    fixtureInstanceId: expectedInstanceId,
    entrypoints: Object.fromEntries(
      Object.entries(entrypoints).map(([name, value]) => [name, value.entry]),
    ),
    installedVersions,
    hesperiaRoots: {
      package: installedEntry("hesperia").root,
      runtime: installedEntry("hesperia/runtime").root,
      aeolia: installedEntry("hesperia/aeolia").root,
    },
    documentAssertions: documentAssertionReceipt,
    nativeCacheRawContract,
    borrowedQueryRetirement,
    nativeOptimism,
    synchronousOptimism,
    nativeSubscription,
    incremental,
    partial: {
      ok: partialData.ok,
      broken: partialData.broken,
      errorMessage: partialError.message,
      errorPath: partialError.path,
      extensionInstanceId: partialExtensionInstanceId,
    },
    failure: {
      message: failure.message,
      errorName: failure.name,
      executionMessage: failureError.message,
      causeName: failure.cause.name,
      value: failureData.value,
      failedField: failureData.failure,
      errorPath: failureError.path,
      extensionInstanceId: failureExtensionInstanceId,
    },
    stateBefore: serverBefore,
    stateAfter: serverAfter,
  };
} finally {
  stopStateObservation?.();
  graph.dispose();
  graphql.stop();
}

console.log(JSON.stringify(report));
