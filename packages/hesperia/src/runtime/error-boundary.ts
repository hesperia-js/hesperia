import type { Accessor } from "../client.ts";
import { bindNativeChildSourceOwner } from "./components.ts";
import {
  claimedRangeOutput,
  nativeLayoutContentsForOutput,
  moveNativeLayoutContents,
  nativeLayoutRangeFor,
  nativeLayoutSegmentsForOutput,
  publishNativeLayoutRange,
  registerNativeLayoutRange,
  replaceNativeLayoutRange,
  type NativeDOMRange,
  type NativeDOMSegment,
  prepareTree,
  type Rendered,
} from "./dom.ts";
import {
  Owner,
  RenderFault,
  ownerCreationDocument,
  readOwnerCleanupDisposition,
  registerOwnerResourceLifecycle,
  reportFault,
  runComponentBody,
  runRenderContext,
} from "./owner.ts";
import { reachableServerProgressiveBoundaries, resumeNodeKey, serverChild } from "./host.ts";
import {
  serverProgressiveControllerFor,
  type ServerProgressiveBoundaryDescriptor,
  type ServerProgressiveErrorBoundaryRegistration,
  type ServerProgressiveErrorBoundaryState,
  type ServerProgressiveErrorSelection,
  type ServerProgressiveErrorView,
} from "./progressive-server.ts";
import type { ErrorBoundaryClaimV1 } from "./resume.ts";
import { projectServerError } from "./server-error.ts";

interface FilesystemServerAuthoredFailureOutcome {
  readonly cause: unknown;
  readonly diagnostic: unknown;
}

const filesystemServerAuthoredFailureOutcomes = new WeakMap<
  object,
  FilesystemServerAuthoredFailureOutcome
>();

/** @internal Retain the original authored route fault after declared views exhaust. */
export function throwFilesystemServerAuthoredFailure(cause: unknown, diagnostic: unknown): never {
  const marker = Object.freeze({});

  filesystemServerAuthoredFailureOutcomes.set(marker, Object.freeze({ cause, diagnostic }));

  throw marker;
}

/** @internal Read the original authored fault from an exhausted route selection. */
export function filesystemServerAuthoredFailureOutcome(
  error: unknown,
): FilesystemServerAuthoredFailureOutcome | undefined {
  return typeof error === "object" && error !== null
    ? filesystemServerAuthoredFailureOutcomes.get(error)
    : undefined;
}

function isTerminalFilesystemError(error: unknown): boolean {
  if (filesystemServerAuthoredFailureOutcome(error)) return true;

  return (
    error instanceof RenderFault &&
    ([
      "cancelled",
      "resume-route",
      "resume-closure",
      "server-error",
      "server-loading-superseded",
    ].includes(error.kind) ||
      error.kind.startsWith("server-progressive"))
  );
}

const filesystemServerErrorBoundaryCleanupFaults = new WeakSet<object>();

function filesystemServerErrorBoundaryCleanupFault(
  errors: readonly unknown[],
  message: string,
  cause: unknown,
): AggregateError {
  const failure = new AggregateError(errors, message, { cause });

  filesystemServerErrorBoundaryCleanupFaults.add(failure);

  return failure;
}

/** @internal Identify cleanup failures that must bypass authored error views. */
export function isFilesystemServerErrorBoundaryCleanupFault(
  error: unknown,
): error is AggregateError {
  return (
    typeof error === "object" &&
    error !== null &&
    filesystemServerErrorBoundaryCleanupFaults.has(error)
  );
}

/** @internal Actual installed fallback authority; the payload is never serialized or remapped. */
export interface SelectedErrorView {
  readonly token: object;
  readonly boundaryOwner: Owner;
  readonly viewOwner: Owner;
  readonly range: {
    readonly start: Comment;
    readonly end: Comment;
    readonly segments: readonly NativeDOMSegment[];
  };
  readonly error: unknown;
  readonly invalidationSignal: AbortSignal;
  isCurrent(): boolean;
}

/** @internal Read the selected fallback from its real boundary lifetime. */
export interface ErrorBoundaryControl {
  captureError(): SelectedErrorView | undefined;
  /**
   * Match the exact selected error Owner and raw value during a prepared route claim.
   * This deliberately does not require the boundary or view to be committed or connected;
   * the caller must validate its candidate, signal, and range around asynchronous work.
   * @param viewOwner The actual selected error Owner reconstructed for this boundary.
   * @param failure The exact decoded failure value, including `undefined` when present.
   * @returns Whether this live boundary still selects that Owner and raw failure.
   */
  matchesSelectedError(viewOwner: Owner, failure: unknown): boolean;
  /**
   * Replace the exact current content Owner with an already-claimed error Owner.
   * @param expectedContentOwner The actual content Owner currently selected by this boundary.
   * @param failure The decoded failure value, including `undefined` when explicitly present.
   * @param errorOwner The admitted fallback Owner whose body has already been resumed.
   * @returns A Promise that settles after content and stylesheet cleanup and adoption.
   * @throws {RenderFault} If the boundary or either Owner no longer has the claimed authority.
   * @throws {AggregateError} If content disposal reports cleanup failures.
   */
  adoptFailure(
    expectedContentOwner: Owner,
    failure: unknown,
    errorOwner: Owner,
  ): Promise<readonly unknown[]>;
}

/** @internal Reconstruct an already selected fallback without entering its failed content. */
export interface ErrorBoundaryOptions {
  readonly bind?: (control: ErrorBoundaryControl) => void;
  readonly selectedError?: { readonly value: unknown };
}

const errorBoundaryControls = new WeakMap<Owner, ErrorBoundaryControl>();

function ownerCleanupCauses(error: unknown): readonly unknown[] {
  return error instanceof AggregateError && error.message === "Component cleanup failed"
    ? [...error.errors]
    : [error];
}

/** @internal Retrieve the control issued by this actual boundary Owner. */
export function errorBoundaryControlFor(owner: Owner): ErrorBoundaryControl | undefined {
  owner.assertActive();
  return errorBoundaryControls.get(owner);
}

interface BrowserErrorBoundaryHostOptions {
  readonly contentOwner?: Owner;
  readonly selectedError?: { readonly owner: Owner; readonly value: unknown };
  readonly preparing: boolean;
  readonly prepareUntilCommit?: boolean;
  readonly notifySelectedError?: boolean;
}

interface BrowserErrorBoundaryHost {
  readonly control: ErrorBoundaryControl;
  fail(error: unknown): void;
  finishPreparation(): readonly unknown[];
}

function createBrowserErrorBoundaryHost(
  parent: Owner,
  owner: Owner,
  start: Comment,
  end: Comment,
  boundaryOutput: DocumentFragment,
  nativeRange: NativeDOMRange,
  fallback: (owner: Owner, error: Accessor<unknown>) => Rendered,
  onFailure: ((error: unknown) => void) | undefined,
  onContentDisposed: (() => void | PromiseLike<void>) | undefined,
  options: BrowserErrorBoundaryHostOptions,
): BrowserErrorBoundaryHost {
  let contentOwner = options.contentOwner;
  let currentError: { readonly owner: Owner; readonly error: unknown } | undefined;
  let preparing = options.preparing;
  const preparationFaults: unknown[] = [];
  let failurePending = false;
  let asynchronousReporterFailure: unknown;
  let invalidation = new AbortController();
  let captured: SelectedErrorView | undefined;

  const invalidate = (): void => {
    captured = undefined;
    invalidation.abort(new RenderFault("boundary-view-changed", "The selected error view changed"));
    invalidation = new AbortController();
  };

  const installSelectedError = (viewOwner: Owner, error: unknown): void => {
    const current = { owner: viewOwner, error };

    currentError = current;
    viewOwner.signal.addEventListener(
      "abort",
      () => {
        if (currentError === current) {
          currentError = undefined;
          invalidate();
        }
      },
      { once: true },
    );
  };

  const rangeSegments = (): readonly NativeDOMSegment[] =>
    nativeLayoutSegmentsForOutput(boundaryOutput) ?? nativeRange.segments;
  const rangeHasActualPairs = (): boolean => {
    const segments = rangeSegments();

    return (
      segments.length > 0 &&
      segments.every(
        (segment, index) =>
          segment.ordinal === index &&
          segment.start.parentNode === segment.parent &&
          segment.end.parentNode === segment.parent,
      )
    );
  };
  const rangeIsConnected = (): boolean =>
    rangeHasActualPairs() &&
    rangeSegments().every((segment) => owner.context.container.contains(segment.start));
  const rangeParent = (): Node | null =>
    rangeHasActualPairs() ? rangeSegments()[0]!.parent : null;

  const disposeAfterForwarding = (error: unknown): void => {
    try {
      reportFault(parent, error);
    } finally {
      if (owner.state !== "cleaning" && owner.state !== "destroyed") owner.disposeSync(error);
    }
  };

  const fail = (error: unknown): void => {
    if (failurePending || currentError) {
      reportFault(parent, error);
      return;
    }

    failurePending = true;
    invalidate();
    onFailure?.(error);
    owner.errorHandler = undefined;
    const outgoingContentOwner = contentOwner;
    let ownerRetirement: Promise<void> | undefined;
    let ownerCleanupPending = false;
    let synchronousReporterFailure: unknown;
    let synchronousReporterFailed = false;

    if (outgoingContentOwner) {
      try {
        outgoingContentOwner.disposeSync(error);
      } catch (reporterFailure) {
        synchronousReporterFailure = reporterFailure;
        synchronousReporterFailed = true;
      }

      try {
        ownerRetirement = outgoingContentOwner.dispose(error);
        ownerCleanupPending = readOwnerCleanupDisposition(outgoingContentOwner).state !== "settled";
      } catch (cleanupStartFailure) {
        synchronousReporterFailure = cleanupStartFailure;
        synchronousReporterFailed = true;
      }
    }

    contentOwner = undefined;

    const presentFallback = (): void => {
      if (owner.state === "cleaning" || owner.state === "destroyed") return;

      const parentNode = rangeParent();

      if (!parentNode) {
        disposeAfterForwarding(error);
        return;
      }

      owner.context.scheduler.reconcile(() => {
        const retiredContent = ownerCreationDocument(owner).createDocumentFragment();

        moveNativeLayoutContents(boundaryOutput, retiredContent);
        replaceNativeLayoutRange(
          nativeRange,
          boundaryOutput,
          [],
          nativeRange.revision + 1,
          nativeRange.segments,
        );

        const viewOwner = new Owner(owner.context, owner, owner.identity + "/error");

        installSelectedError(viewOwner, error);
        const readError = (): unknown => {
          viewOwner.assertReadable();
          return error;
        };

        let view: ReturnType<typeof prepareTree>;

        try {
          bindNativeChildSourceOwner(viewOwner, owner, fallback);
          view = prepareTree(viewOwner, () =>
            runComponentBody(() => fallback(viewOwner, readError)),
          );
          viewOwner.executingBody = false;
        } catch (fallbackError) {
          viewOwner.disposeSync(fallbackError);
          reportFault(parent, fallbackError);
          return;
        }

        const insertionParent = rangeParent();

        if (!insertionParent) {
          viewOwner.disposeSync(error);
          disposeAfterForwarding(error);
          return;
        }

        try {
          const viewParts = [...view.fragment.childNodes];

          publishNativeLayoutRange(nativeRange, view.fragment, viewParts, nativeRange.revision + 1);

          if (owner.state === "mounted") {
            viewOwner.commit();
            owner.context.scheduler.requestEffects();
          }
        } catch (fallbackError) {
          viewOwner.disposeSync(fallbackError);
          reportFault(parent, fallbackError);
        }
      });
    };

    let cleanup: void | PromiseLike<void> = undefined;
    let cleanupHookFailure: unknown;
    let cleanupHookFailed = false;

    try {
      cleanup = onContentDisposed?.();
    } catch (cleanupError) {
      cleanupHookFailure = cleanupError;
      cleanupHookFailed = true;
    }

    let cleanupHookTail: Promise<void> | undefined;

    if (
      !cleanupHookFailed &&
      cleanup &&
      cleanup !== ownerRetirement &&
      (typeof cleanup === "object" || typeof cleanup === "function")
    ) {
      try {
        const then = (cleanup as PromiseLike<void>).then;

        if (typeof then === "function")
          cleanupHookTail = Promise.resolve(cleanup).then(() => undefined);
      } catch (cleanupError) {
        cleanupHookFailure = cleanupError;
        cleanupHookFailed = true;
      }
    }

    if (cleanupHookFailed) {
      disposeAfterForwarding(cleanupHookFailure);
      if (synchronousReporterFailed) throw synchronousReporterFailure;
      return;
    }

    const completeFallback = (): void => {
      if (synchronousReporterFailed) {
        if (owner.state !== "cleaning" && owner.state !== "destroyed")
          owner.disposeSync(synchronousReporterFailure);

        return;
      }

      if (!owner.signal.aborted) presentFallback();
    };
    const cleanupTails = [
      ...(ownerCleanupPending && ownerRetirement ? [ownerRetirement] : []),
      ...(cleanupHookTail ? [cleanupHookTail] : []),
    ];

    if (!cleanupTails.length) {
      completeFallback();
      return;
    }

    const completion = Promise.allSettled(cleanupTails).then((results) => {
      const hookIndex = ownerCleanupPending && ownerRetirement ? 1 : 0;
      const hookResult = cleanupHookTail ? results[hookIndex] : undefined;

      if (hookResult?.status === "rejected") {
        disposeAfterForwarding(hookResult.reason);
        return;
      }

      completeFallback();
    });

    void completion.catch((reporterFailure) => {
      asynchronousReporterFailure = reporterFailure;

      if (owner.state !== "cleaning" && owner.state !== "destroyed") {
        try {
          owner.disposeSync(reporterFailure);
        } catch (disposeFailure) {
          asynchronousReporterFailure ??= disposeFailure;
        }
      }
    });

    if (synchronousReporterFailed) throw synchronousReporterFailure;
  };

  const control: ErrorBoundaryControl = {
    captureError() {
      const current = currentError;

      if (!current || !owner.isCommitted() || !current.owner.isCommitted() || !rangeIsConnected())
        return undefined;

      const signal = invalidation.signal;
      const segments = Object.freeze([...rangeSegments()]);
      const range = Object.freeze({
        start: segments[0]!.start as Comment,
        end: segments[segments.length - 1]!.end as Comment,
        segments,
      });

      return (captured ??= Object.freeze({
        token: {},
        boundaryOwner: owner,
        viewOwner: current.owner,
        range,
        error: current.error,
        invalidationSignal: signal,
        isCurrent: () =>
          !signal.aborted &&
          currentError === current &&
          !current.owner.signal.aborted &&
          owner.isCommitted() &&
          current.owner.isCommitted() &&
          rangeIsConnected(),
      }));
    },

    matchesSelectedError(viewOwner, failure) {
      const current = currentError;

      return Boolean(
        current &&
        current.owner === viewOwner &&
        Object.is(current.error, failure) &&
        (owner.state === "building" || owner.state === "mounted") &&
        !owner.signal.aborted &&
        viewOwner.parent === owner &&
        viewOwner.context === owner.context &&
        viewOwner.identity === owner.identity + "/error" &&
        (viewOwner.state === "building" || viewOwner.state === "mounted") &&
        !viewOwner.signal.aborted,
      );
    },

    adoptFailure(expectedContentOwner, failure, errorOwner) {
      if (
        failurePending ||
        currentError ||
        expectedContentOwner !== contentOwner ||
        expectedContentOwner.parent !== owner ||
        errorOwner.parent !== owner ||
        errorOwner.context !== owner.context ||
        errorOwner.identity !== owner.identity + "/error" ||
        owner.state === "cleaning" ||
        owner.state === "destroyed"
      )
        return Promise.reject(
          new RenderFault(
            "route-update-stale",
            "The error boundary content selection is no longer current",
          ),
        );

      expectedContentOwner.assertActive();
      errorOwner.assertActive();
      failurePending = true;
      invalidate();
      onFailure?.(failure);
      owner.errorHandler = undefined;
      let ownerRetirement: Promise<void>;

      try {
        ownerRetirement = expectedContentOwner.dispose(failure);
      } catch (error) {
        ownerRetirement = Promise.reject(error);
      }

      let cleanup: void | PromiseLike<void>;

      try {
        cleanup = onContentDisposed?.();
      } catch (error) {
        cleanup = Promise.reject(error);
      }

      return Promise.allSettled([
        ownerRetirement,
        ...(cleanup && cleanup !== ownerRetirement ? [Promise.resolve(cleanup)] : []),
      ]).then((results) => {
        const cleanupFaults: unknown[] = [];

        for (let index = 0; index < results.length; index++) {
          const result = results[index]!;

          if (result.status !== "rejected") continue;

          cleanupFaults.push(
            ...(index === 0 ? ownerCleanupCauses(result.reason) : [result.reason]),
          );
        }

        if (cleanupFaults.length)
          throw new AggregateError(cleanupFaults, "Progressive error content cleanup failed");

        const stale =
          owner.state === "cleaning" ||
          owner.state === "destroyed" ||
          owner.signal.aborted ||
          errorOwner.state === "cleaning" ||
          errorOwner.state === "destroyed" ||
          currentError;

        if (stale)
          throw new RenderFault(
            "route-update-stale",
            "The error boundary changed during content cleanup",
          );

        contentOwner = undefined;
        installSelectedError(errorOwner, failure);
        return cleanupFaults;
      });
    },
  };

  if (options.selectedError) {
    installSelectedError(options.selectedError.owner, options.selectedError.value);
    if (options.notifySelectedError) onFailure?.(options.selectedError.value);
  }

  errorBoundaryControls.set(owner, control);
  owner.onRelease(() => errorBoundaryControls.delete(owner));
  owner.onRelease(invalidate);
  owner.onCleanup(() => {
    owner.errorHandler = undefined;
  });
  registerOwnerResourceLifecycle(owner, { suspended: invalidate, resumed: invalidate });

  if (options.selectedError) owner.errorHandler = undefined;
  else
    owner.errorHandler = (error) => {
      if (preparing) preparationFaults.push(error);
      else fail(error);
    };

  const finishPreparation = (): readonly unknown[] => {
    if (!preparing) return [];
    preparing = false;
    return preparationFaults.splice(0);
  };

  if (options.prepareUntilCommit && preparing)
    owner.onCommit(() => {
      const faults = finishPreparation();

      if (!faults.length || owner.signal.aborted) return;
      fail(faults[0]);
      for (const error of faults.slice(1)) reportFault(parent, error);
    });

  return { control, fail, finishPreparation };
}

/**
 * Internal error-view composition for filesystem boundaries. The first fault
 * destroys the content lifetime before constructing the error view. The view
 * receives only a readable error; replacing this boundary starts fresh content.
 * Failures in the error view or in teardown continue to an enclosing boundary.
 */
export function errorBoundary(
  parent: Owner,
  slot: string,
  fallback: (owner: Owner, error: Accessor<unknown>) => Rendered,
  content: (owner: Owner) => Rendered,
  onFailure?: (error: unknown) => void,
  onContentDisposed?: () => void | PromiseLike<void>,
  options: ErrorBoundaryOptions = {},
): DocumentFragment {
  parent.assertActive();

  const owner = new Owner(parent.context, parent, parent.identity + "/" + slot);

  bindNativeChildSourceOwner(owner, parent, content);
  owner.executingBody = false;
  const document = ownerCreationDocument(owner);
  const fragment = document.createDocumentFragment();
  const start = document.createComment("error");
  const end = document.createComment("/error");

  owner.nodes.add(start);
  owner.nodes.add(end);
  fragment.append(start, end);
  const boundaryOutput = fragment;
  const nativeRange = registerNativeLayoutRange(owner, {}, boundaryOutput, [], slot, undefined, [
    { ordinal: 0, parent: fragment, start, end },
  ]);

  const contentOwner = new Owner(owner.context, owner, owner.identity + "/content");
  const host = createBrowserErrorBoundaryHost(
    parent,
    owner,
    start,
    end,
    boundaryOutput,
    nativeRange,
    fallback,
    onFailure,
    onContentDisposed,
    { contentOwner, preparing: true },
  );

  options.bind?.(host.control);

  try {
    if (options.selectedError) {
      host.finishPreparation();
      host.fail(options.selectedError.value);
      return fragment;
    }

    let tree: ReturnType<typeof prepareTree> | undefined;
    let failure: { readonly error: unknown } | undefined;

    try {
      bindNativeChildSourceOwner(contentOwner, owner, content);
      tree = prepareTree(contentOwner, () => runComponentBody(() => content(contentOwner)));
      contentOwner.executingBody = false;
    } catch (error) {
      failure = { error };
    }

    const preparationFaults = host.finishPreparation();

    if (failure) {
      owner.errorHandler = undefined;
      for (const error of preparationFaults) reportFault(parent, error);
      if (!owner.signal.aborted) host.fail(failure.error);
    } else if (preparationFaults.length) {
      host.fail(preparationFaults[0]);
      for (const error of preparationFaults.slice(1)) reportFault(parent, error);
    } else if (!owner.signal.aborted && tree) {
      const insertionParent = end.parentNode;

      if (!insertionParent) {
        const fault = new RenderFault(
          "render-state",
          "Error boundary anchors must remain in the same rendered tree",
        );

        try {
          reportFault(parent, fault);
        } finally {
          if (owner.state !== "cleaning" && owner.state !== "destroyed") owner.disposeSync(fault);
        }
      } else {
        const viewParts = [...tree.fragment.childNodes];

        publishNativeLayoutRange(nativeRange, tree.fragment, viewParts, nativeRange.revision + 1);
      }
    }

    return fragment;
  } catch (error) {
    owner.disposeSync(error);
    throw error;
  }
}

/**
 * Bind an admitted browser error range without running its content or fallback body.
 * @param claim The exact server-selected boundary, Owner, range, and mapped failure.
 * @param fallback The actual generated fallback writer retained for later client failures.
 * @param onFailure The route's existing failure-state callback, when present.
 * @param onContentDisposed The actual cleanup hook for the replaced content, when present.
 * @returns The control installed on the exact boundary Owner.
 * @throws {RenderFault} If the admitted Owner, range, target, or selection is inconsistent.
 */
export function restoreErrorBoundaryHost(
  claim: ErrorBoundaryClaimV1,
  fallback: (owner: Owner, error: Accessor<unknown>) => Rendered,
  onFailure?: (error: unknown) => void,
  onContentDisposed?: () => void | PromiseLike<void>,
): ErrorBoundaryControl {
  const { parentOwner, boundaryOwner, descriptor, range } = claim;
  const contentOwner = claim.selected === "content" ? claim.contentOwner : undefined;
  const errorOwner = claim.selected === "error" ? claim.errorOwner : undefined;
  const rangeSegments =
    range.segments ??
    (range.start.parentNode && range.end.parentNode === range.start.parentNode
      ? [{ ordinal: 0, parent: range.start.parentNode, start: range.start, end: range.end }]
      : []);

  if (
    typeof fallback !== "function" ||
    (claim.selected !== "content" && claim.selected !== "error") ||
    (claim.selected === "content" && !contentOwner) ||
    (claim.selected === "error" && (!errorOwner || claim.failure.present !== true)) ||
    boundaryOwner.context.target === "server" ||
    boundaryOwner.parent !== parentOwner ||
    boundaryOwner.context !== parentOwner.context ||
    descriptor.ownerId !== boundaryOwner.identity ||
    descriptor.ownerId !== parentOwner.identity + "/" + descriptor.slot ||
    descriptor.key !== resumeNodeKey(boundaryOwner, descriptor.slot) ||
    rangeSegments.length === 0 ||
    rangeSegments.some(
      (segment, index) =>
        segment.ordinal !== index ||
        segment.start.parentNode !== segment.parent ||
        segment.end.parentNode !== segment.parent,
    ) ||
    rangeSegments[0]!.start !== range.start ||
    rangeSegments[rangeSegments.length - 1]!.end !== range.end ||
    errorBoundaryControls.has(boundaryOwner) ||
    (contentOwner &&
      (contentOwner.parent !== boundaryOwner ||
        contentOwner.identity !== boundaryOwner.identity + "/content")) ||
    (errorOwner &&
      (errorOwner.parent !== boundaryOwner ||
        errorOwner.identity !== boundaryOwner.identity + "/error"))
  )
    throw new RenderFault(
      "error-boundary",
      "A restored error boundary has conflicting Owner or range authority",
    );

  parentOwner.assertActive();
  boundaryOwner.assertActive();
  if (contentOwner) contentOwner.assertActive();
  if (errorOwner) errorOwner.assertActive();
  bindNativeChildSourceOwner(boundaryOwner, parentOwner, fallback);
  boundaryOwner.executingBody = false;
  if (contentOwner) contentOwner.executingBody = false;
  if (errorOwner) errorOwner.executingBody = false;

  const boundaryOutput = claimedRangeOutput(range.start, range.end, rangeSegments);
  const existingRange = nativeLayoutRangeFor(boundaryOutput);
  const nativeRange =
    existingRange ??
    registerNativeLayoutRange(
      boundaryOwner,
      {},
      boundaryOutput,
      nativeLayoutContentsForOutput(boundaryOutput),
      descriptor.slot,
      undefined,
      rangeSegments,
    );

  if (nativeRange.owner !== boundaryOwner)
    throw new RenderFault(
      "error-boundary",
      "A restored error range belongs to another actual Owner",
    );

  const host = createBrowserErrorBoundaryHost(
    parentOwner,
    boundaryOwner,
    range.start,
    range.end,
    boundaryOutput,
    nativeRange,
    fallback,
    onFailure,
    onContentDisposed,
    {
      contentOwner,
      ...(claim.selected === "error"
        ? { selectedError: { owner: claim.errorOwner, value: claim.failure.value } }
        : {}),
      preparing: claim.selected === "content",
      prepareUntilCommit: claim.selected === "content",
      notifySelectedError: claim.selected === "error",
    },
  );

  return host.control;
}

/** @internal Native filesystem error range with the same outer-content ownership as route-host. */
export interface FilesystemServerErrorBoundaryResult {
  readonly boundaryOwner: Owner;
  readonly contentOwner: Owner;
  readonly output: Rendered;
  readonly viewOwner?: Owner;
}

/** @internal Render one selected filesystem error boundary without constructing DOM nodes. */
export function filesystemServerErrorBoundary(
  roleOwner: Owner,
  slot: string,
  fallback: (owner: Owner, error: Accessor<unknown>) => Rendered,
  content: (owner: Owner) => Rendered,
): FilesystemServerErrorBoundaryResult {
  roleOwner.assertActive();

  if (roleOwner.context.target !== "server")
    throw new RenderFault(
      "server-error",
      "A filesystem server error range requires the native server target",
    );

  const boundaryOwner = new Owner(roleOwner.context, roleOwner, `${roleOwner.identity}/${slot}`);

  boundaryOwner.executingBody = false;
  const contentOwner = new Owner(
    roleOwner.context,
    boundaryOwner,
    `${boundaryOwner.identity}/content`,
  );

  contentOwner.executingBody = false;
  const children: Rendered[] = [];
  const key = resumeNodeKey(boundaryOwner, slot);
  const descriptor = Object.freeze({ ownerId: boundaryOwner.identity, slot, key });
  const controller = serverProgressiveControllerFor(roleOwner);
  let selectedView: { readonly owner: Owner; readonly output: Rendered } | undefined;
  let selectionAttempted = false;

  const registration: ServerProgressiveErrorBoundaryRegistration = {
    descriptor,
    state(): ServerProgressiveErrorBoundaryState {
      return selectedView
        ? Object.freeze({
            boundary: descriptor,
            kind: "error",
            viewOwnerId: selectedView.owner.identity,
          })
        : Object.freeze({
            boundary: descriptor,
            kind: "content",
            contentOwnerId: contentOwner.identity,
          });
    },
    select(
      cause: ServerProgressiveBoundaryDescriptor | undefined,
      reason: unknown,
    ): ServerProgressiveErrorSelection {
      if (selectionAttempted) return { kind: "already-selected" };

      selectionAttempted = true;

      if (cause?.ownerId === descriptor.ownerId) return { kind: "forward", reason };

      const cleanupErrors = contentOwner.disposeWithErrors(reason);

      if (cleanupErrors.length)
        throw filesystemServerErrorBoundaryCleanupFault(
          [reason, ...cleanupErrors],
          "Filesystem error-boundary content cleanup failed",
          reason,
        );

      if (boundaryOwner.state === "cleaning" || boundaryOwner.state === "destroyed")
        return { kind: "already-selected" };

      const viewOwner = new Owner(
        roleOwner.context,
        boundaryOwner,
        `${boundaryOwner.identity}/error`,
      );

      viewOwner.asyncBoundary = boundaryOwner.asyncBoundary;

      let output: Rendered;

      try {
        const projectedFailure = projectServerError(reason);
        const readError = () => {
          viewOwner.assertReadable();

          return projectedFailure;
        };

        output = controller.runSelectedErrorFallback(boundaryOwner, cause, viewOwner, () =>
          runRenderContext(viewOwner, () => runComponentBody(() => fallback(viewOwner, readError))),
        );
        viewOwner.executingBody = false;

        if (output && typeof output === "object" && "then" in output) {
          void Promise.resolve(output).catch(() => undefined);

          throw new RenderFault(
            "route-async",
            "Filesystem error views cannot be async without an enclosing boundary",
          );
        }

        const declaredBoundaries = reachableServerProgressiveBoundaries(viewOwner, output);
        const view: ServerProgressiveErrorView = Object.freeze({
          boundary: descriptor,
          viewOwnerId: viewOwner.identity,
          output,
          projectedFailure,
          declaredBoundaries,
        });

        selectedView = { owner: viewOwner, output };
        children.splice(0, children.length, output);

        return { kind: "selected", view };
      } catch (error) {
        const errors = viewOwner.disposeWithErrors(error);

        if (isFilesystemServerErrorBoundaryCleanupFault(error) || errors.length)
          throw filesystemServerErrorBoundaryCleanupFault(
            [error, ...errors],
            "Filesystem error-view rendering and cleanup failed",
            error,
          );

        return { kind: "forward", reason: error };
      }
    },
  };

  controller.registerErrorBoundary(boundaryOwner, slot, key, registration);
  const range = serverChild(boundaryOwner, () => children, slot);

  try {
    const output = runRenderContext(contentOwner, () =>
      runComponentBody(() => content(contentOwner)),
    );

    contentOwner.executingBody = false;
    children.push(output);
  } catch (error) {
    if (
      roleOwner.signal.aborted ||
      isFilesystemServerErrorBoundaryCleanupFault(error) ||
      isTerminalFilesystemError(error)
    )
      throw error;

    const selection = controller.selectErrorView(boundaryOwner, undefined, error);

    if (!selection.view) {
      if (selection.forwarded) throwFilesystemServerAuthoredFailure(error, selection.reason);

      if (!selection.attempted) {
        try {
          reportFault(roleOwner, error);
        } catch (diagnostic) {
          throwFilesystemServerAuthoredFailure(error, diagnostic);
        }

        throwFilesystemServerAuthoredFailure(error, error);
      }

      throwFilesystemServerAuthoredFailure(error, selection.reason ?? error);
    }
  }

  return {
    boundaryOwner,
    contentOwner,
    output: range,
    ...(selectedView ? { viewOwner: selectedView.owner } : {}),
  };
}
