import * as client from "hesperia/client";
import type { MountedApplication } from "hesperia/runtime";
import {
  client as clientCapability,
  type Form,
  type FormOptions,
  type FormRunOptions,
} from "hesperia/client";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { debounce, throttle } from "hesperia/scheduling";
import { beforeLeave, navigation, type HesperiaNavigation } from "hesperia/navigation";
// @ts-expect-error beforeLeave is exposed by hesperia/navigation, not hesperia/routing.
import { beforeLeave as legacyBeforeLeave } from "hesperia/routing"; // oxlint-disable-line no-unused-vars
import { Router, route, type Route } from "hesperia/routing";
import { env } from "hesperia/env";
import { SETTINGS } from "hesperia/config/public";
import { defineConfig, type Plugin } from "@hesperia/tooling";
import { checkProjectModules, type ProjectCheckingResult } from "@hesperia/compiler";
import {
  analyzeModule,
  collectMarkupSvgFacts,
  type SvgAdvisoryFacts,
} from "@hesperia/compiler/tooling";
import type {
  editorInProjectProcess,
  PreparedPluginEditor,
} from "@hesperia/tooling/project-service";

interface ValidationInput {
  readonly source: string;
}

interface ValidationOutput {
  readonly normalized: string;
}

function isValidationInput(value: unknown): value is ValidationInput {
  return (
    typeof value === "object" &&
    value !== null &&
    "source" in value &&
    typeof value.source === "string"
  );
}

const schema: StandardSchemaV1<ValidationInput, ValidationOutput> = {
  "~standard": {
    version: 1,
    vendor: "hesperia-installed-consumer",
    validate(value) {
      if (!isValidationInput(value)) return { issues: [{ message: "Expected source" }] };

      return { value: { normalized: value.source.trim() } };
    },
  },
};

const formOptions: FormOptions<ValidationInput> = {
  map(formData) {
    const source = formData.get("source");

    if (typeof source !== "string") throw new TypeError("Expected a source field");

    return { source };
  },
};

const validation: Form<ValidationInput, ValidationOutput> = client.form(schema, formOptions);
const directRun = validation.run({ source: " Ada " });
const directRunId: number = directRun.id;
const directRunSignal: AbortSignal = directRun.signal;

directRun.cancel();
const directResult: StandardSchemaV1.Result<ValidationOutput> = await directRun;
const runOptions: FormRunOptions = { submitter: document.createElement("button") };
const formRun = validation.runForm(document.createElement("form"), runOptions);
const formResult: StandardSchemaV1.Result<ValidationOutput> = await formRun;

// @ts-expect-error a form run requires the schema input
validation.run();

const wrongFormOptions = { map: () => ({ source: 42 }) };

// @ts-expect-error the map must return the schema input shape
const rejectedFormOptions: FormOptions<ValidationInput> = wrongFormOptions;

void rejectedFormOptions;

const ordinaryTask = client.task(() => (input: string) => input);

// @ts-expect-error reset is part of form validation, not ordinary tasks
ordinaryTask.reset();

const scheduledOptional = debounce((value = "default") => value.length, 10);
const scheduledNumber: Promise<number> = scheduledOptional();
const scheduledRest = throttle(
  async (first: string, ...rest: number[]) => first.length + rest.length,
  2,
  100,
);
const scheduledAsyncNumber: Promise<number> = scheduledRest("value", 1, 2);
const scheduledSame: typeof scheduledRest = scheduledRest.unref().ref();
const scheduledPending: Promise<number> | null = scheduledRest.pending;

// @ts-expect-error the callback's required first argument stays required
scheduledRest();

// @ts-expect-error callback argument types remain checked
scheduledRest(42);

// @ts-expect-error throttle has no flush control
scheduledRest.flush();

// @ts-expect-error the awaited callback result remains numeric
const scheduledWrong: Promise<string> = scheduledOptional();

void [scheduledNumber, scheduledAsyncNumber, scheduledSame, scheduledPending, scheduledWrong];

void [directRunId, directRunSignal, directResult, formResult, validation.value()];

const plugin: Plugin<{ value: string }> = { name: "typed" };
const configured = defineConfig({ plugins: [plugin] });
const palette: "packed plugin data" = SETTINGS.palette;
const flag: true = SETTINGS.flags[0];

void [configured, palette, flag];
const count = client.state(0);
const inputlessTask = client.task(() => async () => 42);
const inputlessResult: number = await inputlessTask.run();

await inputlessTask.run(undefined);

// @ts-expect-error an inputless task does not accept a payload
inputlessTask.run("unexpected");

const capabilityTask = clientCapability.task(() => () => "ready");
const capabilityResult: string = await capabilityTask.run();
const optionalTask = client.task(() => (input?: string) => input ?? "default");
const optionalResult: string = await optionalTask.run();

optionalTask.run("provided");

optionalTask.run(undefined);

// @ts-expect-error optional input still checks supplied values
optionalTask.run(42);

const defaultedTask = clientCapability.task(
  () =>
    async (input = "default") =>
      input,
);
const defaultedResult: string = await defaultedTask.run();

defaultedTask.run("provided");

// @ts-expect-error a default value does not erase the input type
defaultedTask.run(42);

// @ts-expect-error optional parameters do not erase the output type
const wrongOptionalResult: number = await optionalTask.run();

void wrongOptionalResult;
const requiredUndefinedTask = client.task(() => (input: string | undefined) => input ?? "default");

requiredUndefinedTask.run(undefined);

requiredUndefinedTask.run("provided");

// @ts-expect-error a required parameter accepting undefined is not an optional parameter
requiredUndefinedTask.run();

const conditionalTask = client.task((): (() => number) | ((input: string) => number) =>
  count() > 0 ? () => 0 : (input: string) => input.length,
);
const conditionalResult: number = await conditionalTask.run("provided");

// @ts-expect-error every possible operation must allow an omitted input
conditionalTask.run();

// @ts-expect-error a required operation cannot receive the optional operation's undefined input
conditionalTask.run(undefined);

const explicitTask = client.task<string, number>(() => (input) => input.length);
const explicitResult: number = await explicitTask.run("provided");

// @ts-expect-error an explicit required input still needs an argument
explicitTask.run();

const callableInputTask = client.task<(name: string) => string>(() => (input) => input("Ada"));

callableInputTask.run((name) => name.toUpperCase());

// @ts-expect-error a callable input is a required payload, not the task's operation type
callableInputTask.run();

// @ts-expect-error a task receives one payload, not multiple required arguments
client.task(() => (first: string, second: number) => first + second);

const inputTask = client.task(() => async (input: { name: string }) => input.name);
const inputResult: string = await inputTask.run({ name: "Ada" });

// @ts-expect-error the callback's required input stays required
inputTask.run();

// @ts-expect-error the callback's input type stays checked
inputTask.run({ name: 42 });

const unionTask = client.task(() => (input: string | number) => String(input));

unionTask.run("one");

unionTask.run(1);

// @ts-expect-error a union of required inputs does not make the input optional
unionTask.run();

const unknownTask = client.task(() => (input: unknown) => String(input));

unknownTask.run(undefined);

// @ts-expect-error explicitly accepting unknown still declares an input
unknownTask.run();

void [
  inputlessResult,
  capabilityResult,
  optionalResult,
  defaultedResult,
  conditionalResult,
  explicitResult,
  inputResult,
];
const typedNavigation: HesperiaNavigation = navigation;

beforeLeave(() => true);

void typedNavigation;
void Router;

function checkLiteralRouteTagTypes(): void {
  const withoutLoader = route({ tags: ["catalog"] });
  const declaration = route({
    tags: ["products", "catalog"],
    load: () => ({ kind: "product" as const }),
  });
  const tags: readonly string[] = declaration.tags;
  const fixedTags: readonly string[] = withoutLoader.tags;
  const result: "product" = declaration.load().kind;

  // @ts-expect-error tags on a route without a loader remain readonly
  withoutLoader.tags = [];
  // @ts-expect-error literal route tags cannot be replaced through the returned declaration
  declaration.tags = [];
  // @ts-expect-error literal route tag elements cannot be replaced
  declaration.tags[0] = "other";
  // @ts-expect-error literal route tags cannot be extended
  declaration.tags.push("other");

  void [tags, fixedTags, result];
}

void checkLiteralRouteTagTypes;

function checkInstalledRouteDeclarationTypes(): void {
  const declaration = route({ tags: ["products", "catalog"], load: () => "product" as const });
  const tags: readonly ["products", "catalog"] = declaration.tags;
  const values = ["mutable"];
  const fromArray = route({ tags: values });
  const optional = route({});
  const optionalGuard: Route.Guard | undefined = optional.guard;
  const optionalHeaders: Readonly<Record<string, string>> | undefined = optional.headers;
  const optionalLoad: unknown = optional.load;
  const optionalTags: readonly string[] | undefined = optional.tags;
  const pattern = route<"products/[id]">({ guard: ({ params }) => params.id.length > 0 });
  const typedGuard: Route.Guard<"products/[id]"> | undefined = pattern.guard;

  // @ts-expect-error misspelled untagged declaration fields remain errors
  route({ load: () => "", gaurd: () => false });
  // @ts-expect-error misspelled tagged declaration fields remain errors
  route({ tags: ["products"], gaurd: () => false });
  // @ts-expect-error route tag declarations are readonly
  declaration.tags = [];
  // @ts-expect-error route tag elements cannot be replaced
  declaration.tags[0] = "other";
  // @ts-expect-error route tag arrays cannot be extended
  declaration.tags.push("other");
  // @ts-expect-error a mutable input array is readonly through the declaration
  fromArray.tags.push("other");
  void [tags, optionalGuard, optionalHeaders, optionalLoad, optionalTags, typedGuard];
}

void checkInstalledRouteDeclarationTypes;

function checkExplicitRouteTypes(): void {
  type Tags = readonly ["catalog", "products"];
  const load = () => ({ kind: "product" as const });
  const explicitTags = route<Tags>({ tags: ["catalog", "products"] });
  const explicitLoader = route<typeof load>({ load });
  const explicitPair = route<Tags, typeof load>({ tags: ["catalog", "products"], load });
  const tags: Tags = explicitTags.tags;
  const pairTags: Tags = explicitPair.tags;
  const loader: "product" = explicitLoader.load().kind;
  const pairLoader: "product" = explicitPair.load().kind;

  // @ts-expect-error an authored tag tuple must match the declaration
  route<Tags, typeof load>({ tags: ["products", "catalog"], load });
  // @ts-expect-error the authored loader type is retained by the tagged overload
  route<Tags, typeof load>({ tags: ["catalog", "products"], load: () => ({ kind: "other" }) });

  const nestedResponse = () => ({ nested: new Response() });

  // @ts-expect-error tags must not open an inferred overload for unsupported loader results
  route({ tags: ["catalog"], load: nestedResponse });
  // @ts-expect-error explicit loader types do not waive response admission
  route<typeof nestedResponse>({ load: nestedResponse });
  // @ts-expect-error explicit tagged loader types do not waive response admission
  route<Tags, typeof nestedResponse>({ tags: ["catalog", "products"], load: nestedResponse });

  const invalid = { load: () => ({ hidden: Symbol("hidden") }) };

  // @ts-expect-error static overload defaults must not admit an invalid request result
  route<"/products", typeof invalid>(invalid);

  const request = { load };
  const product: "product" = route<"/products", typeof request>(request).load().kind;

  route<"/products", { load: string }>({
    freshness: "retain",
    load: ({ inputs }) => inputs.load.toUpperCase(),
  });

  route<"/optional", { load?: () => symbol }>({
    freshness: "retain",
    load: ({ inputs }) => inputs.load === undefined,
  });

  void [tags, pairTags, loader, pairLoader, product];
}

void checkExplicitRouteTypes;

function checkStaticLoaderTagTypes(context: Route.StaticLoadContext): void {
  const product = { sku: "p1" } as const;
  const tagged = context.tags.result(product, ["item"] as const);
  const exact: Route.StaticLoadResult<typeof product> = tagged;

  type Data = Route.StaticLoadData<Awaited<Promise<typeof tagged | Response | undefined>>>;
  const data: Exclude<Data, Response | undefined> = product;
  const sku: "p1" = data.sku;

  void [exact, sku];

  // @ts-expect-error ordinary page data cannot construct a static result
  const lookalike: typeof tagged = { value: product, tags: ["item"] };
  // @ts-expect-error copying a result loses its invocation identity
  const copy: typeof tagged = { ...tagged };
  const ordinary = { value: product, tags: ["ordinary"] };
  const inferred: Route.StaticLoadData<typeof ordinary> = ordinary;
  const requestPage: Route.LoadValue<typeof ordinary> = ordinary;
  const final = context.tags.result(ordinary, ["item"]);
  const staticPage: Route.StaticLoadValue<typeof final> = final;
  const mutable: Route.StaticLoadData<typeof staticPage> = requestPage;

  mutable.tags.push("more");

  const snapshot: readonly string[] = ["payload"];
  const valid: Route.LoadValue<typeof snapshot> = snapshot;
  const taggedList = context.tags.result(snapshot, []);
  const accepted: Route.StaticLoadValue<typeof taggedList> = taggedList;

  void [valid, accepted];

  // The declaration cannot distinguish this numeric push override from an ordinary mutable array.
  const nativePush = ["item"];
  const overwrittenPush = Object.assign(["item"], { push: (): number => 1 });
  const ordinaryWithSameType: typeof overwrittenPush = nativePush;
  const replacementWithArrayType: typeof nativePush = overwrittenPush;
  const requestArray: Route.LoadValue<typeof overwrittenPush> = ordinaryWithSameType;
  const taggedArray = context.tags.result(ordinaryWithSameType, []);
  const staticArray: Route.StaticLoadValue<typeof taggedArray> = taggedArray;

  void [replacementWithArrayType, requestArray, staticArray];

  const badMember = Object.assign(["item"], { extra: Symbol("unsupported") });
  const methodName = Object.assign(snapshot, { push: () => 1 });
  const hidden = [Symbol("invalid")];
  const staticBadMember = context.tags.result(badMember, []);
  const staticMethod = context.tags.result(methodName, []);
  const staticHidden = context.tags.result(hidden, []);

  // @ts-expect-error a mutable array's additional own member still needs checking
  const badRequest: Route.LoadValue<typeof badMember> = badMember;
  // @ts-expect-error the static result cannot hide an unsupported own member
  const badStatic: Route.StaticLoadValue<typeof staticBadMember> = staticBadMember;
  // @ts-expect-error a readonly array has no built-in push method
  const extraRequest: Route.LoadValue<typeof methodName> = methodName;
  // @ts-expect-error own push remains visible to the static declaration guard
  const extraStatic: Route.StaticLoadValue<typeof staticMethod> = staticMethod;
  // @ts-expect-error array elements must be transferable request data
  const itemRequest: Route.LoadValue<typeof hidden> = hidden;
  // @ts-expect-error a static result cannot publish an unsupported element
  const itemStatic: Route.StaticLoadValue<typeof staticHidden> = staticHidden;

  void [badRequest, badStatic, extraRequest, extraStatic, itemRequest, itemStatic];

  void [copy, inferred.value.sku];

  // @ts-expect-error final tags must be strings
  context.tags.result(product, [1]);
  const unsupported = context.tags.result({ nested: new Response() }, []);
  // @ts-expect-error an unsupported nested response cannot be returned through a static result
  const invalid: Route.StaticLoadValue<typeof unsupported> = unsupported;
  // @ts-expect-error a request loader cannot return a static result
  const requestResult: Route.LoadValue<typeof tagged> = tagged;

  void [lookalike, invalid, requestResult];

  context.tags.set(["item"]);
  context.tags.update((current) => {
    // @ts-expect-error updater snapshots are readonly
    current.push("invalid");
    return [...current, "another"];
  });
  // @ts-expect-error dynamic tag values are strings
  context.tags.set([1]);
  // @ts-expect-error the context's tag handle cannot be replaced
  context.tags = { set() {}, update() {} };
}

void checkStaticLoaderTagTypes;
// @ts-expect-error beforeLeave is not a Client capability.
clientCapability.navigation; // oxlint-disable-line no-unused-expressions
const result: Promise<ProjectCheckingResult> = checkProjectModules([]);

void result;
const parsedSvg: SvgAdvisoryFacts = collectMarkupSvgFacts([
  { kind: "element", namespace: "http://www.w3.org/2000/svg", localName: "svg" },
]);
const authoredSvg: SvgAdvisoryFacts | undefined = analyzeModule(
  "export function Icon() { return <svg />; }",
  { filename: "Icon.tsx" },
).svgFacts;

type EditorResult = Awaited<ReturnType<typeof editorInProjectProcess>>;
declare const editorResult: EditorResult;

const editorSvg: SvgAdvisoryFacts | undefined = editorResult.svgFacts?.[0]?.facts;

declare const preparedEditor: PreparedPluginEditor;
const preparedSvg: SvgAdvisoryFacts | undefined = preparedEditor.svgFacts?.[0]?.facts;

void [parsedSvg, authoredSvg, editorSvg, preparedSvg];

const required: string = env("TOKEN", "fallback");
const optional: string | undefined = env("TOKEN", undefined, true);
const numeric: number = env.num("PORT", 3000);
const optionalNumeric: number | undefined = env.num("PORT", undefined, true);
const boolean: boolean = env.bool("FEATURE_ENABLED");

void [required, optional, numeric, optionalNumeric, boolean];
// @ts-expect-error optional environment values can be undefined
const wrongOptional: string = env("TOKEN", undefined, true);

void wrongOptional;

const cleanupEvents: string[] = [];

function checkMountedCleanupTypes(application: MountedApplication): void {
  const cleanupRegistration: void = client.cleanup(() => cleanupEvents.push("cleanup"));
  const disposal: Promise<void> = application.dispose();
  const synchronousDisposal: void = application.disposeSync();
  const settled: Promise<void> = application.settled();

  void [cleanupRegistration, disposal, synchronousDisposal, settled];
}

void checkMountedCleanupTypes;
// @ts-expect-error numeric state is not a string
const wrong: string = count();

void wrong;
