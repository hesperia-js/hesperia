/** @internal Runtime namespace selected by generated browser startup and compiler output. */
export {
  child,
  component,
  componentItem,
  defineComponent,
  dynamic,
  element,
  keyedChild,
  keyedElement,
  keyedText,
  region,
  scalarElement,
  tableElement,
  templateElement,
  text,
} from "./dom.ts";
export { nativeItem } from "./structure.ts";
export {
  compatibleEffect,
  compatibleHandler,
  compatibleRead,
  captureDevelopmentCallable as __captureDevelopmentCallable,
  recordCompatibleEnvironment,
} from "./components.ts";
export { createClient } from "../client.ts";
export { bindImported, createRecordedAeoliaGraph } from "../data/api.ts";

export { registerModuleImport } from "../data/protocol.ts";
export { bootstrapApplication, bootstrapDevelopmentAuthorityApplication } from "./application.ts";
export type { ResolvedGeneratedAssets } from "./generated-assets.ts";
export type { DevelopmentRootInitialization } from "./update-protocol.ts";
export {
  DEVELOPMENT_CONTROL_ACK_MAX_BYTES,
  DEVELOPMENT_CONTROL_POST_MAX_BYTES,
  decodeDevelopmentControlAck,
  decodeDevelopmentControlAckBytes,
  decodeDevelopmentControlObservation,
  decodeDevelopmentControlObservationBytes,
} from "./update-protocol.ts";
export type {
  DevelopmentControlAckV6,
  DevelopmentControlObservationV6,
} from "./update-protocol.ts";
export { registerProjectPolicy } from "./project-policy.ts";
export { registerDeparture } from "../routing/navigation.ts";

declare const routeConfigurationAdmission: unique symbol;

/**
 * @internal The checker keeps the exact route configuration while verifying each
 * rendered value against its source. The assertion alone cannot admit a loader.
 */
export type RenderedRouteArgument<Configuration> = Configuration & {
  readonly [routeConfigurationAdmission]: Configuration;
};

export { createInternalStyleRuntime } from "./style.ts";
export {
  captureComponent,
  captureDormantMutationTask,
  prepareDormantMutationTask,
  prepareResumeQuery,
  readResumeCapture,
  readResumeCell,
  readPreparedResumeInput,
  recordResumeEffect,
  recordResumeState,
  recordResumeSource,
  readResumeSource,
} from "./host.ts";
export { claimComponentSlot, rejoinCapturedRenderedArray } from "./resume.ts";
export { asyncBoundary, awaitComponent, resumeAsyncBoundary, runAsyncBody } from "./async.ts";
export { rawHTML } from "./raw.ts";

import {
  asyncBoundaryControlFor,
  restoreAsyncBoundaryHost,
  type AsyncBoundaryControl,
} from "./async.ts";
import { claimAsyncBoundary, type AsyncBoundaryClaimV1 } from "./resume.ts";
import { claimedRangeOutput, type Rendered } from "./dom.ts";
import { RenderFault, type Owner } from "./owner.ts";

const applyResumeSourceCall = Reflect.apply;

/** @internal Invoke a captured source callable with its original receiver and expanded arguments. */
export function invokeResumeSource(
  callee: Function,
  receiver: unknown,
  args: readonly unknown[],
): unknown {
  return applyResumeSourceCall(callee, receiver, args);
}

interface PreparedResumeAsyncBoundary {
  readonly restored: AsyncBoundaryClaimV1;
  readonly control: AsyncBoundaryControl;
  resumed: boolean;
}

const preparedResumeAsyncBoundaries = new WeakMap<
  Owner,
  Map<string, PreparedResumeAsyncBoundary>
>();

/** @internal Install one actual claim's control while retaining its unevaluated normal writers. */
export function prepareResumeAsyncBoundary(
  parent: Owner,
  slot: string,
  renderLoading: (owner: Owner) => Rendered | Promise<Rendered>,
  renderContent: (owner: Owner) => Rendered | Promise<Rendered>,
): void {
  parent.assertActive();

  const prior = preparedResumeAsyncBoundaries.get(parent)?.get(slot);

  if (prior) {
    prior.restored.boundaryOwner.assertActive();

    return;
  }

  const restored = claimAsyncBoundary(parent, slot);

  if (!restored || restored.parentOwner !== parent || restored.descriptor.slot !== slot)
    throw new RenderFault(
      "async-boundary",
      "Structural preparation has no exact active boundary claim",
    );

  if (asyncBoundaryControlFor(restored.boundaryOwner))
    throw new RenderFault(
      "async-boundary",
      "The structural boundary already has another actual control",
    );

  const control = restoreAsyncBoundaryHost(restored, {
    loading: renderLoading,
    content: renderContent,
  });
  const record: PreparedResumeAsyncBoundary = { restored, control, resumed: false };
  const bySlot =
    preparedResumeAsyncBoundaries.get(parent) ?? new Map<string, PreparedResumeAsyncBoundary>();

  bySlot.set(slot, record);
  preparedResumeAsyncBoundaries.set(parent, bySlot);
  restored.boundaryOwner.onRelease(() => {
    if (bySlot.get(slot) === record) bySlot.delete(slot);
  });
}

/** @internal Claim the selected continuation only after its native/logical publication. */
export function resumePreparedAsyncBoundary(
  parent: Owner,
  slot: string,
  claimLoading: (owner: Owner) => Rendered,
  claimContent: (owner: Owner) => Rendered,
): DocumentFragment {
  parent.assertActive();

  const prepared = preparedResumeAsyncBoundaries.get(parent)?.get(slot);

  if (
    !prepared ||
    prepared.resumed ||
    prepared.restored.parentOwner !== parent ||
    asyncBoundaryControlFor(prepared.restored.boundaryOwner) !== prepared.control
  )
    throw new RenderFault(
      "async-boundary",
      "The continuation has no exact prepared boundary control",
    );

  prepared.restored.boundaryOwner.assertActive();

  const selected =
    prepared.restored.selected === "loading"
      ? prepared.restored.loadingOwner
      : prepared.restored.contentOwner;
  const continuation = prepared.restored.selected === "loading" ? claimLoading : claimContent;

  selected.assertActive();

  prepared.resumed = true;

  continuation(selected);

  return claimedRangeOutput(prepared.restored.range.start, prepared.restored.range.end);
}
