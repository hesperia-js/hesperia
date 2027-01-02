import type { Cache, InMemoryCache, OperationVariables } from "@apollo/client";
import { getOperationAST, valueFromASTUntyped } from "graphql";
import type {
  DocumentNode,
  FragmentDefinitionNode,
  SelectionNode,
  SelectionSetNode,
} from "graphql";

type Path = readonly string[];
type NormalizedFields = ReadonlyMap<string, ReadonlySet<string>>;

export interface QueryConfirmation {
  readonly representation: object;
  readonly input: unknown;
  readonly fields: NormalizedFields;
}

export interface CacheNotice<T> {
  readonly diff: Cache.DiffResult<T>;
  readonly supersedesExecution?: object;
  readonly supplied: readonly Path[];
  readonly rawPublication?: true;
  readonly refreshPublication?: true;
}

function own(value: unknown, name: string): unknown {
  if (value === null || typeof value !== "object") return undefined;

  const field = Object.getOwnPropertyDescriptor(value, name);

  return field && Object.hasOwn(field, "value") ? field.value : undefined;
}

/** Snapshot own field presence before invoking Apollo's cache policies. @internal */
export function responseShape(value: unknown, active = new Set<object>()): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value !== "object") return true;
  if (active.has(value)) return undefined;

  active.add(value);

  if (Array.isArray(value)) {
    const items: unknown[] = [];

    for (let index = 0; index < value.length; index++) {
      items.push(responseShape(own(value, String(index)), active));
    }

    active.delete(value);
    return items;
  }

  const fields: Record<string, unknown> = Object.create(null);

  for (const name of Object.keys(value)) {
    const entry = own(value, name);

    if (entry !== undefined) fields[name] = responseShape(entry, active);
  }

  active.delete(value);

  return fields;
}

function included(selection: SelectionNode, variables: OperationVariables): boolean {
  for (const directive of selection.directives ?? []) {
    const name = directive.name.value;

    if (name === "client") return false;
    if (name !== "include" && name !== "skip") continue;

    const condition = directive.arguments?.find((arg) => arg.name.value === "if");

    if (!condition || valueFromASTUntyped(condition.value, variables) !== (name === "include"))
      return false;
  }

  return true;
}

const selectedQuery = Symbol("normalized Query fields");

// Only a normalized reference connects two different operations. Read the
// actual selected field on that entity, never all the keys in its cache record.
function visitEntityFields(
  cache: InMemoryCache,
  root: "ROOT_MUTATION" | "ROOT_QUERY",
  document: DocumentNode,
  supplied: OperationVariables | undefined,
  result: unknown,
  visit: (id: string, key: string, path: Path, stored: unknown) => void,
  snapshot?: ReturnType<InMemoryCache["extract"]>,
): void {
  const operation = getOperationAST(document);

  if (!operation || operation.operation !== (root === "ROOT_MUTATION" ? "mutation" : "query"))
    return;

  const variables: OperationVariables = { ...supplied };
  const fragments = new Map<string, FragmentDefinitionNode>();

  for (const variable of operation.variableDefinitions ?? []) {
    const name = variable.variable.name.value;

    if (!Object.hasOwn(variables, name) && variable.defaultValue)
      variables[name] = valueFromASTUntyped(variable.defaultValue);
  }

  for (const def of document.definitions) {
    if (def.kind === "FragmentDefinition") fragments.set(def.name.value, def);
  }

  const records = snapshot ?? cache.extract(false);
  const active = new Set<SelectionSetNode>();

  const sources = new Map<unknown[], unknown>();
  const pending: (() => void)[] = [];

  function walk(
    set: SelectionSetNode,
    id: string,
    object: unknown,
    path: Path,
    throughList?: () => boolean,
  ): void {
    const record = own(records, id);
    const typename = own(record, "__typename");

    if (!record || typeof typename !== "string" || active.has(set)) return;

    active.add(set);

    try {
      for (const selection of set.selections) {
        if (!included(selection, variables)) continue;

        if (selection.kind !== "Field") {
          const fragment =
            selection.kind === "InlineFragment"
              ? selection
              : (fragments.get(selection.name.value) ?? cache.lookupFragment(selection.name.value));

          if (fragment && cache.fragmentMatches(fragment, typename))
            walk(fragment.selectionSet, id, object, path, throughList);

          continue;
        }

        const fieldName = selection.name.value;
        const name = selection.alias?.value ?? fieldName;
        const value = object === selectedQuery ? selectedQuery : own(object, name);

        if (value === undefined || fieldName === "__typename") continue;

        // Do not invoke an app's key, read or merge function a second time to infer a match.
        if (
          cache.policies.hasKeyArgs(typename, fieldName) ||
          cache.policies.getReadFunction(typename, fieldName) ||
          cache.policies.getMergeFunction(typename, fieldName, undefined)
        )
          continue;

        const key = cache.policies.getStoreFieldName({
          typename,
          fieldName,
          field: selection,
          variables,
        });
        const stored = own(record, key);

        if (stored === undefined) continue;

        const next = [...path, name];
        const children = selection.selectionSet;

        if (!children || (value === null && !Array.isArray(stored))) {
          if (id !== root) {
            if (throughList) {
              pending.push(() => {
                if (throughList()) visit(id, key, next, stored);
              });
            } else visit(id, key, next, stored);
          }

          continue;
        }

        const follow = (link: unknown, item: unknown, allowed?: () => boolean): void => {
          const reference = own(link, "__ref");

          if (typeof reference !== "string" || !item || Array.isArray(item)) return;

          const childType = own(own(records, reference), "__typename");

          if (
            typeof childType === "string" &&
            !cache.policies.getMergeFunction(typename, fieldName, childType)
          )
            walk(children, reference, item, next, allowed);
        };

        // Only ordinary mutation writes preserve list order. Two response
        // aliases can write the same cache field, leaving just the final list.
        if (root === "ROOT_MUTATION" && Array.isArray(stored)) {
          if (
            !Array.isArray(value) ||
            stored.length !== value.length ||
            selection.directives?.some((directive) => directive.name.value === "stream") ||
            (sources.has(stored) && sources.get(stored) !== value)
          ) {
            sources.set(stored, undefined);
            continue;
          }

          sources.set(stored, value);
          const allowed = () => sources.get(stored) === value && (!throughList || throughList());

          for (let index = 0; index < value.length; index++) {
            follow(own(stored, String(index)), own(value, String(index)), allowed);
          }
        } else follow(stored, value, throughList);
      }
    } finally {
      active.delete(set);
    }
  }

  walk(operation.selectionSet, root, result, []);

  for (const confirm of pending) confirm();
}

/** Capture presence before Apollo's application update can copy older fields. @internal */
export function mutationWrite(
  cache: InMemoryCache,
  query: DocumentNode,
  variables: OperationVariables | undefined,
  result: unknown,
): NormalizedFields {
  const fields = new Map<string, Set<string>>();

  visitEntityFields(cache, "ROOT_MUTATION", query, variables, result, (id, key) => {
    let selected = fields.get(id);

    if (!selected) fields.set(id, (selected = new Set()));

    selected.add(key);
  });

  return fields;
}

/** Confirmed cache coordinates and their corresponding Query response paths. @internal */
export interface DirectCoverage {
  readonly fields: NormalizedFields;
  readonly paths: readonly Path[];
}

/** Keep the actual Query names and pre-write values only until the root batch ends. @internal */
export function captureDirectFields(
  cache: InMemoryCache,
  document: DocumentNode,
  variables: OperationVariables,
) {
  const selected: { id: string; key: string; path: Path; before: unknown }[] = [];

  visitEntityFields(
    cache,
    "ROOT_QUERY",
    document,
    variables,
    selectedQuery,
    (id, key, path, before) => {
      selected.push({ id, key, path: ["data", ...path], before });
    },
  );

  if (!selected.length) return undefined;

  return (supplied: NormalizedFields): DirectCoverage => {
    const committed = cache.extract(false);
    const fields = new Map<string, Set<string>>();
    const paths: Path[] = [];

    for (const { id, key, path, before } of selected) {
      // An explicit equal write confirms a field. A callback that merely
      // copies its previous value does not confirm an omitted field.
      if (!supplied.get(id)?.has(key) && Object.is(before, own(own(committed, id), key))) continue;

      let keys = fields.get(id);

      if (!keys) fields.set(id, (keys = new Set()));

      keys.add(key);
      paths.push(path);
    }

    return { fields, paths };
  };
}

/** Restore confirmed fields inside the original writer's replay, before any later layer. @internal */
export function replayDirectFields(
  cache: InMemoryCache,
  covered: DirectCoverage,
  replay: () => void,
): void {
  if (!covered.fields.size) return replay();

  const preceding = cache.extract(true);

  replay();

  for (const [id, keys] of covered.fields) {
    const record = preceding[id];

    cache.modify({
      id,
      broadcast: false,
      fields(value, { storeFieldName, DELETE }) {
        if (!keys.has(storeFieldName)) return value;

        const prior = record?.[storeFieldName];

        return prior === undefined ? DELETE : prior;
      },
    });
  }
}

// Compare only the own fields of records along a path we just restored.
// A spread of frozen cache data can differ in writability without predicting a field.
function matchesRestoredRecord(
  previous: unknown,
  predicted: object,
  fields: PropertyDescriptorMap,
): boolean {
  if (!previous || typeof previous !== "object" || !Object.isExtensible(predicted)) return false;

  const prototype = Object.getPrototypeOf(predicted);

  if (
    (prototype !== Object.prototype && prototype !== null) ||
    Object.getPrototypeOf(previous) !== prototype
  )
    return false;

  const frozen = Object.isFrozen(previous);

  if (!frozen && !Object.isExtensible(previous)) return false;

  const keys = Reflect.ownKeys(fields);
  const before = Reflect.ownKeys(previous);

  return (
    keys.length === before.length &&
    keys.every((key, index) => {
      if (typeof key !== "string" || key !== before[index]) return false;

      const prior = Object.getOwnPropertyDescriptor(previous, key);
      const field = fields[key]!;

      return (
        !!prior &&
        Object.hasOwn(prior, "value") &&
        Object.hasOwn(field, "value") &&
        prior.enumerable &&
        prior.writable === !frozen &&
        prior.configurable === !frozen &&
        field.enumerable &&
        field.writable &&
        field.configurable &&
        Object.is(prior.value, field.value)
      );
    })
  );
}

function restoreField(previous: unknown, predicted: unknown, path: Path, start: number): unknown {
  if (start === path.length) return previous;
  if (!predicted || typeof predicted !== "object" || Array.isArray(predicted)) return predicted;
  if (Object.is(previous, predicted)) return predicted;

  const key = path[start]!;
  const field = Object.getOwnPropertyDescriptor(predicted, key);

  if (!field || !Object.hasOwn(field, "value")) return predicted;

  const value = restoreField(own(previous, key), field.value, path, start + 1);
  const unchanged = Object.is(value, field.value);
  const descriptors = Object.getOwnPropertyDescriptors(predicted);

  if (!unchanged) {
    if (value === undefined) delete descriptors[key];
    else descriptors[key] = { ...field, value };
  }

  if (matchesRestoredRecord(previous, predicted, descriptors)) return previous;

  return unchanged ? predicted : Object.create(Object.getPrototypeOf(predicted), descriptors);
}

/** Apply the same confirmed response paths when Aeolia folds the remaining predictions. @internal */
export function replayDirectResult<T>(
  current: T | undefined,
  prediction: T,
  covered: DirectCoverage,
): T {
  let result: unknown = prediction;

  for (const path of covered.paths) result = restoreField(current, result, path, 0);

  return result as T;
}

function matchingPaths(
  cache: InMemoryCache,
  document: DocumentNode,
  variables: OperationVariables,
  result: unknown,
  fields: NormalizedFields,
): readonly Path[] {
  const paths = new Map<string, Path>();

  visitEntityFields(cache, "ROOT_QUERY", document, variables, result, (id, key, path) => {
    if (fields.get(id)?.has(key)) paths.set(JSON.stringify(path), Object.freeze(["data", ...path]));
  });

  return Object.freeze([...paths.values()]);
}

/** Check retained Query coordinates without evaluating its cache read policy. @internal */
export function matchesConfirmedFields(
  cache: InMemoryCache,
  document: DocumentNode,
  variables: OperationVariables,
  result: unknown,
  fields: QueryConfirmation["fields"],
): boolean {
  return matchingPaths(cache, document, variables, result, fields).length > 0;
}

/** Test retained coordinates against the current normalized fields without running a cache read. @internal */
export function changedConfirmedFields(
  cache: InMemoryCache,
  document: DocumentNode,
  variables: OperationVariables,
  result: unknown,
  fields: QueryConfirmation["fields"],
  snapshot?: ReturnType<InMemoryCache["extract"]>,
): boolean {
  let changed = false;

  visitEntityFields(
    cache,
    "ROOT_QUERY",
    document,
    variables,
    result,
    (id, key, path, stored) => {
      if (!fields.get(id)?.has(key)) return;

      let prior = result;

      for (const part of path) prior = own(prior, part);

      if (!Object.is(prior, stored)) changed = true;
    },
    snapshot,
  );

  return changed;
}

/** Capture normalized fields supplied by an authenticated query response. @internal */
export function queryWrite(
  cache: InMemoryCache,
  query: DocumentNode,
  variables: OperationVariables,
  result: unknown,
) {
  const fields = new Map<string, Set<string>>();

  visitEntityFields(cache, "ROOT_QUERY", query, variables, result, (id, key) => {
    let selected = fields.get(id);

    if (!selected) fields.set(id, (selected = new Set()));
    selected.add(key);
  });

  return fields;
}

interface Primary {
  readonly cache: InMemoryCache;
  readonly input: unknown;
  readonly missed: (pending: Delivery) => void;
}

interface Delivery {
  readonly fields: NormalizedFields;
  readonly waiting: Set<Primary>;
  readonly failures: unknown[];
}

const primaries = new WeakMap<object, Set<Primary>>();
const broadcasts = new WeakMap<InMemoryCache, Delivery>();

/** Keep the receiver in the registry only while its original Watch is installed. @internal */
export function observeConfirmations<T>(
  cache: InMemoryCache,
  document: DocumentNode,
  representation: object,
  input: OperationVariables,
  notify: (notice: CacheNotice<T>) => void,
) {
  let readers = primaries.get(representation);

  if (!readers) primaries.set(representation, (readers = new Set()));

  let stopped = false;
  const reader: Primary = {
    cache,
    input,
    missed(pending) {
      if (stopped || !pending.waiting.has(reader)) return;

      const diff = cache.diff<T>({ query: document, variables: input, optimistic: false });

      if (!stopped && diff.complete && pending.waiting.delete(reader)) deliver(pending, diff, true);
    },
  };

  function deliver(
    pending: Delivery,
    diff: Cache.DiffResult<T>,
    silent: boolean,
    rawPublication = false,
  ): void {
    const supplied = diff.complete
      ? matchingPaths(cache, document, input, diff.result, pending.fields)
      : [];

    if (!stopped && (!silent || supplied.length))
      notify({ diff, supplied, ...(rawPublication ? { rawPublication: true as const } : {}) });
  }

  return {
    installed() {
      if (!stopped) readers.add(reader);
    },
    confirm(diff: Cache.DiffResult<T>, fields: QueryConfirmation["fields"]) {
      if (stopped) return;

      const pending = broadcasts.get(cache);

      if (pending?.waiting.delete(reader)) deliver(pending, diff, false, true);
      else deliver({ fields, waiting: new Set(), failures: [] }, diff, false, true);
    },
    receive(diff: Cache.DiffResult<T>, rawPublication = false) {
      if (stopped) return;

      // Apollo installs the Watch before its synchronous first delivery.
      // Nested updates during that delivery already have a live receiver.
      readers.add(reader);

      const pending = broadcasts.get(cache);

      if (pending?.waiting.delete(reader)) {
        try {
          deliver(pending, diff, false, rawPublication);
        } catch (cause) {
          pending.failures.push(cause);
        }
      } else {
        notify({
          diff,
          supplied: [],
          ...(rawPublication ? { rawPublication: true as const } : {}),
        });
      }
    },
    stop() {
      stopped = true;
      readers.delete(reader);
    },
  };
}

/** Give each root batch its own set of receivers, including an equal diff. @internal */
export function broadcastConfirmation(
  cache: InMemoryCache,
  confirmation: QueryConfirmation | undefined,
  broadcast: () => void,
): void {
  const parent = broadcasts.get(cache);

  if (!confirmation) {
    if (!parent) return broadcast();

    broadcasts.delete(cache);

    try {
      return broadcast();
    } finally {
      broadcasts.set(cache, parent);
    }
  }

  const waiting = new Set(
    [...(primaries.get(confirmation.representation) ?? [])].filter(
      (reader) => reader.cache === cache && Object.is(reader.input, confirmation.input),
    ),
  );
  const failures: unknown[] = [];
  const pending = { fields: confirmation.fields, waiting, failures };

  broadcasts.set(cache, pending);

  try {
    try {
      broadcast();
    } catch (cause) {
      failures.unshift(cause);
    }

    for (const reader of waiting) {
      try {
        reader.missed(pending);
      } catch (cause) {
        failures.push(cause);
      }
    }
  } finally {
    if (parent) broadcasts.set(cache, parent);
    else broadcasts.delete(cache);
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1)
    throw new AggregateError(failures, "Cache broadcast and Query confirmation failed");
}
