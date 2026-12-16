import type { StandardSchemaV1 } from "@standard-schema/spec";

export interface NativeValidationGate {
  readonly started: Promise<void>;
  readonly promise: Promise<void>;
  start(): void;
}

export interface NativeValidationOptionsObservation {
  readonly abortSignal: AbortSignal | undefined;
  readonly signalReads: number;
  readonly validation: unknown;
}

export interface NativeValidationHarness {
  readonly counts: {
    searchInput: number;
    heldSearchInput: number;
    alternateSearchInput: number;
    searchOutput: number;
    alternateSearchOutput: number;
    heldSearchOutput: number;
    userInput: number;
    userOutput: number;
    nullableInput: number;
    prototypeOutput: number;
    saveInput: number;
    saveOutput: number;
  };
  readonly inputs: {
    readonly search: unknown[];
    readonly nullable: unknown[];
    readonly save: unknown[];
  };
  readonly gates: {
    heldSearchInput?: NativeValidationGate;
    heldSearchOutput?: NativeValidationGate;
    saveInput?: NativeValidationGate;
    saveOutput?: NativeValidationGate;
  };
  initialReady: Promise<unknown>[];
  aliasReady: Promise<unknown>[];
  failNextSearchOutput: boolean;
  queryViews: unknown[];
  revokeOnSchemaInput?: () => void;
  revokedSchemaOutputReads?: number;
  revokedSchemaError?: unknown;
  awaitedView?: unknown;
  awaitedActivated?: () => void;
  lateInputSignal?: AbortSignal;
  lateInputOptions?: NativeValidationOptionsObservation;
  lateInputResult?: Promise<
    { readonly state: "resolved" } | { readonly state: "rejected"; readonly error: unknown }
  >;
  proxyInputSignal?: AbortSignal;
  proxyBackingSignal?: AbortSignal;
  proxyInputResult?: Promise<
    { readonly state: "resolved" } | { readonly state: "rejected"; readonly error: unknown }
  >;
  proxySeedValue?: string;
  proxySeedReady?: Promise<unknown>;
  heldOutputRun?: Promise<unknown>;
  saveRun?: PromiseLike<{ readonly receipt: string }>;
  saveSignal?: AbortSignal;
  saveOptions?: NativeValidationOptionsObservation;
  saveRunPublished?: Promise<void>;
  saveRunSettled: boolean;
  saveFailureRun?: Promise<
    { readonly state: "resolved" } | { readonly state: "rejected"; readonly error: unknown }
  >;
  saveFailureStatus?: string;
  searchRevalidateRun?: Promise<unknown>;
  publishedReceipt?: string;
}

interface SearchInput {
  readonly terms: readonly string[];
}

interface NativeSearchRequest {
  readonly query: {
    readonly values: string[];
  };
}

interface NativeSearchOutput {
  readonly values: readonly string[];
  readonly delivery: number;
}

interface SearchOutput {
  readonly joined: string;
  readonly delivery: number;
}

interface AlternateSearchOutput {
  readonly tokens: readonly string[];
  readonly delivery: number;
}

interface UserRequest {
  readonly query: {
    readonly sort: string;
  };
  readonly headers: {
    readonly "x-tenant": string;
    readonly "x-global-head"?: string;
  };
}

interface NativeUserOutput {
  readonly id: string;
  readonly sort: string;
  readonly tenant: string;
}

interface UserOutput {
  readonly display: string;
}

interface NativeFileOutput {
  readonly version: string;
  readonly fileId: string;
  readonly title: string;
  readonly path: string;
}

interface FileOutput {
  readonly label: string;
}

interface SaveRequest {
  readonly body: {
    readonly name: string;
    readonly optimistic: string;
  };
  readonly query: {
    readonly source: string;
  };
  readonly headers: {
    readonly "x-save": string;
  };
}

interface NativeSaveOutput {
  readonly saved: string;
  readonly source: string;
  readonly marker: string;
}

interface SaveOutput {
  readonly receipt: string;
}

type ValidationResult<Output> = StandardSchemaV1.Result<Output>;

type Validator<Output> = (
  value: unknown,
) => ValidationResult<Output> | Promise<ValidationResult<Output>>;

const runtime = globalThis as typeof globalThis & {
  __hesperiaR16Validation?: NativeValidationHarness;
};

function schema<Input, Output>(
  vendor: string,
  validate: Validator<Output>,
): StandardSchemaV1<Input, Output> {
  return {
    "~standard": {
      version: 1,
      vendor,
      validate,
    },
  };
}

function record(): NativeValidationHarness | undefined {
  return runtime.__hesperiaR16Validation;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalid(message: string): StandardSchemaV1.FailureResult {
  return { issues: [{ message }] };
}

function takeGate(key: keyof NativeValidationHarness["gates"]): NativeValidationGate | undefined {
  const current = record();
  const gate = current?.gates[key];

  if (!current || !gate) return undefined;

  delete current.gates[key];
  gate.start();

  return gate;
}

function searchRequest(input: unknown): ValidationResult<NativeSearchRequest> {
  if (
    !isRecord(input) ||
    !Array.isArray(input.terms) ||
    !input.terms.every((term) => typeof term === "string")
  )
    return invalid("Search input must contain a string terms array");

  return {
    value: {
      query: { values: input.terms.map((term) => term.trim()) },
    },
  };
}

export const prototypeOutput = schema<{ readonly value: string }, { readonly value: string }>(
  "hesperia-imported-api-prototype-output",
  (input) => {
    const current = record();

    if (current) current.counts.prototypeOutput += 1;

    if (!isRecord(input) || typeof input.value !== "string")
      return invalid("Prototype route output must contain a string value");

    return { value: { value: `validated:${input.value}` } };
  },
);

export const searchInput = schema<SearchInput, NativeSearchRequest>(
  "hesperia-imported-api-search-input",
  (input) => {
    const current = record();

    if (current) {
      current.counts.searchInput += 1;
      current.inputs.search.push(input);
    }

    return searchRequest(input);
  },
);

export const heldSearchInput = schema<SearchInput, NativeSearchRequest>(
  "hesperia-imported-api-held-search-input",
  (input) => {
    const current = record();

    if (current) current.counts.heldSearchInput += 1;

    const gate = takeGate("heldSearchInput");

    return gate ? gate.promise.then(() => searchRequest(input)) : searchRequest(input);
  },
);

export const alternateSearchInput = schema<string, NativeSearchRequest>(
  "hesperia-imported-api-alternate-search-input",
  (input) => {
    const current = record();

    if (current) current.counts.alternateSearchInput += 1;

    if (typeof input !== "string") return invalid("Alternate search input must be a string");

    return {
      value: {
        query: { values: input.split(",").map((term) => term.trim()) },
      },
    };
  },
);

export const searchOutput = schema<NativeSearchOutput, SearchOutput>(
  "hesperia-imported-api-search-output",
  (input) => {
    const current = record();

    if (current) current.counts.searchOutput += 1;

    if (
      !isRecord(input) ||
      !Array.isArray(input.values) ||
      typeof input.delivery !== "number" ||
      !input.values.every((value) => typeof value === "string")
    )
      return invalid("Search output did not match the native result");

    if (current?.failNextSearchOutput) {
      current.failNextSearchOutput = false;

      return invalid("Search output was intentionally rejected");
    }

    const value: SearchOutput = {
      joined: input.values.join("|"),
      delivery: input.delivery,
    };

    return { value };
  },
);

export const alternateSearchOutput = schema<NativeSearchOutput, AlternateSearchOutput>(
  "hesperia-imported-api-alternate-search-output",
  (input) => {
    const current = record();

    if (current) current.counts.alternateSearchOutput += 1;

    if (
      !isRecord(input) ||
      !Array.isArray(input.values) ||
      typeof input.delivery !== "number" ||
      !input.values.every((value) => typeof value === "string")
    )
      return invalid("Alternate search output did not match the native result");

    return {
      value: {
        tokens: input.values.map((value) => value.toUpperCase()),
        delivery: input.delivery,
      },
    };
  },
);

export const userInput = schema<UserRequest, UserRequest>(
  "hesperia-imported-api-user-input",
  (input) => {
    const current = record();

    if (current) current.counts.userInput += 1;

    if (
      !isRecord(input) ||
      !isRecord(input.query) ||
      typeof input.query.sort !== "string" ||
      !isRecord(input.headers) ||
      typeof input.headers["x-tenant"] !== "string"
    )
      return invalid("User request did not match the native request");

    return {
      value: {
        query: { sort: input.query.sort.trim() },
        headers: input.headers as UserRequest["headers"],
      },
    };
  },
);

export const userOutput = schema<NativeUserOutput, UserOutput>(
  "hesperia-imported-api-user-output",
  (input) => {
    const current = record();

    if (current) current.counts.userOutput += 1;

    if (
      !isRecord(input) ||
      typeof input.id !== "string" ||
      typeof input.sort !== "string" ||
      typeof input.tenant !== "string"
    )
      return invalid("User output did not match the native result");

    return {
      value: {
        display: input.id + "|" + input.sort + "|" + input.tenant,
      },
    };
  },
);

export const nullableInput = schema<undefined, {}>(
  "hesperia-imported-api-nullable-input",
  (input) => {
    const current = record();

    if (current) {
      current.counts.nullableInput += 1;
      current.inputs.nullable.push(input);
    }

    if (input !== undefined) return invalid("Nullable request input must be undefined");

    return { value: {} };
  },
);

export const fileOutput = schema<NativeFileOutput, FileOutput>(
  "hesperia-imported-api-file-output",
  (input) => {
    if (
      !isRecord(input) ||
      typeof input.version !== "string" ||
      typeof input.fileId !== "string" ||
      typeof input.title !== "string" ||
      typeof input.path !== "string"
    )
      return invalid("The file response did not retain its native path captures.");

    return { value: { label: `${input.version}|${input.fileId}|${input.title}|${input.path}` } };
  },
);

export const saveInput = schema<SaveRequest, SaveRequest>(
  "hesperia-imported-api-save-input",
  (input) => {
    const current = record();

    if (current) {
      current.counts.saveInput += 1;
      current.inputs.save.push(input);
    }

    if (
      !isRecord(input) ||
      !isRecord(input.body) ||
      typeof input.body.name !== "string" ||
      typeof input.body.optimistic !== "string" ||
      !isRecord(input.query) ||
      typeof input.query.source !== "string" ||
      !isRecord(input.headers) ||
      typeof input.headers["x-save"] !== "string"
    )
      return invalid("Save request did not match the native request");

    const value: SaveRequest = {
      body: { name: input.body.name.trim(), optimistic: input.body.optimistic },
      query: { source: input.query.source },
      headers: { "x-save": input.headers["x-save"] },
    };
    const gate = takeGate("saveInput");

    return gate ? gate.promise.then(() => ({ value })) : { value };
  },
);

export const saveOutput = schema<NativeSaveOutput, SaveOutput>(
  "hesperia-imported-api-save-output",
  (input) => {
    const current = record();

    if (current) current.counts.saveOutput += 1;

    if (
      !isRecord(input) ||
      typeof input.saved !== "string" ||
      typeof input.source !== "string" ||
      typeof input.marker !== "string"
    )
      return invalid("Save output did not match the native result");

    const value: SaveOutput = {
      receipt: input.saved + "|" + input.source + "|" + input.marker,
    };
    const gate = takeGate("saveOutput");

    return gate ? gate.promise.then(() => ({ value })) : { value };
  },
);

export const failingSaveOutput = schema<NativeSaveOutput, SaveOutput>(
  "hesperia-imported-api-failing-save-output",
  () => invalid("Save output was intentionally rejected"),
);

export const heldSearchOutput = schema<NativeSearchOutput, SearchOutput>(
  "hesperia-imported-api-held-search-output",
  (input) => {
    const current = record();

    if (current) current.counts.heldSearchOutput += 1;

    if (
      !isRecord(input) ||
      !Array.isArray(input.values) ||
      typeof input.delivery !== "number" ||
      !input.values.every((value) => typeof value === "string")
    )
      return invalid("Held search output did not match the native result");

    const value: SearchOutput = {
      joined: input.values.join("|"),
      delivery: input.delivery,
    };
    const gate = takeGate("heldSearchOutput");

    return gate ? gate.promise.then(() => ({ value })) : { value };
  },
);
