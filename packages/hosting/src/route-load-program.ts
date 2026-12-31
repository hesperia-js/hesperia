import type { Route } from "hesperia/routing";
import { RenderFault } from "hesperia/runtime";

/** One compiled route loader, in root-to-leaf execution order. */
export interface MatchedRouteLoadActionV1 {
  /** Identity of the route file that declared this loader. */
  readonly producingRouteId: string;
  /** The checked loader function captured from that route module. */
  readonly load: Route.Load;
}

/** The matched route loaders captured for one page. */
export interface MatchedRouteLoadProgramV1 {
  /** Program format version. */
  readonly version: 1;
  /** Route loaders ordered from the root layout through the matched page. */
  readonly actions: readonly MatchedRouteLoadActionV1[];
}

/** One checked requestless static loader in root-to-leaf execution order. */
export interface MatchedStaticLoadActionV1 {
  /** Identity of the route file that declared this loader. */
  readonly producingRouteId: string;
  /** The checked static loader function captured from that route module. */
  readonly load: Route.StaticLoad;
}

/** The exact static loaders captured for one selected static page. */
export interface MatchedStaticLoadProgramV1 {
  /** Program format version. */
  readonly version: 1;
  /** Checked literal tags from every matched route, including routes without loaders. */
  readonly literalTags: readonly string[];
  /** Static loaders ordered from the root layout through the matched page. */
  readonly actions: readonly MatchedStaticLoadActionV1[];
}

/** One ordinary value returned by a route loader. */
export interface MatchedRouteLoadValueV1 {
  /** Route file that produced the value. */
  readonly producingRouteId: string;
  /** Original value reference returned by the loader. */
  readonly value: unknown;
}

/** The terminal result of running the matched route loaders. */
export type MatchedRouteLoadOutcomeV1 =
  | {
      readonly kind: "values";
      readonly values: readonly MatchedRouteLoadValueV1[];
    }
  | {
      readonly kind: "response";
      /** The original Response returned by the loader. */
      readonly response: Response;
      readonly producingRouteId: string;
      readonly values: readonly MatchedRouteLoadValueV1[];
    }
  | {
      readonly kind: "failure";
      /** The original rejection value from the loader. */
      readonly cause: unknown;
      readonly producingRouteId: string;
      readonly values: readonly MatchedRouteLoadValueV1[];
    }
  | {
      readonly kind: "aborted";
      /** The original execution signal reason. */
      readonly reason: unknown;
      readonly values: readonly MatchedRouteLoadValueV1[];
    };

/** Completed loader contributions, separate from literal tags and producer completion. */
export type MatchedStaticLoadOutcomeV1 =
  | (Extract<MatchedRouteLoadOutcomeV1, { readonly kind: "values" | "response" }> & {
      readonly dynamicTags: readonly string[];
    })
  | Extract<MatchedRouteLoadOutcomeV1, { readonly kind: "failure" | "aborted" }>;

/**
 * Runs callbacks the caller has already established are eligible; the program itself is not eligibility
 * proof. It awaits every started callback. A fulfilled Response wins after abort, leaving body cleanup
 * with the caller until Host transfer; rejections remain failures after abort so the caller can apply
 * cancellation precedence. Each ordinary result passes synchronous transfer validation before the executor
 * retains it or starts the next loader. If validation throws, the executor returns a failure attributed
 * to that loader.
 *
 * @param program Checked loader bindings for the selected root-to-leaf route chain.
 * @param context The exact context object passed to every loader.
 * @param validateResult Validates each ordinary result in the request's response context.
 * @returns Original completed values, a terminal Response, a failure, or an abort.
 */
export async function executeMatchedRouteLoadProgram(
  program: MatchedRouteLoadProgramV1,
  context: Route.LoadContext,
  validateResult: (value: unknown) => void,
): Promise<MatchedRouteLoadOutcomeV1> {
  const signal = context.request.signal;

  return executeMatchedLoadActions(
    program.actions,
    signal,
    (action) => {
      const load = action.load;

      return load(context);
    },
    validateResult,
  );
}

// Identity keeps ordinary page data opaque, including objects with getters named value or tags.
const staticLoadResults = new WeakMap<
  object,
  { readonly owner: object; readonly value: unknown; readonly tags: readonly string[] }
>();

/**
 * Run the already authenticated requestless static loaders in root-to-leaf order.
 * Each original callback is awaited and each ordinary result is validated before the next loader.
 * The signal comes from the actual generation Owner and is not installed on the route context.
 *
 * @param program Checked `StaticLoad` bindings for the selected route chain.
 * @param context Shared route fields used to construct each loader's distinct context.
 * @param signal The actual generation Owner cancellation signal.
 * @param validateResult Validates each ordinary result in this Owner's rendering context.
 * @param assertCurrent Checks the actual generation Owner and its current association.
 * @returns Original outcome and completed dynamic contributions, never finalized producer facts.
 */
export async function executeMatchedStaticLoadProgram(
  program: MatchedStaticLoadProgramV1,
  context: Omit<Route.StaticLoadContext, "tags">,
  signal: AbortSignal,
  validateResult: (value: unknown) => void,
  assertCurrent: () => void,
): Promise<MatchedStaticLoadOutcomeV1> {
  const contributions: (readonly string[])[] = [];
  const outcome = await executeMatchedLoadActions(
    program.actions,
    signal,
    async (action) => {
      const load = action.load;
      const owner = {};
      let phase: "calling" | "pending" | "closed" = "calling";
      let contribution: readonly string[] = Object.freeze([]);

      const active = (operation: "write" | "result"): boolean =>
        phase !== "closed" && (operation === "result" || phase === "calling") && !signal.aborted;

      const assertActive = (operation: "write" | "result"): void => {
        if (!active(operation))
          throw new RenderFault("disposed", "Static loader tags are no longer writable");

        assertCurrent();

        if (!active(operation))
          throw new RenderFault("disposed", "Static loader tags are no longer writable");
      };

      const capture = (values: readonly string[]): readonly string[] => {
        if (!Array.isArray(values)) throw new TypeError("Static tags must be an array");

        const captured: string[] = [];
        const seen = new Set<string>();

        for (const value of values) {
          if (typeof value !== "string" || value.length === 0)
            throw new TypeError("Static tags must be nonempty strings");

          if (!seen.has(value)) {
            seen.add(value);
            captured.push(value);
          }
        }

        return Object.freeze(captured);
      };

      const tags: Route.StaticLoadTags = Object.freeze({
        set(values: readonly string[]): void {
          assertActive("write");
          const next = capture(values);

          assertActive("write");
          contribution = next;
        },
        update(next: (current: readonly string[]) => readonly string[]): void {
          assertActive("write");
          const value = next(contribution);

          assertActive("write");
          const captured = capture(value);

          assertActive("write");
          contribution = captured;
        },
        result<Value>(value: Value, finalTags: readonly string[]): Route.StaticLoadResult<Value> {
          assertActive("result");
          const snapshot = capture(finalTags);

          assertActive("result");
          const result = Object.freeze(Object.create(null)) as Route.StaticLoadResult<Value>;

          staticLoadResults.set(result, { owner, value, tags: snapshot });

          return result;
        },
      });
      const loadContext: Route.StaticLoadContext = Object.freeze({ ...context, tags });

      assertActive("write");

      try {
        let returned: unknown;

        try {
          returned = load(loadContext);
        } finally {
          // Promise adoption can read an authored then getter. It must see the closed handle.
          phase = "pending";
        }

        const value = await returned;
        const result =
          typeof value === "object" && value !== null ? staticLoadResults.get(value) : undefined;

        if (result && result.owner !== owner)
          throw new TypeError("A static loader result belongs to another invocation");

        contributions.push(result ? result.tags : contribution);

        return { value: result ? result.value : value };
      } finally {
        phase = "closed";
      }
    },
    validateResult,
    (boxed) => (boxed as { readonly value: unknown }).value,
  );

  if (outcome.kind === "failure" || outcome.kind === "aborted") return outcome;

  const dynamicTags = Object.freeze([...new Set(contributions.flat())]);

  return Object.freeze({ ...outcome, dynamicTags });
}

async function executeMatchedLoadActions<Action extends { readonly producingRouteId: string }>(
  actions: readonly Action[],
  signal: AbortSignal,
  invoke: (action: Action) => unknown,
  validateResult: (value: unknown) => void,
  unbox?: (result: unknown) => unknown,
): Promise<MatchedRouteLoadOutcomeV1> {
  const values: MatchedRouteLoadValueV1[] = [];

  if (signal.aborted)
    return Object.freeze({ kind: "aborted", reason: signal.reason, values: Object.freeze(values) });

  for (const action of actions) {
    if (signal.aborted)
      return Object.freeze({
        kind: "aborted",
        reason: signal.reason,
        values: Object.freeze(values),
      });

    let result: unknown;

    try {
      result = await invoke(action);
      if (unbox) result = unbox(result);

      if (!(result instanceof Response)) validateResult(result);
    } catch (cause) {
      const outcome: Extract<MatchedRouteLoadOutcomeV1, { readonly kind: "failure" }> = {
        kind: "failure",
        cause,
        producingRouteId: action.producingRouteId,
        values: Object.freeze(values),
      };

      return Object.freeze(outcome);
    }

    if (result instanceof Response)
      return Object.freeze({
        kind: "response",
        response: result,
        producingRouteId: action.producingRouteId,
        values: Object.freeze(values),
      });

    values.push(Object.freeze({ producingRouteId: action.producingRouteId, value: result }));

    if (signal.aborted)
      return Object.freeze({
        kind: "aborted",
        reason: signal.reason,
        values: Object.freeze(values),
      });
  }

  return Object.freeze({ kind: "values", values: Object.freeze(values) });
}
