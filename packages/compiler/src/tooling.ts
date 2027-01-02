/** Compiler services consumed by the Hesperia tooling package. */
export { analyzeBrowserCapabilities } from "./capability-analysis.ts";
export {
  analyzeManagedFinalBytes,
  readCurrentManagedRouteGuardCohorts,
  readCurrentManagedFinalBytesResult,
  readFinalManagedImportExpressionSites,
  readFinalManagedNativeUseFactoryScope,
  readFinalManagedNativeUseReservations,
  readFinalManagedQualifiedNativeUseCalls,
  verifyGeneratedManagedImport,
} from "./capability-analysis.ts";
export type {
  CapabilityDiagnostic,
  FinalManagedImportExpressionSite,
  FinalManagedNativeUseFactoryScope,
  FinalManagedNativeUseReservation,
  FinalManagedQualifiedNativeUseCall,
  FinalManagedQualifiedNativeUseCallInput,
  FinalManagedByteImport,
  FinalManagedByteModule,
  FinalManagedByteRow,
  FinalManagedSourceMapRow,
  FinalManagedBytesResult,
  GeneratedManagedProgramSource,
  ManagedImportSite,
  ManagedImportVerification,
  ManagedRouteGuardCohortInput,
  ManagedRouteGuardOutput,
  ManagedRouteGuardOutputImport,
  PhysicalRuntimeClosureResult,
  PreloadedRuntimeImport,
  RuntimeClosureReference,
  RuntimeEntryClosure,
  RuntimeEntryImport,
  RuntimeEntryModule,
  RuntimeManagedLoaderBoundary,
  RuntimeBootstrapPackageSelection,
  RuntimePackageSelection,
  RuntimeSourceIdentity,
} from "./capability-analysis.ts";
export { analyzeModule, emitAnalysis } from "./compilation.ts";
export type { CompileOptions, CompileResult, ModuleAnalysis } from "./compilation.ts";
/** @internal Read the exact analysis/result/source/map relation from a real emission. */
export { readEmittedAnalysisReferenceSource } from "./compilation.ts";
export type { EmittedAnalysisReferenceSource } from "./compilation.ts";
/** @internal Shared attempt-scoped identity for original UTF-16 native import sites. */
export { managedNativeUseSiteIdForSourceSite } from "./generate.ts";
/** @internal Source-derived facts retained by real compiler and markup-analysis callers. */
export { collectMarkupSvgFacts, type SvgAdvisoryFacts } from "./svg-advisory-facts.ts";
export type { CompilerDiagnostic } from "./ir.ts";
export {
  checkProjectModules,
  createConfiguredCheckingViewPair,
  openCheckingProject,
  readCheckedRouteAnalyses,
  requestCheckingCancellation,
  requestCheckedRouteGuardAnalyses,
  requestPluginEditorChecking,
} from "./checking.ts";
/** @internal Capture actual browser module bindings from one active checking session. */
export { captureBrowserModuleBindings } from "./checking.ts";
export { createManagedRouteTableSource } from "./compatible-plan.ts";
export type {
  BrowserModuleBindingsCapture,
  BrowserModuleBindingsCaptureResult,
  ConfiguredNativePageDispatch,
  ConfiguredNativePageImport,
  CheckingSession,
  ProjectCheckingOptions,
  ProjectCheckingResult,
  VirtualModule,
} from "./checking.ts";
/** @internal Reads actual bindings from two active checker Projects before prepared emission. */
export { readBrowserNativeModuleBindings } from "./checking.ts";
export {
  captureWorkerdBindingScope,
  readWorkerdBindingScope,
  type CheckedWorkerdBindingScope,
} from "./checking.ts";
/** @internal Partial observations; the reader does not issue a positive result. */
export type {
  BindingAnalysisObservation,
  BindingReadIssue,
  BindingReadIssueCode,
  BindingRequestKind,
  BindingRootObservation,
  BindingTarget,
  CapturedResolverObservation,
  LiveTypingCapture,
  ModuleBindingObservation,
  NativeModuleBindingReadInput,
  NativeModuleBindingReadResult,
  TargetBindingCapture,
} from "./checking.ts";
/** @internal Reads native route and static page dimensions from their exact active checking sessions. */
export {
  analyzeCheckedRouteLoad,
  analyzeCheckedRouteEntries,
  analyzeCheckedRouteInputs,
  analyzeCheckedStaticPageDimensions,
  checkedRouteModeResult,
  checkedRouteModeSession,
} from "./checking.ts";
export type {
  CheckedRouteLoadResult,
  CheckedRouteEntriesResult,
  CheckedRouteInputsResult,
  NativeRouteInputsValue,
  NativeRouteInputsDeclaration,
  NativeRouteInputsSchema,
  NativeRouteInputsArtifactBinding,
  NativeRouteInputField,
} from "./route-load-analysis.ts";
export type {
  CheckedStaticPageDimensionsResult,
  CheckedNativeStaticPageDimensions,
} from "./checking.ts";
export type {
  CheckedStaticPagePropsResult,
  NativeStaticPagePropsEvidence,
} from "./route-load-analysis.ts";
export type { RouteCheckingModeV1, RouteCheckingSelectionV1 } from "./checking-view.ts";
export type { StaticRowFieldV1, StaticRowShapeV1 } from "./route-load-analysis.ts";
export { ModuleResolver } from "./module-resolution.ts";
export type {
  BrowserResolutionOverrides,
  ModuleResolutionEdge,
  ProjectResolutionOverrides,
  ResumeCheckingExpectation,
} from "./module-resolution.ts";
export { NativeModuleResolver } from "./native-module-resolution.ts";
export type {
  NativeExternalModule,
  NativeExternalModuleEdge,
  NativeModuleResolution,
  NativeModuleResolutionRecord,
  NativeModuleResolutionSnapshot,
  NativeResolutionPolicy,
} from "./native-module-resolution.ts";
export {
  captureBrowserStyleInput,
  captureBrowserStyleResolverInput,
  readBrowserStyleResolverFacts,
  readEmittedBrowserStyleResolverFacts,
  type BrowserStyleResolverInput,
  compileProjectModules,
  emitCheckingSession,
  readBrowserStyleInputEdges,
  readBrowserStyleInputOwners,
  type BrowserStyleInput,
} from "./project-compilation.ts";
/** @internal Prepare final server Programs without printing them.
 * @param session Active checked session that owns the final source analyses.
 * @param options Final server options with typing evidence capture deferred.
 * @returns A ready handle or structured checking/emission diagnostics.
 * @throws TypeError synchronously if the session is inactive, changed, or invalid.
 */
export {
  openConfiguredNativeCheckingProject,
  prepareNativeEmission,
} from "./project-compilation.ts";
/** @internal Read resolver-owned source data after the exact prepared requests are resolved.
 * The read does not consume the prepared handle.
 * @param session Exact active session used to issue the prepared handle.
 * @param prepared Opaque prepared server emission handle.
 * @returns Immutable resolver conditions, captured sources/manifests, and observed edges.
 * @throws TypeError synchronously if session, handle, resolver, or request custody is invalid.
 */
export { capturePreparedNativeResolution } from "./project-compilation.ts";
/** @internal Read immutable requests without consuming the prepared emission handle.
 * @param session Exact active session used to issue the handle.
 * @param prepared Opaque prepared server emission handle.
 * @returns The immutable requests collected from its generated Programs.
 * @throws TypeError synchronously if the handle is invalid, inactive, changed, or already consumed.
 */
export { preparedNativeImportEdges } from "./project-compilation.ts";
/** @internal Read the isolated resolver fork for the same prepared request-import emission. */
export { preparedNativeRequestImportResolver } from "./project-compilation.ts";
/** @internal Read the exact selected Page-body request imports from prepared Programs. */
export { preparedNativeRequestImportSites } from "./project-compilation.ts";
/** @internal Read direct Page descriptor re-exports from the exact prepared Programs. */
export { preparedNativeRequestImportDescriptorReexports } from "./project-compilation.ts";
/** @internal Read completed output objects for the same one-use prepared request-import emission. */
export { completedNativeRequestImportModules } from "./project-compilation.ts";
/** @internal Consume and emit the exact Programs previously exposed to the resolver gate.
 * The handle stays consumed if printing or lowering throws.
 * @param session Exact active session used to issue the handle.
 * @param prepared Opaque prepared server emission handle.
 * @returns The finalized checking result and emitted modules.
 * @throws TypeError synchronously if the handle is invalid, inactive, changed, or already consumed.
 */
export { emitPreparedNativeEmission } from "./project-compilation.ts";
/** @internal Keep the Workerd resolver and emitted outputs bound to the original pair. */
export {
  forkWorkerdEmissionResolver,
  readLiveWorkerdPreForkCheckpoint,
  readEmittedWorkerdPreForkCheckpoint,
  type WorkerdPreForkCheckpoint,
  readLiveWorkerdResolverInvocation,
  readEmittedWorkerdResolverInvocation,
  type WorkerdEnrolledResolverInvocation,
  emitWorkerdScopedBrowser,
  captureWorkerdEmissionAssociation,
  readWorkerdEmissionAssociation,
  type WorkerdEmissionAssociation,
  type WorkerdEmissionSelection,
} from "./project-compilation.ts";
/** @internal Seal and verify the exact server/resume pair owned by a prepared handle. */
export {
  sealPreparedNativeRenderPair,
  assertPreparedNativeRenderPair,
} from "./project-compilation.ts";
/** @internal Read the captured resolver snapshot from its exact unchanged finalized compilation.
 * This remains readable after the checking session is disposed.
 * @param compilation Exact successful compilation returned by `emitPreparedNativeEmission`.
 * @returns The immutable resolver snapshot captured before finalization.
 * @throws TypeError synchronously if the compilation was not captured or its output changed.
 */
export { capturedNativeEmissionResolution } from "./project-compilation.ts";
/** @internal Retain the actual static callback owner through prepared emission and loaded namespace joining. */
export {
  capturePreparedStaticEntries,
  capturedStaticEntriesEmission,
  assertCapturedStaticEntriesNamespaces,
} from "./project-compilation.ts";
export type {
  PreparedStaticEntriesCapture,
  CapturedStaticEntriesEmissionV1,
} from "./project-compilation.ts";
export type { ProjectCompilation } from "./project-compilation.ts";
/** @internal Opaque handle and immutable edge data for prepared server emission. */
export type {
  PreparedNativeEmission,
  PreparedNativeImportEdge,
  PreparedNativeRequestImportSite,
  PreparedNativeRequestImportDescriptorReexport,
  CompletedNativeRequestImportModuleV1,
  PreparedNativeEmissionResult,
  CapturedNativeEmissionResolution,
} from "./project-compilation.ts";
export type {
  GeneratedRequestImportSite,
  GeneratedRequestImportDescriptorReexport,
  RequestImportRootV1,
  RequestImportDescriptorReexportV1,
} from "./generate.ts";
/** @internal Joins actual server and resume emissions of the same native checking session. */
export { checkedRenderPair } from "./render-emission.ts";
export type {
  CheckedRenderModule,
  CheckedRenderPair,
  CheckedRenderPairModule,
} from "./render-emission.ts";
/** @internal Capture an update candidate from its registered final Tooling compilation. */
export {
  captureCompatibleUpdateSnapshot,
  prepareCompiledUpdateFacts,
  analyzePreparedCompiledUpdatePhysicalRuntime,
  analyzePreparedCompiledUpdateFinalBytes,
  issueCompiledUpdateFacts,
  readIssuedManagedDevelopmentOutputObservation,
  compareManagedDevelopmentOutputs,
  readEmittedManagedFunctionCreationReferences,
} from "./compatible-plan.ts";
/** @internal Private compiler-issued managed-update preparation and issuance contracts. */
export type {
  AnalyzePreparedCompiledUpdateFinalBytesInput,
  AnalyzePreparedCompiledUpdatePhysicalRuntimeInput,
  CompatibleUpdateRouteInput,
  CompatibleUpdateRouteViewStyles,
  CompatibleUpdateStyleInput,
  CompiledUpdateIssueReason,
  PreparedCompiledUpdateFacts,
  PrepareCompiledUpdateFactsInput,
  PrepareCompiledUpdateFactsResult,
  IssueCompiledUpdateFactsInput,
  IssueCompiledUpdateFactsResult,
  ManagedDefinitionsEntryAssociationInput,
  ManagedDevelopmentOutputObservation,
  ManagedFunctionCreationReferenceEvidence,
  ManagedDevelopmentOutputComparisonInput,
  ManagedDevelopmentOutputComparison,
  CompleteDevelopmentCorrespondence,
  ManagedHostingDevelopmentOutputObservation,
  ManagedWorkerDevelopmentResourceInput,
  ManagedWorkerGeneratedReferenceSource,
  ManagedWorkerGeneratedReferenceSite,
  ManagedWorkerProducerKind,
  ManagedWorkerReferenceTargetInput,
  ManagedWorkerResourceReferenceSite,
  ManagedWorkerSourceMapFieldReferenceInput,
  ManagedWorkerSourceMapInput,
} from "./compatible-plan.ts";

/** @internal Read the compiler-issued evidence bound to this exact project compilation. */
export { issuedProjectTypingEvidence } from "./typing-inputs.ts";
/** @internal Read current browser resolver inputs from the exact issued compilation. */
export { readBrowserCompilationResolution } from "./typing-inputs.ts";
/** @internal Retain the browser binding capture against its exact active session. */
export { retainBrowserModuleBindings } from "./typing-inputs.ts";
/** @internal Read-only type for the compiler-issued project typing evidence. */
export type {
  BrowserCompilationResolutionSnapshot,
  DeferredProjectTypingEvidence,
  SealedProjectTypingEvidence,
  StaticProjectPolicyEvidence,
} from "./typing-inputs.ts";
/** @internal Read the opaque finalizer for one exact deferred compilation. */
export {
  deferredProjectTypingEvidence,
  finalizeDeferredProjectTypingEvidence,
} from "./typing-inputs.ts";
/** @internal Marks the actual Tooling checker options object for private typed-fact capture. */
export { requestTypingEvidenceCapture } from "./typing-inputs.ts";
/** @internal Validates Tooling's diagnostics/source-map projection before carrying a private typing cohort. */
export { registerMappedProjectCompilation } from "./typing-inputs.ts";
export { runtimeKeyRegistry } from "./runtime-keys.ts";
export { scanRouteFiles } from "./scanner.ts";
export { generatePageDeclarations, PAGE_DECLARATION_MARKER } from "./page-types.ts";
export {
  analyzeRouteModule,
  planRouteModule,
  readIssuedRouteGuardAnalyses,
  extractBindingClosure,
  type RouteAnalysisResult,
  type RouteGuardArtifact,
  type RouteDiagnostic,
  type RouteSourceModule,
  type RouteEntriesDeclarationV1,
  type RouteEntriesProjectionV1,
  type RouteInputsDeclarationV1,
  type RouteInputsProjectionV1,
} from "./route-analysis.ts";
export { emitRouteGuardArtifact } from "./route-emission.ts";
export type { RouteEmissionResult } from "./route-emission.ts";
