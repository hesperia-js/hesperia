import assert from "node:assert/strict";
import { readFile, realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

if (process.versions.node !== "22.23.2")
  throw new Error(`Expected Node 22.23.2; received ${process.versions.node}`);

const [
  graphqlUrl,
  controlUrl,
  graphqlWsUrl,
  checkoutRoot,
  expectedInstanceId,
  expectedVersionsJson,
] = process.argv.slice(2);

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

/** @typedef {{ entry: string, root: string, version: string }} InstalledPackage */
/** @typedef {{ instanceId: string, revision: number, writes: string[], resolverCalls: { state: number } }} FixtureState */
/** @typedef {{ partial: { ok: string, broken: string | null } }} PartialData */
/** @typedef {{ state: { revision: number, writes: string[] } }} StateData */
/** @typedef {{ writeThenFail: { value: string, failure: string | null } | null }} FailedWriteData */
/** @typedef {{ value: string }} FailedWriteVariables */
/** @typedef {{ events: { sequence: number, value: string, broken: string | null, fatal: string } | null }} NativeEventData */
/** @typedef {{ id: string }} NativeEventVariables */
/** @typedef {{ board: { __typename?: "Board", id: string, detail: string } }} IncrementalData */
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

for (const packageName of Object.keys(expectedVersions))
  entrypoints[packageName] = await resolveInstalledPackage(packageName);

Object.assign(entrypoints, {
  "@hesperia/graphql/client": await resolveInstalledPackage(
    "@hesperia/graphql",
    "@hesperia/graphql/client",
  ),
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
  graphql: await resolveInstalledPackage("graphql"),
  rxjs: await resolveInstalledPackage("rxjs"),
});

assert.equal(entrypoints["@hesperia/graphql"].root, entrypoints["@hesperia/graphql/client"].root);
assert.equal(
  entrypoints["@apollo/client/link/http"].root,
  entrypoints["@apollo/client/errors"].root,
);
assert.equal(
  entrypoints["@apollo/client/link/http"].root,
  entrypoints["@apollo/client/link/subscriptions"].root,
);
assert.equal(entrypoints["@hesperia/graphql"].version, expectedVersions["@hesperia/graphql"]);
assert.equal(entrypoints["hesperia/runtime"].root, entrypoints.hesperia.root);
assert.equal(entrypoints["hesperia/aeolia"].root, entrypoints.hesperia.root);

const [
  graphqlRoot,
  graphqlClient,
  http,
  subscriptions,
  apolloErrors,
  apollo,
  hesperia,
  graphqlLanguage,
  aeolia,
  hesperiaRuntime,
  hesperiaAeolia,
  happyDom,
  graphqlWs,
  ws,
] = await Promise.all([
  import("@hesperia/graphql"),
  import("@hesperia/graphql/client"),
  import("@apollo/client/link/http"),
  import("@apollo/client/link/subscriptions"),
  import("@apollo/client/errors"),
  import("@apollo/client"),
  import("hesperia"),
  import("graphql"),
  import("aeolia"),
  import("hesperia/runtime"),
  import("hesperia/aeolia"),
  import("happy-dom"),
  import("graphql-ws"),
  import("ws"),
]);

assert.equal(graphqlRoot.createGraphQLClient, graphqlClient.createGraphQLClient);

const installedVersions = Object.fromEntries(
  Object.keys(expectedVersions).map((packageName) => [
    packageName,
    entrypoints[packageName].version,
  ]),
);

assert.deepEqual(installedVersions, expectedVersions);

const { createGraphQLClient } = graphqlClient;
const { HttpLink } = http;
const { GraphQLWsLink } = subscriptions;
const { CombinedGraphQLErrors } = apolloErrors;
const { parse } = graphqlLanguage;
const { affects, createGraph, createQuery, defineContract, subscribe } = aeolia;
const { mount, defineComponent, bindImported, registerNativeQueryProfile, text } = hesperiaRuntime;
const { withAeolia } = hesperiaAeolia;
const { Window } = happyDom;
const { createClient } = graphqlWs;
const WebSocket = ws.default;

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
const state = graphql.query({
  name: "installed-runtime.state",
  document: stateDocument,
  key: () => "state",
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

async function checkNativeCacheContract() {
  const cache = new apollo.InMemoryCache();
  const originalWatch = cache.watch;
  /** @type {{ query: unknown, optimistic?: boolean, immediate?: boolean }[]} */
  const registrations = [];
  let requests = 0;
  let incomplete = 0;
  let callbackCount = 0;
  let disposalCount = 0;

  cache.watch = function (options) {
    registrations.push({
      query: options.query,
      optimistic: options.optimistic,
      immediate: options.immediate,
    });
    const callback = options.callback;
    const dispose = Reflect.apply(originalWatch, this, [
      {
        ...options,
        callback(...args) {
          callbackCount++;

          if (args[0]?.complete === false) incomplete++;
          return Reflect.apply(callback, this, args);
        },
      },
    ]);

    return () => {
      disposalCount++;
      return dispose();
    };
  };
  const client = createGraphQLClient({
    link: new HttpLink({
      uri: graphqlUrl,
      fetch: new Proxy(globalThis.fetch, {
        apply(target, receiver, args) {
          requests++;
          return Reflect.apply(target, receiver, args);
        },
      }),
    }),
    nativeCache: { cache },
  });
  const rejected = new Error("Cache validator rejected the current result");
  const obsolete = new Error("Cache validator rejected the superseded result");
  /** @type {PromiseWithResolvers<never>} */
  const pending = Promise.withResolvers();
  let started = false;
  const query = client.query({
    name: "installed-runtime.cache-registration",
    document: partialDocument,
    key: () => "cached-partial",
    validation: {
      output: {
        "~standard": {
          version: 1,
          vendor: "installed-consumer",
          validate(value) {
            if (
              typeof value === "object" &&
              value !== null &&
              "data" in value &&
              typeof value.data === "object" &&
              value.data !== null &&
              "partial" in value.data &&
              typeof value.data.partial === "object" &&
              value.data.partial !== null &&
              "ok" in value.data.partial &&
              typeof value.data.partial.ok === "string"
            ) {
              if (value.data.partial.ok === "pending") {
                started = true;
                return pending.promise;
              }

              if (value.data.partial.ok === "rejected") return Promise.reject(rejected);

              return { value: `bound:${value.data.partial.ok}` };
            }

            return { issues: [{ message: "Expected partial.ok" }] };
          },
        },
      },
    },
  });
  const contract = defineContract({ namespace: "installed-cache", operations: { query } });
  const graph = createGraph({ contract });
  const imported = withAeolia(graph, contract);
  const window = new Window({ url: "https://installed-graphql.test/" });
  const siblingWindow = new Window({ url: "https://installed-graphql.test/" });
  /** @type {import("hesperia").DataBindingBootstrap} */
  const dataBinding = {
    application: hesperia.createDataApplication(),
    security: () => ({ kind: "none" }),
  };
  /** @param {import("happy-dom").Window} target */
  const mountConsumer = (target) => {
    /** @type {{ view?: ReturnType<typeof imported.query> }} */
    const mounted = {};
    const Consumer = defineComponent((owner) => {
      const api = /** @type {typeof imported} */ (bindImported(owner, imported));
      const view = api.query({});

      mounted.view = view;
      return text(owner, () => view.value() ?? "pending");
    });
    const application = mount(
      /** @type {Element} */ (/** @type {unknown} */ (target.document.body)),
      Consumer,
      {},
      { dataBinding },
    );

    return { application, view: mounted.view };
  };
  /** @type {ReturnType<typeof mountConsumer> | undefined} */
  let first;
  /** @type {ReturnType<typeof mountConsumer> | undefined} */
  let sibling;
  /** @type {unknown[]} */
  const failures = [];
  let receipt;
  /** @param {() => boolean} predicate @param {string} label */
  const awaitCondition = async (predicate, label) => {
    const deadline = Date.now() + 5_000;

    while (!predicate()) {
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  try {
    first = mountConsumer(window);
    const view = first.view;

    if (!view) throw new Error("The installed Hesperia component did not bind its query");

    assert.equal(await view.ready, "bound:partial-ok");
    sibling = mountConsumer(siblingWindow);
    const survivor = sibling.view;

    if (!survivor) throw new Error("The second root did not bind the shared query");

    assert.equal(await survivor.ready, "bound:partial-ok");
    await Promise.all([first.application.settled(), sibling.application.settled()]);
    assert.equal(requests, 1);
    assert.equal(registrations.length, 1);
    assert.equal(registrations[0].query, partialDocument);
    assert.equal(registrations[0].optimistic, false);
    assert.equal(registrations[0].immediate, true);
    const raw = view.source;

    if (!raw) throw new Error("The installed Hesperia query has no raw source");
    assert.equal(graph.at(raw.key).value, raw.value);
    assert.equal(survivor.source?.value, raw.value);
    const original = raw.value.get();

    assert.ok(original?.data);
    assert.equal(original.data.partial.ok, "partial-ok");
    assert.ok(original.errors?.length);
    assert.equal(view.error(), undefined);
    const previousError = console.error;
    /** @type {unknown[]} */
    const diagnostics = [];

    try {
      console.error = (...args) => {
        if (args.length === 1 && (args[0] === rejected || args[0] === obsolete)) {
          diagnostics.push(args[0]);
          return;
        }

        Reflect.apply(previousError, console, args);
      };
      cache.writeQuery({
        query: partialDocument,
        variables: {},
        data: { partial: { ok: "pending", broken: null } },
      });
      await awaitCondition(() => started, "pending cache validation");
      cache.writeQuery({
        query: partialDocument,
        variables: {},
        data: { partial: { ok: "rejected", broken: null } },
      });
      await awaitCondition(() => view.observationIssue()?.kind === "processing", "cache rejection");
      const processing = view.observationIssue();

      assert.ok(processing?.kind === "processing");
      assert.equal(processing.phase, "validation");
      assert.equal(processing.cause, rejected);
      assert.equal(survivor.observationIssue(), processing);
      pending.reject(obsolete);
      started = false;
      await pending.promise.catch(() => undefined);
      await Promise.all([first.application.settled(), sibling.application.settled()]);
      assert.equal(view.observationIssue(), processing);
      assert.equal(survivor.observationIssue(), processing);
      assert.equal(diagnostics.length, 1);
      assert.equal(diagnostics[0], rejected);
      assert.equal(raw.value.get(), original);
      assert.equal(view.value(), "bound:partial-ok");
      assert.equal(survivor.value(), "bound:partial-ok");
      assert.equal(view.error(), undefined);
      assert.equal(survivor.error(), undefined);
      assert.equal(window.document.body.textContent, "bound:partial-ok");
      assert.equal(siblingWindow.document.body.textContent, "bound:partial-ok");
    } finally {
      console.error = previousError;
      if (started) pending.reject(obsolete);
    }

    cache.writeQuery({
      query: partialDocument,
      variables: {},
      // @ts-expect-error Deliberately violate the query document to exercise cache validation.
      data: { partial: { ok: 123, broken: null } },
    });
    await awaitCondition(() => view.observationIssue()?.kind === "schema", "invalid cache issue");
    assert.equal(raw.value.get(), original);
    assert.equal(view.value(), "bound:partial-ok");
    assert.equal(view.error(), undefined);
    assert.equal(window.document.body.textContent, "bound:partial-ok");
    const issue = view.observationIssue();

    assert.equal(issue?.kind, "schema");
    assert.equal(survivor.observationIssue(), issue);
    assert.equal(siblingWindow.document.body.textContent, "bound:partial-ok");
    await first.application.dispose();
    first = undefined;
    assert.equal(disposalCount, 0);
    const beforeEviction = incomplete;

    assert.equal(cache.evict({ id: "ROOT_QUERY", fieldName: "partial" }), true);
    await awaitCondition(() => incomplete > beforeEviction, "incomplete diff after root disposal");
    await sibling.application.settled();
    assert.equal(survivor.observationIssue(), issue);
    assert.equal(raw.value.get(), original);
    assert.equal(survivor.value(), "bound:partial-ok");
    assert.equal(survivor.error(), undefined);
    assert.equal(siblingWindow.document.body.textContent, "bound:partial-ok");
    cache.writeQuery({
      query: partialDocument,
      variables: {},
      data: { partial: { ok: "external-cache", broken: null } },
    });
    await awaitCondition(() => survivor.value() === "bound:external-cache", "valid cache value");
    await sibling.application.settled();
    const committed = raw.value.get();

    assert.ok(committed?.data);
    assert.equal(committed.data.partial.ok, "external-cache");
    assert.equal(Object.hasOwn(committed, "errors"), false);
    assert.equal(Object.hasOwn(committed, "extensions"), false);
    assert.equal(await survivor.ready, "bound:external-cache");
    assert.equal(survivor.observationIssue(), undefined);
    assert.equal(survivor.error(), undefined);
    assert.equal(siblingWindow.document.body.textContent, "bound:external-cache");
    await sibling.application.dispose();
    sibling = undefined;
    assert.equal(disposalCount, 1);
    const callbacksAtClose = callbackCount;

    cache.writeQuery({
      query: partialDocument,
      variables: {},
      data: { partial: { ok: "after-close", broken: null } },
    });
    await Promise.resolve();
    assert.equal(callbackCount, callbacksAtClose);
    assert.equal(raw.value.get(), committed);
    receipt = {
      sharedRaw: true,
      sharedIssue: true,
      validationDiagnostics: diagnostics.length,
      incompleteAfterFirstClose: incomplete > beforeEviction,
      requests,
      invalidRetained: true,
      recoveredRaw: committed.data.partial.ok,
      recoveredView: "bound:external-cache",
      watchRegistrations: registrations.length,
      watchDisposals: disposalCount,
      postCloseCallbacks: callbackCount - callbacksAtClose,
      ownerClosed: true,
      postCloseRetained: true,
    };
  } catch (cause) {
    failures.push(cause);
  }

  for (const close of [
    () => first?.application.dispose(),
    () => sibling?.application.dispose(),
    () => graph.dispose(),
    () => client.stop(),
    () => siblingWindow.close(),
    () => window.close(),
  ]) {
    try {
      await close();
    } catch (cause) {
      failures.push(cause);
    }
  }

  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "Installed cache check failed");

  assert.ok(receipt);
  return receipt;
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
        dataBinding: {
          application: hesperia.createDataApplication(),
          security: () => ({ kind: "none" }),
        },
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

async function checkNativeSubscriptionContract() {
  const session = "installed-graphql-subscription";
  const noneId = "installed-error-policy-none";
  const allId = "installed-error-policy-all";
  const cancelId = "installed-operation-cancel";
  const nativeWsClient = createClient({
    url: graphqlWsUrl,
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
  board.getFields().detail.resolve = async () => {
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
  const nativeCache = await checkNativeCacheContract();
  const borrowedQueryRetirement = await checkBorrowedQueryRetirement();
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
      package: entrypoints.hesperia.root,
      runtime: entrypoints["hesperia/runtime"].root,
      aeolia: entrypoints["hesperia/aeolia"].root,
    },
    nativeSubscription,
    nativeCache,
    borrowedQueryRetirement,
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
