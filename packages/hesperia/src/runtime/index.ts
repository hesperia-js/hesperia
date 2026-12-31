/** @internal Compiler and host operations used by generated application modules. */
export {
  attribute,
  child,
  component,
  componentItem,
  defineComponent,
  dynamic,
  element,
  keyedChild,
  keyedElement,
  keyedText,
  keyedTitle,
  mount,
  region,
  restoreMetadataHead,
  scalarElement,
  tableElement,
  templateElement,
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
export { nativeItem, nativeStructuralItem, runtimeNativeItem } from "./structure.ts";
export { createRenderHostRoot, renderHostFor } from "./render-host.ts";
export type { RenderHost, RenderHostRoot } from "./render-host.ts";
export {
  compatibleEffect,
  compatibleHandler,
  compatibleRead,
  captureDevelopmentCallable as __captureDevelopmentCallable,
  componentResumeDescriptor,
  bindStructuralSiteFrame,
  bindResumeStructuralSiteFrame,
  bindStructuralSite,
  defineRuntimeComponent,
  forwardComponentProp,
  recordCompatibleEnvironment,
} from "./components.ts";
export type {
  CompatibleBindings,
  CompatibleCapabilities,
  CompatibleCapture,
  CompatibleComponentDefinition,
  CompatibleDefinitions,
  CompatibleEnvironment,
  RuntimeComponent,
} from "./components.ts";
export type { ComponentItem, RegionValue, NativeFactory, NativeScope } from "./structure.ts";
export {
  createClient,
  createMetadataSource,
  createRuntimeClient,
  readActualReactiveConstructionLedger,
} from "../client.ts";
export type { ActualReactiveConstruction } from "../client.ts";
export {
  bindMetadataProjection,
  prepareMetadataSource,
  publishMetadataSource,
  readMetadataSource,
  readMetadataRegistrationOrder,
  readMetadataSourceCall,
  refreshMetadataProjection,
  registerMetadataSource,
  resolveMetadataForOwners,
} from "./metadata.ts";
export type {
  MetadataField,
  MetadataProjectionMode,
  MetadataRegistration,
  MetadataSourceCall,
  MetadataSourceCallInput,
  PreparedMetadataSource,
  ResolvedMetadata,
  ResolvedMetadataElement,
  MetadataAttributePair,
} from "./metadata.ts";
export {
  bindImported,
  createRecordedAeoliaGraph,
  createRequestApiScope,
  markImportedApi,
  markProjectedPolicyApi,
} from "../data/api.ts";
export type { RequestApiPair, RequestApiScope } from "../data/api.ts";
export type { ValidationQueryView } from "../data/types.ts";
export type { GeneratedAssetRoot, ResolvedGeneratedAssets } from "./generated-assets.ts";
export type { ResolvedProgressivePolicyV1 } from "./progressive-policy.ts";
export { readResolvedGeneratedAssets } from "./generated-assets.ts";
export { registerModuleImport } from "../data/protocol.ts";
export { createRegisteredChannel } from "../data/channel-registry.ts";
export type {
  NativeChannelRecipe,
  NativeGrpcCall,
  NativeGrpcSuccess,
  NativeWriteWork,
} from "../data/channel-registry.ts";
export { bootstrapApplication, bootstrapDevelopmentApplication } from "./application.ts";
export type {
  BootstrapApplicationOptions,
  BootstrapDevelopmentApplicationOptions,
  DevelopmentApplication,
  DevelopmentBootstrapCapabilities,
} from "./application.ts";
export {
  MAX_COMPILED_NATIVE_MARKUP_OPERATION_LENGTH,
  MAX_COMPILED_NATIVE_MARKUP_SITES,
  compareNativeMarkupEvidence,
  compareCompatibleFacts,
  comparePropsEvidence,
  compareTypeEvidence,
  compareUpdateFacts,
  readCompiledUpdateSemanticAbi,
} from "./compatible-facts.ts";
export type {
  CompiledCompatibleFacts,
  CompiledNativeMarkupEvidence,
  CompiledNativeMarkupSiteEvidence,
  CompiledPropsEvidence,
  CompiledRootPolicyEvidence,
  CompiledTypeEvidence,
  CompiledUpdateComparison,
  CompiledRouteRemountProof,
  CompiledUpdateFacts,
  CompiledUpdateSemanticAbi,
  RetainedRuntimeEntry,
  TypeComparison,
} from "./compatible-facts.ts";
export {
  DEVELOPMENT_UPDATE_PROTOCOL_VERSION,
  decodeDevelopmentFacts,
  decodeDevelopmentUpdate,
  decodeDevelopmentEvent,
} from "./update-protocol.ts";
export type {
  DevPublicationId,
  DevelopmentOfferV5,
  DevelopmentUpdateEvent,
  DevelopmentStyleRevisionEvent,
  DevelopmentStyleRevisionPlan,
  DevelopmentRootInitialization,
  DevelopmentUpdateHandle,
  DevelopmentPublicationTransition,
} from "./update-protocol.ts";
export {
  bootstrapFilesystemResume,
  bootstrapFilesystemResumeEntry,
} from "./filesystem-application.ts";
export { renderFilesystemComposition } from "./filesystem-composition.ts";
export { projectServerError } from "./server-error.ts";
export type { ServerErrorProjection, ServerErrorProjector } from "./server-error-contract.ts";
export {
  normalizeChannelProjectDefaults,
  snapshotChannelProjectDefaults,
  projectPolicyFor,
  registerProjectPolicy,
} from "./project-policy.ts";
export type { ChannelProjectDefaults, CompiledProjectPolicy } from "./project-policy.ts";
export {
  matchesClosedClosureReference,
  readClosedClosureBindingV2,
  readClosedClosureBindingsV1,
  readClosedClosureReferenceV2,
  sameClosedClosureBindings,
} from "./closure-evidence.ts";
export type {
  ClosedClosureBindingV2,
  ClosedClosureBindingsV1,
  ClosedClosureReferenceV2,
} from "./closure-evidence.ts";
export { registerDeparture } from "../routing/navigation.ts";
export { Owner, RenderFault } from "./owner.ts";
export type { OwnerState, RuntimeContext, RuntimeServices } from "./owner.ts";
export {
  beginNativeApplicationImport,
  captureUnkeyedStaticSubmissionIdentity,
  configuredStaticScopeFor,
  createNativeModuleRuntime,
  drainNativeApplication,
} from "./native-owner.ts";
export type {
  NativeApplicationImportUseV1,
  SelectedArrivalWitness,
  ActualExecutionContext,
  ActualConfiguredStaticScope,
  ActualStaticSelectionScopeV1,
  NativeEntryConstruction,
  NativeEntryImportUseV1,
  NativeEntryOwnerV1,
  NativeModuleRuntimeV1,
  StaticGenerationAdmissionOperationV1,
  StaticServingOperationV1,
  StaticServingResultV1,
  StaticCacheAssociation,
  StaticCacheScope,
} from "./native-owner.ts";
export type { NativeHttpRequestUseV1, ProgressiveResponseOptionsV1 } from "./native-http-work.ts";
export type {
  ProgressiveByteLimitsV1,
  ProgressiveCaptureTransactionV1,
  ProgressiveEncodingResultV1,
  ProgressiveInitialFrameV1,
  ProgressiveSourceV1,
} from "./progressive-source.ts";
export type { Binding, WritableBinding } from "./binding.ts";
export {
  acquireServerRenderSessionLifetime,
  captureComponent,
  captureFilesystemResume,
  createFilesystemProgressiveCapture,
  createServerRenderSession,
  readResumeCapture,
  readResumeCell,
  recordResumeEffect,
  recordResumeState,
  renderServerComponent,
  prepareServerStructuralOutput,
  completeServerStructuralOutput,
  resumeNodeKey,
  projectServerMetadataHead,
  prepareOrdinaryResumeSources,
  prepareOrdinaryResumeCapture,
} from "./host.ts";
export type {
  ComponentResumeDescriptor,
  ComponentResumeRecord,
  FilesystemProgressiveCapture,
  FilesystemProgressiveCaptureFrame,
  ResumeCapture,
  ResumeCell,
  ResumeEffectRecord,
  ServerNode,
  ServerProgressiveSession,
  ServerRenderSession,
  ServerRenderSessionLifetime,
  ServerResumeRecord,
  ServerStructuralOutputProjection,
  NativeRangeSegmentReference,
  PreparedOrdinaryResumeSources,
  PreparedOrdinaryResumeCapture,
} from "./host.ts";
export type {
  ServerProgressiveBoundaryDescriptor,
  ServerProgressiveBoundaryHost,
  ServerProgressiveBoundaryEvent,
  ServerProgressiveCompleteEvent,
  ServerProgressiveErrorBoundaryState,
  ServerProgressiveEvent,
  ServerProgressiveShell,
} from "./progressive-server.ts";
export {
  canonicalProgressiveFrameText,
  progressiveFrameDigest,
  progressiveFrameDigestInput,
  progressiveNativeOutputDigest,
  PROGRESSIVE_DIGEST_ALGORITHM,
} from "./progressive-protocol.ts";
export type {
  ProgressiveBoundaryHostV1,
  ProgressiveBoundaryIdentityV1,
  ProgressiveBoundaryTerminalFrameV1,
  ProgressiveCompleteFrameV1,
  ProgressiveErrorBoundarySelectionV1,
  ProgressiveErrorViewV1,
  ProgressiveFrame,
  ProgressiveFrameV1,
  ProgressiveProtocolLimits,
  ProgressiveRouteMappedInputsAllocationV1,
  ProgressiveShellFrameV1,
  ProgressiveShellFrameV2,
  ProgressiveShellFrame,
} from "./progressive-protocol.ts";
export { validateServerRouteLoadValue } from "./route-data.ts";
export type { MatchedRouteLoadValueV1 } from "./route-data.ts";
export {
  preflightRouteResumeCarrier,
  preflightStaticRouteResumeCapture,
  preflightStaticRouteResumeCarrier,
} from "./route-resume.ts";
export type {
  RouteResumeCarrier,
  RouteResumeCarrierV1,
  RouteResumeCarrierV2,
  RouteResumeCarrierV3,
  RouteResumeGraphV1,
  StaticRouteResumeBindingV1,
} from "./route-resume.ts";
export {
  claimComponentSlot,
  decodeResumeGraph,
  encodeResumeGraph,
  preflightOrdinaryServerResumeGraph,
  rejoinCapturedRenderedArray,
  resumeServerTree,
  resumeServerTreeSync,
} from "./resume.ts";
export type {
  AsyncBoundaryHostRecordV1,
  ErrorBoundaryHostRecordV1,
  ResumeGraph,
  ResumeObject,
  ResumeProperty,
  ResumeValue,
} from "./resume.ts";
export type {
  AtPageRoute,
  AtStaticPageRoute,
  Page,
  PageProps,
  PagePropsBrand,
  PageQuerySchema,
  PageRouteContext,
  PageRouteData,
  PageRouteParams,
  StaticPage,
  StaticPageProps,
  StaticPagePropsBrand,
  StaticPageRouteContext,
} from "./page.ts";
export { asyncBoundary, resumeAsyncBoundary, awaitComponent, runAsyncBody } from "./async.ts";
export { rawHTML } from "./raw.ts";
export { createInternalStyleRuntime } from "./style.ts";
export {
  registerNativeQueryObservation,
  registerNativeQueryProfile,
  nativeQueryRegistration,
  nativeRawQueryRegistration,
} from "../data/native-observation.ts";
export { enrollNativeOptimisticQueryScope } from "../data/query-binding.ts";
export type { NativeOptimisticQueryEnrollment } from "../data/query-binding.ts";
export { registerNativeOptimism } from "../data/native-optimism.ts";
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
export { staticAuthorityPolicy } from "./static-authority.ts";
export { staticAuthorityPayloadCodec } from "./static-authority-codec.ts";
export type {
  AdmissionCandidateEnvelope,
  AdmitOperationInput,
  AppliedSelectorRangeAssociationRow,
  ArtifactSetSealInspection,
  ArtifactSetSealPlan,
  ArtifactUploadInput,
  AttemptId,
  AttemptRow,
  AuthenticatedPublicationRevision,
  AuthorityCommitCapabilities,
  AuthorityCommitPlan,
  AuthorityDispatchGateResult,
  AuthorityQuery,
  AuthorityRow,
  AuthorityTransitionInput,
  CandidateEnvelopeRef,
  CandidateHistoryLink,
  CandidateId,
  CandidateInitializationClosureRow,
  CandidateMutationReceipt,
  CandidateResolutionPayloadPlan,
  CandidateTerminalReceipt,
  ClockObservation,
  CommitAttemptId,
  CommitAttemptRow,
  CommitExclusionReceipt,
  CommittedAlarmWake,
  CommittedAlarmWakeResult,
  CompleteArtifactSet,
  CompleteAuthorityReadToken,
  CompleteAuthorityView,
  DeliveryFinishInput,
  DeliveryId,
  DoAlarmTransactionInput,
  DocumentBodyRef,
  EffectiveIntentRow,
  EnvelopeId,
  ExpiredCandidateInitializationClosureReceipt,
  ExternalStepId,
  FenceVersion,
  FinalizedTagFacts,
  FreshnessChoice,
  FrozenOutcomeSetRef,
  FullExpiryProof,
  GenerationStart,
  GenerationStartRef,
  StaticGenerationAdmissionRequestV1,
  StaticGenerationAdmissionResultV1,
  StaticSelectedRowGraphObjectV1,
  StaticSelectedRowGraphPropertyV1,
  StaticSelectedRowGraphValueV1,
  StaticSelectedRowGraphV1,
  StaticSelectedRowPayloadV1,
  StaticSelectedRowRef,
  HandoffGateResult,
  KeyAddress,
  KeyAssociationRow,
  LatestOutcomeRow,
  NavigationBodyRef,
  OperationId,
  OperationRow,
  PageAgePolicyInputs,
  PayloadContentMap,
  PayloadContentReadResult,
  PayloadKind,
  PayloadReadPlan,
  PayloadReadResult,
  PayloadWriteGateResult,
  PayloadWritePlan,
  PendingPayloadInspectionPlan,
  PolicyInstant,
  PreparedAuthorityDispatchFacts,
  ProducerAssociation,
  ProducerMetadataRef,
  ProviderHandoffEvidence,
  ProviderHandoffProof,
  ProviderHandoffProofRecord,
  ProviderPurgeInput,
  PublicationActivationCheck,
  PublicationActivationId,
  PublicationReadRequest,
  PublicationRevisionRow,
  QueueDeliveryEnvelope,
  QueueDeliveryEnvelopeRef,
  QueueDurabilityObservation,
  QueueDurabilityProfile,
  QueueSendInput,
  QueueSendResult,
  RawTagFactsRef,
  ReadCursor,
  ReadDigest,
  ReceivedDelivery,
  RegenerationRequestAnchorRef,
  ResolvedAgeStalePolicy,
  ResolvedInvalidationBudgets,
  StaticProviderCommandMap,
  RowVersion,
  ScopeFenceRow,
  ScopeKey,
  SealedPayloadRef,
  SealedProducerOutputs,
  SelectorEntryRef,
  SelectorIndexRow,
  SelectorMaterializationProgressRow,
  SelectorVerifyResult,
  SemanticSelector,
  ServingAuthorityReadToken,
  ServingAuthorityView,
  SharedLiveActivationEvidence,
  SharedLiveActivationProof,
  StrongAuthorityReadPlan,
  SupersededRevisionRow,
  TransitionReceipt,
  UnsealedProducerCompletion,
  VariantGenerationRow,
  VariantId,
  VariantPointerRow,
  VerifySelectorIndexPlan,
  WakeMembership,
  WakeScheduleRow,
} from "./static-authority-types.ts";

export { runCheckedSourcePlanPreparation } from "./native-owner.ts";
export type { CheckedResumeSourceUse } from "./native-owner.ts";

export {
  recordCheckedResumeSourceCall,
  prepareCheckedResumeSourceCall,
  prepareCheckedResumeSourceGuard,
} from "./native-owner.ts";

export {
  createResumeBindingBridge,
  captureResumeBinding,
  readResumeBindingCaptureId,
  readResumeBindingCell,
  readPreparedResumeSourceSlot,
  readResumeSourceCell,
  readPerformedResumeSources,
  readResumeSource,
  assertNoOrdinaryResumeSourceReplay,
  recordResumeSource,
  prepareResumeQuery,
  prepareResumeQueryFromCandidate,
  prepareResumeChannelFromCandidate,
  prepareResumeFeedFromCandidate,
  prepareResumeFeedProjectionFromCandidate,
  readResumeChannelCapture,
  readResumeFeedCapture,
  resumeSourceCandidateKind,
  readPreparedResumeInput,
} from "./host.ts";
export type { ResumeBindingBridge } from "./host.ts";

export {
  invokeResumeSource,
  prepareResumeAsyncBoundary,
  resumePreparedAsyncBoundary,
} from "./compiler-runtime.ts";

export type {
  AcceptedClockBinding,
  AcceptedClockBindingRef,
  AdmissionCandidateRow,
  AdmissionPreparationPlan,
  AdmissionPreparationPlanRef,
  AdmissionTransitionReceipt,
  AuthorityCommitPlanInspectionResult,
  CandidateDeliveryConfirmation,
  CandidateInitializationRecord,
  DoAlarmApplyEffect,
  ExternalStepOutcome,
  ExternalStepPreparationInput,
  ExternalStepRow,
  InvalidationPurgeCapture,
  LinkedAdmissionAttemptIdentity,
  LinkedAdmissionExpiryRead,
  ProviderActionRequest,
  ProviderObservation,
  ProviderObservationRef,
  ProviderReceipt,
  ProviderRequestRef,
  SelectorManifestRef,
  StrongAuthorityReadPage,
  VercelStaticResources,
  VercelWorkflowProfileObservation,
  VercelWorkflowStepDecision,
} from "./static-authority-types.ts";

export { prepareFilesystemResumeCapture } from "./host.ts";
export type { FilesystemResumeCapture, FilesystemProgressiveCompletionCapture } from "./host.ts";
