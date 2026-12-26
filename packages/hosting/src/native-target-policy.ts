import { snapshotOwnedProductionTarget, type OwnedProductionTargetV1 } from "./target.ts";
import {
  nativeProgressivePolicyV1,
  type ResolvedProgressivePolicyV1,
} from "./progressive-policy.ts";
import { CLOUDFLARE_WORKERD_OUTPUT_COHORT, WORKERD_OUTPUT_COHORT } from "./workerd-output.ts";

type NativeTarget = Extract<
  OwnedProductionTargetV1,
  {
    readonly moduleABI: "node-captured-esm-v1" | "bun-captured-esm-v1" | "workerd-module-worker-v1";
  }
>;

/** Closed native resolver facts; these do not establish renderer or profile availability. */
export type NativeTargetPolicyV1<Target extends NativeTarget = NativeTarget> =
  Target extends NativeTarget
    ? Target & {
        /** Policy format version. */
        readonly version: 1;
        /** Native cohort whose ordinary ESM conditions this policy selects. */
        readonly runtimeVersion: string;
        /** Active native ESM keys plus the unconditional `default` fallback key. */
        readonly conditions: readonly string[];
        /** Exact external spellings admitted outside the captured relative-module closure. */
        readonly externalModules: readonly string[];
        /** Primary tagged runtime sources and the owned subset supporting these facts. */
        readonly provenance: string;
        /** Required finite resource inputs for a separately implemented progressive composition. */
        readonly progressivePolicy: ResolvedProgressivePolicyV1;
      }
    : never;

/** Explicit Node/Bun policy selecting the framework's development package profile. @internal */
export type DevelopmentNativeTargetPolicyV1 = NativeTargetPolicyV1<
  Extract<NativeTarget, { readonly moduleABI: "node-captured-esm-v1" | "bun-captured-esm-v1" }>
>;

const commonExternals = Object.freeze([
  "node:async_hooks",
  "node:buffer",
  "node:crypto",
  "node:events",
  "node:fs",
  "node:fs/promises",
  "node:os",
  "node:path",
  "node:process",
  "node:stream",
  "node:stream/promises",
  "node:string_decoder",
  "node:timers",
  "node:timers/promises",
  "node:url",
  "node:util",
  "node:util/types",
  "node:zlib",
]);
const nodeConditions = Object.freeze(["node", "import", "module-sync", "node-addons", "default"]);
const bunConditions = Object.freeze(["bun", "node", "import", "node-addons", "default"]);
const bunExternals = Object.freeze([...commonExternals, "bun"]);

/**
 * Resolve native package conditions and external spellings from the declared owned target.
 * Neither the build process's runtime nor its custom condition flags select these facts.
 * All other dependencies must be captured as relative modules. Bare aliases and `bun:*`
 * are outside this initial narrow policy. `default` is an exports fallback, not a Node flag.
 * @param declaration - Explicit Node/fetch, Bun/Elysia/Hono, or Workerd/module-worker declaration.
 * @returns Frozen descriptor/ABI-correlated data for the compiler's native resolver.
 * @throws TypeError for malformed declarations or non-native targets.
 * @internal
 */
export function resolveNativeTargetPolicy(declaration: unknown): NativeTargetPolicyV1 {
  const target = snapshotOwnedProductionTarget(declaration);

  if (target.moduleABI === "node-captured-esm-v1")
    return Object.freeze({
      ...target,
      version: 1 as const,
      runtimeVersion: "22.23.2",
      progressivePolicy: nativeProgressivePolicyV1,
      conditions: nodeConditions,
      externalModules: commonExternals,
      provenance:
        "Node v22.23.2 lib/internal/modules/esm/utils.js initializeDefaultConditions; src/node_options.cc experimental-require-module default; hosting native-target-policy.ts explicit external subset",
    });

  if (target.moduleABI === "bun-captured-esm-v1")
    return Object.freeze({
      ...target,
      version: 1 as const,
      runtimeVersion: "1.4.4",
      progressivePolicy: nativeProgressivePolicyV1,
      conditions: bunConditions,
      externalModules: bunExternals,
      provenance:
        "Bun bun-v1.4.4 (oven-sh/bun@38afee6c84fcf48c0edb2466aa4b27d287a59c30; src/bundler/options.rs Target::default_conditions_map/ESMConditions::init; src/resolve_builtins/HardcodedModule.rs COMMON_ALIAS_KVS/BUN_EXTRA_ALIAS_KVS; src/resolver/resolver.rs mark_builtins_as_external; Hesperia explicit bunExternals subset)",
    });

  if (target.moduleABI === "workerd-module-worker-v1")
    return Object.freeze({
      ...target,
      version: 1 as const,
      runtimeVersion: WORKERD_OUTPUT_COHORT.platformVersion,
      progressivePolicy: nativeProgressivePolicyV1,
      conditions: WORKERD_OUTPUT_COHORT.conditions,
      externalModules: WORKERD_OUTPUT_COHORT.nativeExternals,
      provenance:
        "Workerd 1.20261024.1 module-worker profile; exact compatibility date, flags, conditions and native externals are shared with the private Workerd output record",
    });

  throw new TypeError("Native module policy requires a recognized Node, Bun or Workerd target");
}

/** Select the fixed Cloudflare candidate policy; closure verification must bind its adapter and provider graph. @internal */
export function resolveCloudflareNativeTargetPolicy(
  declaration: unknown,
): NativeTargetPolicyV1<Extract<NativeTarget, { readonly moduleABI: "workerd-module-worker-v1" }>> {
  const policy = resolveNativeTargetPolicy(declaration);

  if (policy.moduleABI !== "workerd-module-worker-v1")
    throw new TypeError("Cloudflare native policy requires the Workerd module-worker target");

  return Object.freeze({
    ...policy,
    externalModules: CLOUDFLARE_WORKERD_OUTPUT_COHORT.nativeExternals,
    provenance:
      "Workerd 1.20261024.1 Cloudflare module-worker candidate; the adapter binding and actual provider graph require verification",
  });
}

/**
 * Select the framework development profile for an explicitly declared Node/Bun server target.
 * The runtime cohort, descriptor, ABI and external set come from the owned target policy.
 * Adding an active condition leaves authored manifest branch order intact. Callers must still
 * verify the actual process profile, framework instances and emitted development graph.
 *
 * @param declaration - Authored Node/fetch or Bun/Elysia/Hono target declaration.
 * @returns A frozen native policy with the explicit Hesperia development condition.
 * @throws TypeError for a malformed, browser or Workerd target; no runtime default is inferred.
 * @internal
 */
export function resolveDevelopmentNativeTargetPolicy(
  declaration: unknown,
): DevelopmentNativeTargetPolicyV1 {
  const policy = resolveNativeTargetPolicy(declaration);

  if (policy.moduleABI === "workerd-module-worker-v1")
    throw new TypeError(
      "Development native hosting requires an explicit Node or Bun server target",
    );

  return Object.freeze({
    ...policy,
    conditions: Object.freeze([...policy.conditions, "development"]),
    provenance: `${policy.provenance}; Hesperia explicit development server profile adds the development condition; actual process and framework selection require separate verification`,
  });
}
