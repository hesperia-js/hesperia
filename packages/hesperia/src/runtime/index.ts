/** Compiler-generated browser helpers for owner lifetimes and module import provenance. */
export {
  attribute,
  child,
  component,
  componentItem,
  defineComponent,
  dynamic,
  element,
  scalarElement,
  mount,
  region,
  text,
} from "./dom.ts";
export type {
  CallerProps,
  Component,
  ComponentFactory,
  ComponentOptions,
  ComponentProps,
  Dynamic,
  MountedApplication,
  MountOptions,
  Rendered,
  PropSchema,
} from "./dom.ts";
export { nativeItem } from "./structure.ts";
export { forwardComponentProp } from "./components.ts";
export type { ComponentItem, RegionValue, NativeFactory, NativeScope } from "./structure.ts";
export { createClient } from "../client.ts";
export { bindImported, markImportedApi } from "../data/api.ts";
export { registerModuleImport } from "../data/protocol.ts";
export {
  nativeQueryRegistration,
  registerNativeQueryObservation,
  registerNativeQueryProfile,
} from "../data/native-observation.ts";
export type {
  MappedObservation,
  NativeObservationReceiver,
  NativeQueryDefinition,
  NativeQueryObservation,
  NativeQueryProfile,
  NativeQuerySchemas,
} from "../data/native-observation.ts";
export { createNativeOperationPolicy } from "../validation/native-operation.ts";
export type {
  NativeCallSelection,
  NativeOperationCompletion,
  NativeOperationPolicy,
  OperationSchemaSelection,
} from "../validation/native-operation.ts";
export { createRegisteredChannel } from "../data/channel-registry.ts";
export type {
  NativeChannelRecipe,
  NativeGrpcCall,
  NativeGrpcSuccess,
  NativeWriteWork,
} from "../data/channel-registry.ts";
export { bootstrapApplication } from "./application.ts";
export {
  normalizeChannelProjectDefaults,
  registerProjectPolicy,
  snapshotChannelProjectDefaults,
} from "./project-policy.ts";
export type { ChannelProjectDefaults, CompiledProjectPolicy } from "./project-policy.ts";
export { registerDeparture } from "../routing/navigation.ts";
export { Owner, RenderFault } from "./owner.ts";
export type { OwnerState, RuntimeContext } from "./owner.ts";
export type { Binding, WritableBinding } from "./binding.ts";
export type {
  AtPageRoute,
  Page,
  PageProps,
  PagePropsBrand,
  PageQuerySchema,
  PageRouteContext,
  PageRouteData,
  PageRouteParams,
} from "./page.ts";
export { asyncBoundary, awaitComponent, runAsyncBody } from "./async.ts";
export { rawHTML } from "./raw.ts";
export { createInternalStyleRuntime } from "./style.ts";
export type {
  CompiledStylePlan,
  InternalStyleRuntime,
  OwnerStyleBinding,
  PreparedStyleGroupLease,
  PreparedStyleRevision,
  StyleAsset,
  StyleComposition,
  StyleCompositionId,
  StyleEntry,
  StyleEntryId,
  StyleEntryLease,
  StyleId,
  StyleOwnerId,
  TargetEntryPreparation,
} from "./style.ts";

export type { GeneratedAssetRoot, ResolvedGeneratedAssets } from "./generated-assets.ts";
