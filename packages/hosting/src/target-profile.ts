import type { RoutePlanCapabilitiesV1 } from "./route-capabilities.ts";
import {
  snapshotCapturedProductionTarget,
  snapshotOwnedProductionTarget,
  type CapturedProductionTargetV1,
  type OwnedProductionTargetV1,
} from "./target.ts";

/** A recognized target whose owned implementation is not yet available. */
export interface UnavailableProductionTarget {
  /** Admission must fail rather than select another target. */
  readonly kind: "unavailable";
  /** The validated declaration and descriptor identity. */
  readonly binding: CapturedProductionTargetV1;
  /** The missing owned composition, without invented capability tuples. */
  readonly missingImplementation: string;
}

/** An available composition must preserve the descriptor's correlated module ABI. */
type AvailableProductionTarget<Target extends OwnedProductionTargetV1 = OwnedProductionTargetV1> =
  Target extends OwnedProductionTargetV1
    ? {
        /** Admission may continue through the implemented owned composition. */
        readonly kind: "available";
        /** The validated declaration and descriptor identity. */
        readonly binding: Target["binding"];
        /** Actual renderer/host/loader facts supplied by their implementation owners. */
        readonly capabilities: RoutePlanCapabilitiesV1;
        /** The module contract fixed by this exact descriptor. */
        readonly moduleABI: Target["moduleABI"];
      }
    : never;

/** Internal target admission result; recognition alone supplies no executable capability. */
export type ResolvedProductionTarget = UnavailableProductionTarget | AvailableProductionTarget;

const browserStaticCapabilities: RoutePlanCapabilitiesV1 = Object.freeze({
  version: 1,
  identity: "hesperia.target/browser-static/1",
  provenance: [
    "packages/compiler/src/browser-emission.ts checkedBrowserModule",
    "packages/tooling/src/project.ts prepareBuildLocal",
    "packages/tooling/src/startup.ts browserStartupSource",
    "packages/hesperia/src/runtime/application.ts bootstrapApplication",
    "packages/hesperia/src/runtime/dom.ts prepareTree",
    "packages/tooling/src/targeted-publication.ts publishTargetedBuild",
    "packages/hosting/src/targeted-host.ts createTargetedHost",
  ].join("; "),
  clientRender: true,
  supportedPlans: Object.freeze([
    Object.freeze({
      producer: "csr" as const,
      activation: "mount" as const,
      delivery: "complete" as const,
      hydrationMismatch: "client-remount" as const,
    }),
  ]),
});

const nativeServerPlans: RoutePlanCapabilitiesV1["supportedPlans"] = Object.freeze([
  Object.freeze({
    producer: "ssr" as const,
    activation: "hydrate" as const,
    delivery: "complete" as const,
    hydrationMismatch: "client-remount" as const,
  }),
  Object.freeze({
    producer: "ssr" as const,
    activation: "hydrate" as const,
    delivery: "progressive" as const,
    hydrationMismatch: "client-remount" as const,
  }),
]);

const nativeServerRendererProvenance = Object.freeze([
  "packages/tooling/src/project.ts prepareServerBuildLocal/resolveFilesystemServerPlans",
  "packages/hosting/src/server-request.ts createFilesystemServerEntry/runRequestSessionLifetime",
  "packages/hosting/src/server-render.ts startProgressiveRequestDocument/encodeProgressiveEvent",
  "packages/hesperia/src/runtime/progressive-source.ts issueProgressiveSource/claimProgressiveSource",
  "packages/hesperia/src/runtime/filesystem-application.ts bootstrapProgressiveFilesystemResume/client-remount",
]);

const nodeFetchCapabilities: RoutePlanCapabilitiesV1 = Object.freeze({
  version: 1,
  identity: "hesperia.target/node-fetch/1",
  provenance: [
    ...nativeServerRendererProvenance,
    "packages/hosting/src/native-target-policy.ts resolveNativeTargetPolicy Node 22.23.2",
    "packages/hosting/src/native-target-host.ts createNativeTargetedHost Node version and closed-module checks",
    "packages/hosting/src/adapters/node.ts createNodeHostServer",
  ].join("; "),
  clientRender: true,
  supportedPlans: nativeServerPlans,
});

const workerdCapabilities: RoutePlanCapabilitiesV1 = Object.freeze({
  version: 1,
  identity: "hesperia.target/workerd-module-worker/1",
  provenance: [
    ...nativeServerRendererProvenance,
    "packages/hosting/src/native-target-policy.ts resolveNativeTargetPolicy Workerd 1.20261024.1",
    "packages/tooling/src/project.ts bundleNativeServerEntry Workerd module-worker output",
    "packages/hosting/src/worker-runtime.ts createWorkerServerHost",
    "packages/hosting/src/fetch-host.ts createServerFetchHost",
    "packages/hesperia/src/runtime/native-owner.ts acquireHttpRequestUse/claimHttpRequestUse",
    "packages/hesperia/src/runtime/native-http-work.ts platform-handoff request use and recordPlatformResponseHandoff",
    "packages/tooling/src/workerd-package.ts prepareWorkerdPackage/createMainModuleSource",
    "packages/tooling/src/workerd-preview.ts startWorkerdPreview",
  ].join("; "),
  clientRender: true,
  supportedPlans: nativeServerPlans,
});

const bunHonoCapabilities: RoutePlanCapabilitiesV1 = Object.freeze({
  version: 1,
  identity: "hesperia.target/bun-hono/1",
  provenance: [
    ...nativeServerRendererProvenance,
    "packages/hosting/src/server-request.ts createFilesystemStaticServerEntry",
    "packages/hosting/src/server-request.ts startFilesystemStaticBuildDocument",
    "packages/hosting/src/server-request.ts selectFilesystemStaticBuildRequest",
    "packages/hosting/src/targeted-host.ts standaloneStaticResource",
    "packages/hesperia/src/runtime/filesystem-application.ts bootstrapFilesystemResume",
    "packages/hosting/src/native-target-policy.ts resolveNativeTargetPolicy Bun 1.4.4",
    "packages/hosting/src/native-target-host.ts createNativeTargetedHost Bun version and closed-module checks",
    "packages/hosting/src/adapters/bun.ts createBunHostServer",
    "packages/hosting/src/adapters/hono-bun.ts createHonoBunNativeMiddleware",
  ].join("; "),
  clientRender: true,
  supportedPlans: Object.freeze([
    ...nativeServerPlans,
    Object.freeze({
      producer: "ssg" as const,
      activation: "none" as const,
      delivery: "complete" as const,
      hydrationMismatch: "client-remount" as const,
    }),
    Object.freeze({
      producer: "ssg" as const,
      activation: "hydrate" as const,
      delivery: "complete" as const,
      hydrationMismatch: "fatal" as const,
    }),
  ]),
});

const bunH3Capabilities: RoutePlanCapabilitiesV1 = Object.freeze({
  version: 1,
  identity: "hesperia.target/bun-h3/1",
  provenance: [
    ...nativeServerRendererProvenance,
    "packages/hosting/src/native-target-policy.ts resolveNativeTargetPolicy Bun 1.4.4",
    "packages/hosting/src/native-target-host.ts createNativeTargetedHost Bun version and closed-module checks",
    "packages/hosting/src/adapters/bun.ts createBunHostServer",
    "packages/hosting/src/adapters/h3-bun.ts createH3BunNativeMiddleware",
  ].join("; "),
  clientRender: true,
  supportedPlans: nativeServerPlans,
});

const bunElysiaCapabilities: RoutePlanCapabilitiesV1 = Object.freeze({
  version: 1,
  identity: "hesperia.target/bun-elysia/1",
  provenance: [
    ...nativeServerRendererProvenance,
    "packages/hosting/src/native-target-policy.ts resolveNativeTargetPolicy Bun 1.4.4",
    "packages/hosting/src/native-target-host.ts createNativeTargetedHost Bun version and closed-module checks",
    "packages/hosting/src/adapters/elysia-bun.ts createElysiaBunHost Elysia 2.0.0-rc.1",
  ].join("; "),
  clientRender: true,
  supportedPlans: nativeServerPlans,
});

/**
 * Resolve a declaration against the closed owned profile facts.
 *
 * Browser/static, Node/fetch, Bun/Hono, Bun/H3, Bun/Elysia and Workerd
 * module-worker have descriptor-specific source compositions. Bun/H3 and
 * Bun/Elysia support request-time SSR plans only. No author capability object,
 * runtime inference or loader fallback participates in this lookup. Native
 * loaders and the Workerd package validate their selected runtime and module
 * graph.
 *
 * @param declaration - Explicit target to normalize before admission.
 * @returns The immutable admission result for that exact descriptor.
 * @throws TypeError for a malformed or unsupported declaration.
 */
export function resolveProductionTarget(declaration: unknown): ResolvedProductionTarget {
  return resolveOwnedTarget(snapshotOwnedProductionTarget(declaration));
}

/**
 * Validate a captured binding before resolving its owned profile facts.
 * @param binding - Captured target whose identity/revision must match its declaration.
 * @returns The immutable admission result without changing the captured target.
 * @throws TypeError for malformed, unsupported or crossed captured fields.
 */
export function resolveCapturedProductionTarget(binding: unknown): ResolvedProductionTarget {
  const captured = snapshotCapturedProductionTarget(binding);

  return resolveOwnedTarget(snapshotOwnedProductionTarget(captured.declaration));
}

function resolveOwnedTarget(target: OwnedProductionTargetV1): ResolvedProductionTarget {
  switch (target.binding.descriptorIdentity) {
    case "hesperia.target/browser-static/1":
      if (target.moduleABI !== "browser-static-directory-v1")
        throw new TypeError("The browser/static descriptor has an unexpected module ABI");

      return Object.freeze({
        kind: "available" as const,
        binding: target.binding,
        capabilities: browserStaticCapabilities,
        moduleABI: target.moduleABI,
      });
    case "hesperia.target/node-fetch/1":
      if (target.moduleABI !== "node-captured-esm-v1")
        throw new TypeError("The Node/fetch descriptor has an unexpected module ABI");

      return Object.freeze({
        kind: "available" as const,
        binding: target.binding,
        capabilities: nodeFetchCapabilities,
        moduleABI: target.moduleABI,
      });
    case "hesperia.target/bun-hono/1":
      if (target.moduleABI !== "bun-captured-esm-v1")
        throw new TypeError("The Bun/Hono descriptor has an unexpected module ABI");

      return Object.freeze({
        kind: "available" as const,
        binding: target.binding,
        capabilities: bunHonoCapabilities,
        moduleABI: target.moduleABI,
      });
    case "hesperia.target/bun-h3/1":
      if (target.moduleABI !== "bun-captured-esm-v1")
        throw new TypeError("The Bun/H3 descriptor has an unexpected module ABI");

      return Object.freeze({
        kind: "available" as const,
        binding: target.binding,
        capabilities: bunH3Capabilities,
        moduleABI: target.moduleABI,
      });
    case "hesperia.target/bun-elysia/1":
      if (target.moduleABI !== "bun-captured-esm-v1")
        throw new TypeError("The Bun/Elysia descriptor has an unexpected module ABI");

      return Object.freeze({
        kind: "available" as const,
        binding: target.binding,
        capabilities: bunElysiaCapabilities,
        moduleABI: target.moduleABI,
      });
    case "hesperia.target/workerd-module-worker/1":
      if (target.moduleABI !== "workerd-module-worker-v1")
        throw new TypeError("The Workerd module-worker descriptor has an unexpected module ABI");

      return Object.freeze({
        kind: "available" as const,
        binding: target.binding,
        capabilities: workerdCapabilities,
        moduleABI: target.moduleABI,
      });
  }

  throw new TypeError("Unsupported owned production target descriptor");
}
