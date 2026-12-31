import type { RouteInputs } from "../routing/navigation.ts";
import { createQueryParams } from "../routing/query.ts";
import {
  componentResumeDescriptor,
  readActualComponentSourceUses,
  hasFrameworkPageInput,
  instantiateComponent,
  prepareComponent,
  type CallerProps,
  type Component,
  type ComponentProps,
  type PreparedComponent,
} from "./components.ts";
import { routeDataForRole, routeNodeIsAncestorOrSelf } from "./route-data.ts";
import type { MatchedRouteLoadValueV1 } from "./route-data.ts";
import type { PageCompositionCallerInput, PagePropsBrand, StaticPagePropsBrand } from "./page.ts";
import type { FilesystemResumeBootstrapPlanV3 } from "./filesystem-application.ts";
import {
  assertServerExecutionOwner,
  type ServerExecutionContext as ServerPolicyExecutionContext,
} from "./server-policy.ts";
import {
  physicalNativeExecutionForOwner,
  readPhysicalServerModuleImports,
  type PhysicalServerModuleImportSnapshot,
} from "./retirement.ts";
import type { Rendered } from "./dom.ts";
import { filesystemServerAsyncBoundary } from "./async.ts";
import {
  filesystemServerAuthoredFailureOutcome,
  filesystemServerErrorBoundary,
  throwFilesystemServerAuthoredFailure,
  isFilesystemServerErrorBoundaryCleanupFault,
} from "./error-boundary.ts";
import type { FilesystemServerErrorBoundaryResult } from "./error-boundary.ts";
import { serverProgressiveControllerFor } from "./progressive-server.ts";
import { readClosedClosureBindingsV1, type ClosedClosureBindingsV1 } from "./closure-evidence.ts";
import {
  createFilesystemResumeComposition,
  resumeNodeKey,
  serverChild,
  type ComponentResumeDescriptor,
  type ServerNode,
  type ServerRenderSession,
} from "./host.ts";
import { Owner, RenderFault } from "./owner.ts";
import type {
  FilesystemResumeComposition,
  FilesystemResumeCompositionInput,
  RouteResumeCaptureIdentityV1,
  RouteResumeRequestV1,
  StaticRouteResumeBindingV1,
} from "./route-resume.ts";

type DefinitionCallerProps<Definition extends Function> = Definition extends (
  ...parameters: infer Parameters
) => unknown
  ? Parameters extends []
    ? Readonly<Record<string, never>>
    : Required<Parameters> extends [infer Body, ...unknown[]]
      ? Body extends StaticPagePropsBrand<infer _Pattern, infer Inputs>
        ? CallerProps<{ readonly inputs: Readonly<Inputs> }>
        : keyof PagePropsBrand<unknown> extends keyof Body
          ? Body extends PagePropsBrand<infer Props>
            ? CallerProps<PageCompositionCallerInput<Props>>
            : never
          : keyof ComponentProps<unknown> extends keyof Body
            ? Body extends ComponentProps<infer Props>
              ? CallerProps<Props>
              : never
            : never
      : never
  : never;

type LayoutCallerProps<Definition extends Function> = [DefinitionCallerProps<Definition>] extends [
  never,
]
  ? never
  : Omit<DefinitionCallerProps<Definition>, "children">;

type LayoutChildContract<Definition extends Function> = Definition extends (
  ...parameters: infer Parameters
) => unknown
  ? Parameters extends []
    ? unknown
    : "children" extends keyof DefinitionCallerProps<Definition>
      ? Rendered extends DefinitionCallerProps<Definition>["children"]
        ? unknown
        : never
      : unknown
  : never;

/** A selected compiled route role and the identity proved by its checked render plan. */
export interface FilesystemCompositionModule<Definition extends Function> {
  readonly routeNodeId: string;
  readonly moduleId: string;
  readonly componentId: string;
  readonly definition: Definition;
  readonly props: (
    inputs: RouteInputs,
    staticInputs?: Readonly<Record<string, unknown>>,
  ) => DefinitionCallerProps<Definition>;
  readonly error?: FilesystemCompositionViewModule;
  readonly loading?: FilesystemCompositionViewModule;
}

/** A layout's child slot is supplied by the framework at its matched outlet. */
export interface FilesystemCompositionLayout<Definition extends Function> extends Omit<
  FilesystemCompositionModule<Definition>,
  "props" | "definition"
> {
  readonly definition: Definition & LayoutChildContract<Definition>;
  readonly props: (inputs: RouteInputs) => LayoutCallerProps<Definition>;
}

type FilesystemCompositionRoleMetadata = Pick<
  FilesystemCompositionModule<Function>,
  "routeNodeId" | "moduleId" | "componentId" | "definition" | "error" | "loading"
>;

/** Captured metadata for a route boundary that is retained for later navigation. */
export interface FilesystemCompositionViewModule {
  readonly moduleId: string;
  readonly componentId: string;
  readonly definition: unknown;
}

/** A checked declared +error role on the selected root-to-leaf route chain. */
export interface FilesystemCompositionErrorViewModule extends FilesystemCompositionViewModule {
  readonly routeNodeId: string;
  readonly styleCompositionId?: string;
}

type FilesystemStaticCompositionRolesV1 = FilesystemResumeBootstrapPlanV3["composition"];

export interface FilesystemStaticCompositionPlanV1 {
  readonly version: 1;
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly routeId: string;
  readonly logicalPathname: string;
  readonly projection:
    | {
        readonly producer: "ssg";
        readonly activation: "none";
        readonly delivery: "complete";
        readonly hydrationMismatch: "client-remount";
      }
    | {
        readonly producer: "ssg";
        readonly activation: "hydrate";
        readonly delivery: "complete";
        readonly hydrationMismatch: "fatal";
      };
  readonly composition: FilesystemStaticCompositionRolesV1;
}

export interface FilesystemStaticCompositionFrameV1 {
  readonly executionContext: ServerPolicyExecutionContext;
  readonly plan: FilesystemStaticCompositionPlanV1;
  readonly staticResumeBinding: StaticRouteResumeBindingV1;
  readonly inputs: Readonly<Record<string, unknown>>;
}

/** @internal Original descriptor origin and actual eager role namespaces. */
interface FilesystemServerSourceModuleV1 {
  /** Original paired module identity. */
  readonly moduleId: string;
  /** Full paired component population, including private declarations. */
  readonly componentIds: readonly string[];
  /** Fixed live alias supplied by the actual native producer. */
  readonly descriptorExport: string;
  /** Actual original eager role namespaces; lazy namespaces come from physical import records. */
  readonly namespaces: readonly object[];
}

/** The one selected successful filesystem route, already matched by its caller. */
interface FilesystemCompositionInputBase<
  ApplicationDefinition extends Function,
  LayoutDefinitions extends readonly Function[],
  PageDefinition extends Function,
> {
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  /** Exact admitted server/resume closure pair for this checked build. */
  readonly closureBindings: ClosedClosureBindingsV1;
  readonly requestSignal: AbortSignal;
  readonly application: {
    readonly moduleId: string;
    readonly componentId: string;
    readonly definition: ApplicationDefinition;
  };
  readonly layouts: {
    readonly [Index in keyof LayoutDefinitions]: FilesystemCompositionLayout<
      LayoutDefinitions[Index]
    >;
  };
  /** The selected terminal view; absent retains the legacy page role. */
  readonly view?: "page" | "not-found";
  readonly page: FilesystemCompositionModule<PageDefinition>;
  /** Checked declared +error roles in actual root-to-leaf order. */
  readonly errors?: readonly FilesystemCompositionErrorViewModule[];
  /** Original failed loader outcome, including its actual producing route and cause. */
  readonly routeFailure?: { readonly producingRouteId: string; readonly cause: unknown };
  /** Original successful ordinary loader results in matched root-to-leaf order. */
  readonly routeLoadValues: readonly MatchedRouteLoadValueV1[];
  readonly styleCompositionId?: string;
  /** Actual static frame carried by the authenticated requestless execution. */
  readonly staticFrame?: FilesystemStaticCompositionFrameV1;
  /**
   * Original descriptor origins and actual eager role namespaces.
   * Fulfilled lazy namespaces are read only from the same physical import lifetime.
   */
  readonly sourceModules?: readonly FilesystemServerSourceModuleV1[];
}

export type FilesystemCompositionInput<
  ApplicationDefinition extends Function,
  LayoutDefinitions extends readonly Function[],
  PageDefinition extends Function,
> = FilesystemCompositionInputBase<ApplicationDefinition, LayoutDefinitions, PageDefinition> &
  (
    | { readonly request: RouteResumeRequestV1; readonly staticFrame?: never }
    | { readonly request?: never; readonly staticFrame: FilesystemStaticCompositionFrameV1 }
  );

/** Source namespace and current Owner snapshot for one pending Host publication cut. */
export interface FilesystemSourcePopulationCheck {
  /**
   * Recheck exact descriptor rows and current source-bearing Owner membership after Host preparation.
   * @throws RenderFault when original import/namespace rows or the active Owner tree changed during the cut.
   */
  recheck(): void;
}

/** Successful output and its request-scoped capture authority. */
export interface FilesystemCompositionSuccessResult {
  readonly kind?: never;
  readonly routeOutlet: ServerNode;
  readonly authority: FilesystemResumeComposition;
  /** Status selected by the matched terminal view or a handled route failure. */
  readonly status?: 404 | 500;
  /**
   * Prepare a same-session source snapshot for a pending Host capture.
   * @returns A synchronous recheck handle over original loaded namespaces, import observations and current Owners.
   * @throws RenderFault for an incomplete descriptor set or invalid component-source registration.
   */
  readonly prepareSourcePopulationCheck?: () => FilesystemSourcePopulationCheck;
}

/** An authored route failure that exhausted the checked declared error chain. */
export interface FilesystemCompositionFailureResult {
  readonly kind: "failure";
  readonly error: unknown;
}

export type FilesystemCompositionResult =
  | FilesystemCompositionSuccessResult
  | FilesystemCompositionFailureResult;

interface SourceUseObservation {
  readonly reference: object;
  readonly id: string;
  readonly kind: string;
  readonly component: string | undefined;
}

interface SourceDescriptorObservation {
  readonly reference: ComponentResumeDescriptor;
  readonly componentId: string;
  readonly resume: Function;
  readonly sourceUses: unknown;
  readonly sourceUsesPresent: boolean;
  readonly sourceUsesRows: readonly SourceUseObservation[] | undefined;
  readonly prepare: unknown;
  readonly prepareStructure: unknown;
}

interface SourceModuleObservation {
  readonly moduleId: string;
  readonly descriptors: readonly ComponentResumeDescriptor[];
  readonly rows: readonly SourceDescriptorObservation[];
}

interface SourceImportObservation {
  readonly original: Promise<unknown>;
  readonly state: PhysicalServerModuleImportSnapshot["state"];
  readonly namespacePresent: boolean;
  readonly namespace: unknown;
  readonly failure: PhysicalServerModuleImportSnapshot["failure"];
  readonly failureReason: unknown;
}

interface SourceOwnerObservation {
  readonly owner: Owner;
  readonly parent: Owner | null;
  readonly children: readonly Owner[];
  readonly definition?: Function;
  readonly descriptor?: SourceDescriptorObservation;
}

function ownSourceField(
  value: object,
  key: string,
): { readonly present: boolean; readonly value: unknown } {
  const field = Object.getOwnPropertyDescriptor(value, key);

  if (!field) return { present: false, value: undefined };
  if (!("value" in field)) routeFault("A generated source descriptor contains an accessor field");

  return { present: true, value: field.value };
}

function sourceUseObservations(value: unknown): readonly SourceUseObservation[] | undefined {
  if (value === undefined) return undefined;

  if (!Array.isArray(value))
    routeFault("A generated source descriptor has no checked source-use array");

  if (!Object.isFrozen(value))
    routeFault("A generated source-use array is not the original frozen checking value");

  return Object.freeze(
    value.map((use: unknown) => {
      if (use === null || typeof use !== "object")
        routeFault("A generated source-use row is not an object");

      if (!Object.isFrozen(use)) routeFault("A generated source-use row is not frozen");

      const id = ownSourceField(use, "id");
      const kind = ownSourceField(use, "kind");
      const component = ownSourceField(use, "component");

      if (
        !id.present ||
        typeof id.value !== "string" ||
        !kind.present ||
        (kind.value !== "state" &&
          kind.value !== "derived" &&
          kind.value !== "query" &&
          kind.value !== "feed" &&
          kind.value !== "channel" &&
          kind.value !== "graph") ||
        (component.present && component.value !== undefined && typeof component.value !== "string")
      )
        routeFault("A generated source-use row lost its checked identity");

      return Object.freeze({
        reference: use,
        id: id.value,
        kind: kind.value,
        component:
          component.present && typeof component.value === "string" ? component.value : undefined,
      });
    }),
  );
}

function observeSourceDescriptor(
  descriptor: ComponentResumeDescriptor,
): SourceDescriptorObservation {
  const componentId = ownSourceField(descriptor, "componentId");
  const resume = ownSourceField(descriptor, "resume");
  const sourceUses = ownSourceField(descriptor, "sourceUses");
  const prepare = ownSourceField(descriptor, "prepare");
  const prepareStructure = ownSourceField(descriptor, "prepareStructure");

  if (
    !componentId.present ||
    typeof componentId.value !== "string" ||
    !componentId.value ||
    !resume.present ||
    typeof resume.value !== "function" ||
    (prepare.present && prepare.value !== undefined && typeof prepare.value !== "function") ||
    (prepareStructure.present &&
      prepareStructure.value !== undefined &&
      typeof prepareStructure.value !== "function")
  )
    routeFault("A generated source descriptor lost its compiled callable identity");

  return Object.freeze({
    reference: descriptor,
    componentId: componentId.value,
    resume: resume.value,
    sourceUses: sourceUses.value,
    sourceUsesPresent: sourceUses.present,
    sourceUsesRows: sourceUseObservations(sourceUses.value),
    prepare: prepare.value,
    prepareStructure: prepareStructure.value,
  });
}

function sameSourceUseObservations(
  left: readonly SourceUseObservation[] | undefined,
  right: readonly SourceUseObservation[] | undefined,
): boolean {
  return left === undefined
    ? right === undefined
    : right !== undefined &&
        left.length === right.length &&
        left.every((use, index) => {
          const other = right[index];

          return (
            other !== undefined &&
            use.reference === other.reference &&
            use.id === other.id &&
            use.kind === other.kind &&
            use.component === other.component
          );
        });
}

function sameSourceDescriptor(
  left: SourceDescriptorObservation,
  right: SourceDescriptorObservation,
): boolean {
  return (
    left.componentId === right.componentId &&
    left.resume === right.resume &&
    left.sourceUses === right.sourceUses &&
    left.sourceUsesPresent === right.sourceUsesPresent &&
    left.prepare === right.prepare &&
    left.prepareStructure === right.prepareStructure &&
    sameSourceUseObservations(left.sourceUsesRows, right.sourceUsesRows)
  );
}

interface FilesystemCompositionErrorRoleSnapshot {
  readonly reference: unknown;
  readonly routeNodeId: string;
  readonly moduleId: string;
  readonly componentId: string;
  readonly definition: Function;
  readonly styleCompositionId?: string;
}

interface FilesystemCompositionErrorSelection {
  readonly roles: readonly FilesystemCompositionErrorViewModule[];
  readonly explicit: boolean;
  readonly explicitValue?: unknown;
  readonly snapshots: readonly FilesystemCompositionErrorRoleSnapshot[];
}

function ownDataValue(value: object, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, name);

  if (!descriptor || !("value" in descriptor) || !descriptor.enumerable)
    routeFault(`A filesystem composition ${name} field is not an own data property`);

  return descriptor.value;
}

function selectedFilesystemView(
  input: FilesystemCompositionInput<Function, readonly Function[], Function>,
): "page" | "not-found" {
  const descriptor = Object.getOwnPropertyDescriptor(input, "view");

  if (!descriptor) {
    if ("view" in input) routeFault("The selected filesystem view must be an own data field");
    return "page";
  }

  if (
    !descriptor.enumerable ||
    !("value" in descriptor) ||
    (descriptor.value !== "page" && descriptor.value !== "not-found")
  )
    routeFault("The selected filesystem view is not an exact page or not-found value");

  return descriptor.value;
}

function sameErrorRole(
  left: FilesystemCompositionErrorViewModule,
  right: FilesystemCompositionErrorViewModule,
): boolean {
  return (
    left.routeNodeId === right.routeNodeId &&
    left.moduleId === right.moduleId &&
    left.componentId === right.componentId &&
    left.definition === right.definition &&
    (right.styleCompositionId === undefined || left.styleCompositionId === right.styleCompositionId)
  );
}

function readFilesystemErrorRole(
  value: unknown,
  selectedRouteId: string,
): FilesystemCompositionErrorRoleSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value))
    routeFault("A selected filesystem error role has no data record");

  const routeNodeId = ownDataValue(value, "routeNodeId");
  const moduleId = ownDataValue(value, "moduleId");
  const componentId = ownDataValue(value, "componentId");
  const definition = ownDataValue(value, "definition");
  const styleProperty = Object.getOwnPropertyDescriptor(value, "styleCompositionId");
  const styleCompositionId = styleProperty
    ? "value" in styleProperty &&
      styleProperty.enumerable &&
      typeof styleProperty.value === "string" &&
      styleProperty.value
      ? styleProperty.value
      : undefined
    : undefined;

  if (
    Reflect.ownKeys(value).some(
      (key) =>
        key !== "routeNodeId" &&
        key !== "moduleId" &&
        key !== "componentId" &&
        key !== "definition" &&
        key !== "styleCompositionId",
    ) ||
    (styleProperty !== undefined && styleCompositionId === undefined) ||
    ("styleCompositionId" in value && styleProperty === undefined) ||
    typeof routeNodeId !== "string" ||
    !routeNodeId ||
    typeof moduleId !== "string" ||
    !moduleId ||
    typeof componentId !== "string" ||
    !componentId ||
    typeof definition !== "function" ||
    !routeNodeIsAncestorOrSelf(routeNodeId, selectedRouteId)
  )
    routeFault("A selected filesystem error role has invalid checked identity or style metadata");

  requireDefinition({ moduleId, componentId, definition }, "error view");

  return Object.freeze({
    reference: value,
    routeNodeId,
    moduleId,
    componentId,
    definition,
    ...(styleCompositionId ? { styleCompositionId } : {}),
  });
}

function filesystemCompositionErrors(
  input: FilesystemCompositionInput<Function, readonly Function[], Function>,
): FilesystemCompositionErrorSelection {
  const property = Object.getOwnPropertyDescriptor(input, "errors");
  const explicit = property !== undefined;
  const selectedRouteId = compositionRouteId(input);

  requireIdentity(selectedRouteId, "selected route identity");

  if (!property && "errors" in input)
    routeFault("The checked filesystem error role list must be an own data field");

  if (property && (!("value" in property) || !property.enumerable))
    routeFault("The checked filesystem error role list is not an own data field");

  const explicitValue = property && "value" in property ? property.value : undefined;
  const roleValues: unknown[] = [];

  if (explicit) {
    if (!Array.isArray(explicitValue))
      routeFault("The checked filesystem error roles are not an array");

    const keys = Reflect.ownKeys(explicitValue);

    if (
      keys.length !== explicitValue.length + 1 ||
      keys.some((key) => {
        if (key === "length") return false;
        if (typeof key !== "string") return true;
        const index = Number(key);

        return (
          !Number.isSafeInteger(index) ||
          index < 0 ||
          String(index) !== key ||
          index >= explicitValue.length
        );
      })
    )
      routeFault("The checked filesystem error role array has inherited, sparse or extra entries");

    for (let index = 0; index < explicitValue.length; index++) {
      const entry = Object.getOwnPropertyDescriptor(explicitValue, String(index));

      if (!entry || !("value" in entry) || !entry.enumerable)
        routeFault("A checked filesystem error role entry is not an own data field");

      roleValues.push(entry.value);
    }
  }

  const snapshots = roleValues.map((value) => readFilesystemErrorRole(value, selectedRouteId));
  const byRoute = new Map<string, FilesystemCompositionErrorRoleSnapshot>();

  for (const snapshot of snapshots) {
    const previous = byRoute.get(snapshot.routeNodeId);

    if (previous) routeFault("The checked filesystem error roles repeat a declaring route node");

    if (byRoute.size) {
      const last = [...byRoute.values()].at(-1)!;

      if (
        last.routeNodeId === snapshot.routeNodeId ||
        !routeNodeIsAncestorOrSelf(last.routeNodeId, snapshot.routeNodeId)
      )
        routeFault("The checked filesystem error roles are not in root-to-leaf order");
    }

    byRoute.set(snapshot.routeNodeId, snapshot);
  }

  const attachedRoles = [
    ...input.layouts.flatMap((layout) =>
      layout.error
        ? [
            readFilesystemErrorRole(
              {
                routeNodeId: layout.routeNodeId,
                moduleId: layout.error.moduleId,
                componentId: layout.error.componentId,
                definition: layout.error.definition,
              },
              selectedRouteId,
            ),
          ]
        : [],
    ),
    ...(input.page.error
      ? [
          readFilesystemErrorRole(
            {
              routeNodeId: input.page.routeNodeId,
              moduleId: input.page.error.moduleId,
              componentId: input.page.error.componentId,
              definition: input.page.error.definition,
            },
            selectedRouteId,
          ),
        ]
      : []),
  ];

  if (explicit) {
    for (const attached of attachedRoles) {
      const checked = byRoute.get(attached.routeNodeId);

      if (!checked || !sameErrorRole(checked, attached))
        routeFault("An attached route error differs from its checked declared role");
    }
  } else {
    for (const attached of attachedRoles) {
      const previous = byRoute.get(attached.routeNodeId);

      if (previous && !sameErrorRole(previous, attached))
        routeFault("Attached route errors disagree on their checked declaration");

      byRoute.set(attached.routeNodeId, previous ?? attached);
    }
  }

  const roles = Object.freeze(
    [...byRoute.values()].map((snapshot) =>
      Object.freeze({
        routeNodeId: snapshot.routeNodeId,
        moduleId: snapshot.moduleId,
        componentId: snapshot.componentId,
        definition: snapshot.definition,
        ...(snapshot.styleCompositionId ? { styleCompositionId: snapshot.styleCompositionId } : {}),
      }),
    ),
  );

  return Object.freeze({ roles, explicit, explicitValue, snapshots: Object.freeze(snapshots) });
}

function routeFailureForComposition(
  input: FilesystemCompositionInput<Function, readonly Function[], Function>,
): { readonly producingRouteId: string; readonly cause: unknown } | undefined {
  const property = Object.getOwnPropertyDescriptor(input, "routeFailure");

  if (!property) {
    if ("routeFailure" in input)
      routeFault("The failed route-loader outcome must be an own data field");

    return undefined;
  }

  if (!("value" in property) || !property.enumerable)
    routeFault("The failed route-loader outcome is not an own data field");

  const value = property.value;

  if (!value || typeof value !== "object" || Array.isArray(value))
    routeFault("The failed route-loader outcome has no data record");

  const producingRouteId = ownDataValue(value, "producingRouteId");
  const cause = ownDataValue(value, "cause");

  if (
    Reflect.ownKeys(value).length !== 2 ||
    typeof producingRouteId !== "string" ||
    !producingRouteId ||
    !routeNodeIsAncestorOrSelf(producingRouteId, compositionRouteId(input))
  )
    routeFault("The failed route-loader outcome has another route identity");

  return Object.freeze({ producingRouteId, cause });
}

function errorRoleDataForRole(
  values: readonly MatchedRouteLoadValueV1[],
  roleRouteNodeId: string,
  selectedRouteNodeId: string,
): ReadonlyMap<string, unknown> {
  return routeDataForRole(values, roleRouteNodeId, selectedRouteNodeId);
}

function filesystemErrorBoundarySlot() {
  return "filesystem-error";
}

function nearestFilesystemErrorRole(
  roles: readonly FilesystemCompositionErrorViewModule[],
  producingRouteId: string,
): FilesystemCompositionErrorViewModule | undefined {
  let selected: FilesystemCompositionErrorViewModule | undefined;

  for (const role of roles)
    if (routeNodeIsAncestorOrSelf(role.routeNodeId, producingRouteId)) selected = role;

  return selected;
}

function isNonAuthoredFilesystemFailure(error: unknown): boolean {
  return (
    filesystemServerAuthoredFailureOutcome(error) !== undefined ||
    (error instanceof RenderFault &&
      ([
        "cancelled",
        "resume-route",
        "resume-closure",
        "server-error",
        "server-loading-superseded",
      ].includes(error.kind) ||
        error.kind.startsWith("server-progressive")))
  );
}

function sourcePopulationGuard(
  session: ServerRenderSession,
  input: FilesystemCompositionInput<Function, readonly Function[], Function>,
  errors: FilesystemCompositionErrorSelection,
): (() => FilesystemSourcePopulationCheck) | undefined {
  const modules = input.sourceModules;

  if (modules === undefined) return undefined;
  if (!Array.isArray(modules)) routeFault("The selected SERVER source origins are not an array");
  const selectors = modules.map((module) => {
    if (
      !module ||
      typeof module.moduleId !== "string" ||
      !module.moduleId ||
      typeof module.descriptorExport !== "string" ||
      !module.descriptorExport ||
      !Array.isArray(module.componentIds) ||
      !Array.isArray(module.namespaces) ||
      module.componentIds.some((id: unknown) => typeof id !== "string" || !id) ||
      new Set(module.componentIds).size !== module.componentIds.length ||
      module.namespaces.some(
        (namespace: unknown) => namespace === null || typeof namespace !== "object",
      )
    )
      routeFault("A SERVER descriptor origin lost its original selector or namespace");

    return Object.freeze({
      reference: module,
      moduleId: module.moduleId,
      descriptorExport: module.descriptorExport,
      componentIds: module.componentIds,
      ids: Object.freeze(module.componentIds.slice()),
      namespaces: module.namespaces,
      roots: Object.freeze(module.namespaces.slice()),
    });
  });

  if (new Set(selectors.map((module) => module.moduleId)).size !== selectors.length)
    routeFault("The SERVER source origins repeat a module identity");

  const retained = new Map<string, SourceModuleObservation>();
  let descriptorsById = new Map<
    string,
    { readonly moduleId: string; readonly row: SourceDescriptorObservation }
  >();
  const descriptorFor = (moduleId: string, definition: Function): SourceDescriptorObservation => {
    const actual = observeSourceDescriptor(componentResumeDescriptor(definition));
    const selected = descriptorsById.get(actual.componentId);

    if (!selected || selected.moduleId !== moduleId || !sameSourceDescriptor(selected.row, actual))
      routeFault("An actual filesystem role differs from its checked SERVER descriptor");

    return actual;
  };
  const roleDefinitions: { readonly moduleId: string; readonly definition: Function }[] = [
    { moduleId: input.application.moduleId, definition: input.application.definition },
    ...input.layouts.flatMap((layout) => [
      { moduleId: layout.moduleId, definition: layout.definition },
      ...(layout.loading && typeof layout.loading.definition === "function"
        ? [{ moduleId: layout.loading.moduleId, definition: layout.loading.definition }]
        : []),
      ...(layout.error && typeof layout.error.definition === "function"
        ? [{ moduleId: layout.error.moduleId, definition: layout.error.definition }]
        : []),
    ]),
    { moduleId: input.page.moduleId, definition: input.page.definition },
    ...(input.page.loading && typeof input.page.loading.definition === "function"
      ? [{ moduleId: input.page.loading.moduleId, definition: input.page.loading.definition }]
      : []),
    ...(input.page.error && typeof input.page.error.definition === "function"
      ? [{ moduleId: input.page.error.moduleId, definition: input.page.error.definition }]
      : []),
    ...errors.roles.map((error) => ({
      moduleId: error.moduleId,
      definition: error.definition as Function,
    })),
  ];
  const verifyErrorRoles = (): void => {
    const property = Object.getOwnPropertyDescriptor(input, "errors");

    if ((property !== undefined) !== errors.explicit)
      routeFault("The checked filesystem error field changed after render entry");

    if (!errors.explicit) return;

    if (
      !property ||
      !("value" in property) ||
      property.value !== errors.explicitValue ||
      !Array.isArray(property.value)
    )
      routeFault("The checked filesystem error role array changed after render entry");

    const current = property.value.map((value) =>
      readFilesystemErrorRole(value, compositionRouteId(input)),
    );

    if (
      current.length !== errors.snapshots.length ||
      !current.every((role, index) => {
        const expected = errors.snapshots[index];

        return expected !== undefined && sameErrorRole(role, expected);
      })
    )
      routeFault("The checked filesystem error role population changed after render entry");
  };
  const verifySelectors = (): void => {
    verifyErrorRoles();

    if (input.sourceModules !== modules || modules.length !== selectors.length)
      routeFault("The SERVER source origin population changed after render entry");

    for (const [index, expected] of selectors.entries()) {
      const current = modules[index];

      if (
        current !== expected.reference ||
        current.moduleId !== expected.moduleId ||
        current.descriptorExport !== expected.descriptorExport ||
        current.componentIds !== expected.componentIds ||
        current.namespaces !== expected.namespaces ||
        current.componentIds.length !== expected.ids.length ||
        current.namespaces.length !== expected.roots.length ||
        !current.componentIds.every(
          (id: unknown, position: number) => id === expected.ids[position],
        ) ||
        !current.namespaces.every(
          (namespace: unknown, position: number) => namespace === expected.roots[position],
        )
      )
        routeFault("A SERVER source selector changed after render entry");
    }
  };
  const collectSources = () => {
    verifySelectors();
    const imports = readPhysicalServerModuleImports(session.owner);

    if (imports === undefined)
      routeFault("The source guard has no original physical server import owner");

    const namespaces = [...new Set(selectors.flatMap((module) => module.roots))];

    for (const record of imports) {
      if (record.state !== "fulfilled") continue;
      const namespace = record.namespace;

      if (namespace === null || typeof namespace !== "object")
        routeFault("An original physical module import has no fulfilled namespace");

      if (!namespaces.includes(namespace)) namespaces.push(namespace);
    }

    const properties: {
      readonly namespace: object;
      readonly name: string;
      readonly present: boolean;
      readonly value: unknown;
    }[] = [];
    const nextDescriptors = new Map<
      string,
      { readonly moduleId: string; readonly row: SourceDescriptorObservation }
    >();

    for (const module of selectors) {
      let descriptors: readonly ComponentResumeDescriptor[] | undefined;

      for (const namespace of namespaces) {
        const property = ownSourceField(namespace, module.descriptorExport);

        properties.push(Object.freeze({ namespace, name: module.descriptorExport, ...property }));
        if (!property.present) continue;

        if (!Array.isArray(property.value))
          routeFault("A live SERVER descriptor alias is not its original array");

        if (descriptors !== undefined && descriptors !== property.value)
          routeFault("Actual module namespaces disagree on an original descriptor array");

        descriptors = property.value;
      }

      if (descriptors === undefined) continue;

      if (descriptors.length !== module.ids.length)
        routeFault("A SERVER descriptor alias lost its complete paired component population");

      const rows = descriptors.map((descriptor, index) => {
        if (
          descriptor === null ||
          typeof descriptor !== "object" ||
          Object.prototype.hasOwnProperty.call(descriptor, "definition") ||
          Object.prototype.hasOwnProperty.call(descriptor, "prepare") ||
          Object.prototype.hasOwnProperty.call(descriptor, "prepareStructure")
        )
          routeFault("A SERVER descriptor contains an invalid or receiver-only field");

        const row = observeSourceDescriptor(descriptor);

        if (row.componentId !== module.ids[index] || nextDescriptors.has(row.componentId))
          routeFault(
            "A SERVER descriptor alias differs from its original paired component population",
          );

        nextDescriptors.set(row.componentId, { moduleId: module.moduleId, row });
        return row;
      });
      const previous = retained.get(module.moduleId);

      if (previous) {
        if (
          previous.descriptors !== descriptors ||
          previous.rows.length !== rows.length ||
          !rows.every(
            (row, index) =>
              row.reference === previous.rows[index]?.reference &&
              sameSourceDescriptor(row, previous.rows[index]!),
          )
        )
          routeFault("An original loaded SERVER descriptor changed after its first source capture");
      } else
        retained.set(
          module.moduleId,
          Object.freeze({ moduleId: module.moduleId, descriptors, rows: Object.freeze(rows) }),
        );
    }

    for (const original of retained.values())
      if (!nextDescriptors.has(original.rows[0]?.componentId ?? "") && original.rows.length)
        routeFault("A previously loaded original SERVER descriptor namespace disappeared");

    descriptorsById = nextDescriptors;
    for (const role of roleDefinitions) descriptorFor(role.moduleId, role.definition);
    const importObservations: readonly SourceImportObservation[] = Object.freeze(
      imports.map((record) =>
        Object.freeze({
          original: record.original,
          state: record.state,
          namespacePresent: Object.prototype.hasOwnProperty.call(record, "namespace"),
          namespace: record.namespace,
          failure: record.failure,
          failureReason: record.failure?.reason,
        }),
      ),
    );

    return Object.freeze({ imports: importObservations, properties: Object.freeze(properties) });
  };
  const sameImports = (
    left: readonly SourceImportObservation[],
    right: readonly SourceImportObservation[],
  ): boolean =>
    left.length === right.length &&
    left.every((record, index) => {
      const other = right[index];

      return (
        other !== undefined &&
        record.original === other.original &&
        record.state === other.state &&
        record.namespacePresent === other.namespacePresent &&
        record.namespace === other.namespace &&
        record.failure === other.failure &&
        Object.is(record.failureReason, other.failureReason)
      );
    });

  collectSources();
  const observeOwners = (): readonly SourceOwnerObservation[] => {
    const owners: SourceOwnerObservation[] = [];
    const pending = [session.owner];
    const seen = new Set<Owner>();

    while (pending.length) {
      const owner = pending.pop()!;

      if (seen.has(owner)) routeFault("The active render Owner tree repeats a source owner");
      seen.add(owner);
      owner.assertActive();
      const actual = readActualComponentSourceUses(owner);
      let definition: Function | undefined;
      let descriptor: SourceDescriptorObservation | undefined;

      if (actual) {
        definition = actual.definition;
        descriptor = observeSourceDescriptor(componentResumeDescriptor(actual.definition));

        if (!descriptor.sourceUsesPresent || descriptor.sourceUses !== actual.sourceUses)
          routeFault("An actual source-bearing Owner lost its original registered use array");

        const selected = descriptorsById.get(descriptor.componentId);

        if (!selected)
          routeFault("An actual source-bearing Owner has no checked SERVER namespace descriptor");

        if (!sameSourceDescriptor(selected.row, descriptor))
          routeFault(
            "An actual source-bearing Owner differs from its original checked SERVER descriptor",
          );
      }

      const children = Object.freeze(owner.children.slice());

      owners.push(
        Object.freeze({
          owner,
          parent: owner.parent,
          children,
          ...(definition ? { definition } : {}),
          ...(descriptor ? { descriptor } : {}),
        }),
      );

      pending.push(...children.slice().reverse());
    }

    return Object.freeze(owners);
  };

  const sameOwners = (
    left: readonly SourceOwnerObservation[],
    right: readonly SourceOwnerObservation[],
  ): boolean =>
    left.length === right.length &&
    left.every((owner, index) => {
      const other = right[index];

      return (
        other !== undefined &&
        owner.owner === other.owner &&
        owner.parent === other.parent &&
        owner.definition === other.definition &&
        (owner.descriptor === undefined
          ? other.descriptor === undefined
          : other.descriptor !== undefined &&
            sameSourceDescriptor(owner.descriptor, other.descriptor)) &&
        owner.children.length === other.children.length &&
        owner.children.every((child, childIndex) => child === other.children[childIndex])
      );
    });

  return () => {
    const sources = collectSources();
    const owners = observeOwners();

    return Object.freeze({
      recheck(): void {
        session.owner.assertActive();
        const current = collectSources();

        if (
          !sameImports(sources.imports, current.imports) ||
          sources.properties.length !== current.properties.length ||
          !sources.properties.every((property, index) => {
            const other = current.properties[index];

            return (
              other !== undefined &&
              property.namespace === other.namespace &&
              property.name === other.name &&
              property.present === other.present &&
              property.value === other.value
            );
          }) ||
          !sameOwners(owners, observeOwners())
        )
          routeFault(
            "The original import namespace or actual Owner source population changed during publication",
          );
      },
    });
  };
}

const ROOT_OUTLET_OCCURRENCE = "filesystem-route:root";

function routeFault(message: string): never {
  throw new RenderFault("resume-route", message);
}

function linkAbortSignal(source: AbortSignal, target: AbortController): () => void {
  const abort = () => {
    if (!target.signal.aborted) target.abort(source.reason);
  };

  if (source.aborted) abort();
  else source.addEventListener("abort", abort, { once: true });

  return () => source.removeEventListener("abort", abort);
}

function requireIdentity(value: string, label: string): void {
  if (!value) routeFault(`A filesystem composition requires ${label}`);
}

function requireClosureBindings(
  input: FilesystemCompositionInput<Function, readonly Function[], Function>,
): ClosedClosureBindingsV1 {
  const descriptor = Object.getOwnPropertyDescriptor(input, "closureBindings");
  const bindings =
    descriptor && "value" in descriptor ? readClosedClosureBindingsV1(descriptor.value) : undefined;

  if (!bindings || bindings.buildIdentity !== input.buildIdentity)
    routeFault("A filesystem composition requires the admitted closure pair for its checked build");

  return bindings;
}

function requireDefinition(
  module: {
    readonly moduleId: string;
    readonly componentId: string;
    readonly definition: Function;
  },
  label: string,
): void {
  requireIdentity(module.moduleId, `${label} module identity`);
  requireIdentity(module.componentId, `${label} component identity`);

  if (
    componentResumeDescriptor(module.definition as Component<unknown>).componentId !==
    module.componentId
  )
    routeFault(`The checked ${label} identity does not match its compiled component`);
}

function requireRouteModule(
  module: FilesystemCompositionRoleMetadata,
  label: string,
  allowLoading = false,
  allowError = false,
): void {
  requireIdentity(module.routeNodeId, `${label} route-node identity`);
  requireDefinition(module, label);

  if (module.error && !allowError)
    routeFault(
      `The selected ${label} has an error boundary that this compositor cannot restore yet`,
    );

  if (module.loading && !allowLoading)
    routeFault(
      `The selected ${label} has a loading boundary that this compositor cannot restore yet`,
    );
}

function renderLoadingView(
  owner: Owner,
  view: FilesystemCompositionViewModule,
): Rendered | Promise<Rendered> {
  requireIdentity(view.moduleId, "loading module identity");
  requireIdentity(view.componentId, "loading component identity");

  if (
    componentResumeDescriptor(view.definition as Component<unknown>).componentId !==
    view.componentId
  )
    routeFault("The selected loading identity does not match its compiled component");

  const instance = instantiateComponent(
    owner,
    prepareComponent(view.definition as Component<unknown>, {} as CallerProps<unknown>),
  );

  return instance.output;
}

function renderErrorView(
  owner: Owner,
  view: FilesystemCompositionViewModule | undefined,
  inputs: RouteInputs,
  routeData: ReadonlyMap<string, unknown>,
  readError: () => unknown,
): Rendered {
  if (!view) routeFault("A selected filesystem error view is missing");

  requireIdentity(view.moduleId, "error module identity");
  requireIdentity(view.componentId, "error component identity");

  if (
    componentResumeDescriptor(view.definition as Component<unknown>).componentId !==
    view.componentId
  )
    routeFault("The selected error identity does not match its compiled component");

  const implicitInputs = new Map<string, unknown>();

  implicitInputs.set("params", inputs.params);
  implicitInputs.set("queryParams", inputs.queryParams);

  if (hasFrameworkPageInput(view.definition as Component<unknown>, "routeData"))
    implicitInputs.set("routeData", routeData);

  const instance = instantiateComponent(
    owner,
    prepareComponent(
      view.definition as Component<unknown>,
      { error: readError() } as CallerProps<unknown>,
      implicitInputs,
    ),
  );

  if (instance.output instanceof Promise) {
    void instance.output.catch(() => undefined);

    throw new RenderFault(
      "route-async",
      "Filesystem error views cannot be async without an enclosing boundary",
    );
  }

  return instance.output;
}

function preparePage(
  module: {
    readonly definition: Function;
    readonly props: (
      inputs: RouteInputs,
      staticInputs?: Readonly<Record<string, unknown>>,
    ) => unknown;
  },
  inputs: RouteInputs,
  routeData: ReadonlyMap<string, unknown>,
  staticFrame?: FilesystemStaticCompositionFrameV1,
): PreparedComponent {
  const implicitInputs = new Map<string, unknown>();

  if (staticFrame) implicitInputs.set("params", staticFrame.staticResumeBinding.params);
  else {
    implicitInputs.set("params", inputs.params);
    implicitInputs.set("queryParams", inputs.queryParams);
  }

  if (routeData.size && hasFrameworkPageInput(module.definition, "routeData"))
    implicitInputs.set("routeData", routeData);

  return prepareComponent(
    module.definition as Component<unknown>,
    module.props(inputs, staticFrame?.inputs) as CallerProps<unknown>,
    implicitInputs,
  );
}

function compositionRouteId(
  input: FilesystemCompositionInput<Function, readonly Function[], Function>,
): string {
  return input.staticFrame ? input.staticFrame.staticResumeBinding.routeId : input.request.routeId;
}

function prepareLayout(
  module: { readonly definition: Function; readonly props: (inputs: RouteInputs) => unknown },
  inputs: RouteInputs,
  routeData: ReadonlyMap<string, unknown>,
): PreparedComponent {
  const props = { ...(module.props(inputs) as object), children: null };
  const implicitInputs = new Map<string, unknown>();

  for (const name of ["params", "queryParams"] as const) {
    if (hasFrameworkPageInput(module.definition, name))
      implicitInputs.set(name, name === "params" ? inputs.params : inputs.queryParams);
  }

  if (routeData.size && hasFrameworkPageInput(module.definition, "routeData"))
    implicitInputs.set("routeData", routeData);

  return prepareComponent(module.definition as Component<unknown>, props, implicitInputs);
}

function withChildren(prepared: PreparedComponent, children: Rendered): PreparedComponent {
  const entries = prepared.entries.map(([name, value]) =>
    Object.freeze([name, name === "children" ? children : value] as const),
  );

  return {
    definition: prepared.definition,
    entries: Object.freeze(entries),
    schema: prepared.schema,
  };
}

function instantiate(owner: Owner, prepared: PreparedComponent, label: string): Rendered {
  const instance = instantiateComponent(owner, prepared);

  if (instance.output instanceof Promise) {
    void instance.output.catch(() => undefined);

    throw new RenderFault("server-async", `The selected ${label} requires a server async boundary`);
  }

  return instance.output;
}

/** @internal Compose the already-selected synchronous route under its real server owners. */
function assertStaticCompositionFrame(
  input: FilesystemCompositionInput<Function, readonly Function[], Function>,
  session: ServerRenderSession,
): void {
  const frame = input.staticFrame;

  if (!frame) return;

  const plan = frame.plan;
  const binding = frame.staticResumeBinding;
  const expectedPathname =
    binding.mountPath === "/"
      ? plan.logicalPathname
      : plan.logicalPathname === "/"
        ? binding.mountPath
        : `${binding.mountPath}${plan.logicalPathname}`;

  if (
    plan.version !== 1 ||
    plan.buildIdentity !== input.buildIdentity ||
    plan.renderIdentity !== input.renderIdentity ||
    plan.routeId !== binding.routeId ||
    !plan.logicalPathname.startsWith("/") ||
    plan.logicalPathname.startsWith("//") ||
    plan.logicalPathname.includes("?") ||
    plan.logicalPathname.includes("#") ||
    binding.version !== 1 ||
    !/^[a-f0-9]{64}$/u.test(binding.variantId) ||
    !binding.routeId ||
    !binding.pathname.startsWith("/") ||
    binding.pathname.startsWith("//") ||
    binding.pathname.includes("?") ||
    binding.pathname.includes("#") ||
    binding.pathname !== expectedPathname ||
    !binding.mountPath.startsWith("/") ||
    binding.mountPath.startsWith("//") ||
    binding.mountPath.includes("?") ||
    binding.mountPath.includes("#") ||
    (binding.data !== "none" && binding.data !== "associated") ||
    (binding.data === "none" && binding.scope !== null) ||
    (binding.data === "associated" &&
      (!binding.scope ||
        !binding.scope.applicationId ||
        !binding.scope.publicationId ||
        !binding.scope.partitionId)) ||
    binding.params === null ||
    typeof binding.params !== "object" ||
    Array.isArray(binding.params) ||
    frame.inputs === null ||
    typeof frame.inputs !== "object" ||
    Array.isArray(frame.inputs) ||
    plan.projection.producer !== "ssg" ||
    plan.projection.delivery !== "complete" ||
    !(
      (plan.projection.activation === "none" &&
        plan.projection.hydrationMismatch === "client-remount") ||
      (plan.projection.activation === "hydrate" && plan.projection.hydrationMismatch === "fatal")
    )
  )
    routeFault("The static composition frame differs from its checked variant inputs");

  const roles = plan.composition;

  if (
    roles.application.moduleId !== input.application.moduleId ||
    roles.application.componentId !== input.application.componentId ||
    roles.layouts.length !== input.layouts.length ||
    roles.layouts.some((role, index) => {
      const actual = input.layouts[index];

      return (
        !actual ||
        role.moduleId !== actual.moduleId ||
        role.componentId !== actual.componentId ||
        role.routeNodeId !== actual.routeNodeId
      );
    }) ||
    roles.page.moduleId !== input.page.moduleId ||
    roles.page.componentId !== input.page.componentId ||
    roles.page.routeNodeId !== input.page.routeNodeId ||
    roles.styleCompositionId !== input.styleCompositionId
  )
    routeFault(
      "The static composition roles differ from the checked application, layouts, page, or styles",
    );

  const loadingRole = roles.loading;
  const loadingOwner = [...input.layouts, input.page].find(
    (module) =>
      module.loading?.moduleId === loadingRole?.moduleId &&
      module.loading?.componentId === loadingRole?.componentId,
  );

  if (
    (loadingRole === undefined) !==
      ![...input.layouts, input.page].some((module) => module.loading !== undefined) ||
    (loadingRole !== undefined &&
      (!loadingOwner || loadingOwner.routeNodeId !== loadingRole.routeNodeId))
  )
    routeFault("The static loading role differs from its checked route composition");

  const reservation = physicalNativeExecutionForOwner(session.owner);

  if (!reservation) routeFault("The static execution has no actual Host Owner reservation");

  assertServerExecutionOwner(frame.executionContext, reservation, session.owner);
}

export function renderFilesystemComposition<
  ApplicationDefinition extends Function,
  const LayoutDefinitions extends readonly Function[],
  PageDefinition extends Function,
>(
  session: ServerRenderSession,
  input: FilesystemCompositionInput<ApplicationDefinition, LayoutDefinitions, PageDefinition>,
): FilesystemCompositionResult {
  session.owner.assertActive();
  const view = selectedFilesystemView(input);

  assertStaticCompositionFrame(input, session);
  const errorSelection = filesystemCompositionErrors(input);
  const routeFailure = routeFailureForComposition(input);
  const prepareSourcePopulationCheck = sourcePopulationGuard(session, input, errorSelection);

  if (session.owner.context.target !== "server")
    routeFault("A filesystem composition requires a server render session");

  requireIdentity(input.buildIdentity, "build identity");
  requireIdentity(input.renderIdentity, "render identity");
  const selectedRouteId = compositionRouteId(input);

  requireIdentity(selectedRouteId, "selected route identity");
  const closureBindings = requireClosureBindings(input);

  requireDefinition(input.application, "application");
  requireRouteModule(input.page, "page", true, true);

  if (input.page.routeNodeId !== selectedRouteId)
    routeFault("The selected Page does not belong to the request route");

  const routeNodeIds = new Set<string>();

  let previousRouteNodeId: string | undefined;

  for (const [index, layout] of input.layouts.entries()) {
    requireRouteModule(layout, `layout ${index}`, true, true);

    if (routeNodeIds.has(layout.routeNodeId))
      routeFault("A matched route repeats a filesystem node");

    if (previousRouteNodeId && !routeNodeIsAncestorOrSelf(previousRouteNodeId, layout.routeNodeId))
      routeFault("Matched filesystem layouts are not in root-to-leaf route order");

    routeNodeIds.add(layout.routeNodeId);
    previousRouteNodeId = layout.routeNodeId;
  }

  if (
    previousRouteNodeId &&
    !routeNodeIsAncestorOrSelf(previousRouteNodeId, input.page.routeNodeId)
  )
    routeFault("The selected Page is not below its matched filesystem layouts");

  if (input.staticFrame && (view !== "page" || routeFailure))
    routeFault("Static composition cannot select a not-found view or loader failure");

  const routeFailureErrorRole = routeFailure
    ? nearestFilesystemErrorRole(errorSelection.roles, routeFailure.producingRouteId)
    : undefined;

  if (routeFailure) {
    if (input.requestSignal.aborted)
      throw (
        input.requestSignal.reason ??
        new RenderFault("cancelled", "The server request was cancelled")
      );

    if (!routeNodeIsAncestorOrSelf(routeFailure.producingRouteId, input.page.routeNodeId))
      routeFault("The failed loader route is outside the selected route ancestry");

    const completedRouteData = routeDataForRole(
      input.routeLoadValues,
      input.page.routeNodeId,
      input.page.routeNodeId,
    );

    if (
      [...completedRouteData.keys()].some((routeId) =>
        routeNodeIsAncestorOrSelf(routeFailure.producingRouteId, routeId),
      )
    )
      routeFault("A failed loader outcome includes a successful result at or after its route");

    if (input.requestSignal.aborted)
      throw (
        input.requestSignal.reason ??
        new RenderFault("cancelled", "The server request was cancelled")
      );
  }

  if (routeFailure && !routeFailureErrorRole) return { kind: "failure", error: routeFailure.cause };

  const compositionLayouts = routeFailureErrorRole
    ? input.layouts.filter(
        (layout) =>
          layout.routeNodeId !== routeFailureErrorRole.routeNodeId &&
          routeNodeIsAncestorOrSelf(layout.routeNodeId, routeFailureErrorRole.routeNodeId),
      )
    : [...input.layouts];

  const routeHostOwner = new Owner(session.owner.context, session.owner, "route-host");

  try {
    const routeSignal = new AbortController();
    const unlinkRequestSignal = linkAbortSignal(input.requestSignal, routeSignal);
    const unlinkOwnerSignal = linkAbortSignal(routeHostOwner.signal, routeSignal);

    routeHostOwner.onRelease(() => {
      unlinkRequestSignal();
      unlinkOwnerSignal();
    });

    const assertRequestActive = () => {
      if (input.requestSignal.aborted)
        throw (
          input.requestSignal.reason ??
          new RenderFault("cancelled", "The server request was cancelled")
        );

      routeHostOwner.assertActive();
    };

    assertRequestActive();
    const rootChildren: Rendered[] = [];
    const rootKey = resumeNodeKey(routeHostOwner, ROOT_OUTLET_OCCURRENCE);
    const routeOutlet = serverChild(routeHostOwner, () => rootChildren, ROOT_OUTLET_OCCURRENCE);
    let queryOwners: readonly Owner[] = [];
    const query = createQueryParams(
      input.staticFrame === undefined ? input.request.querySearch : undefined,
      routeSignal.signal,
      () => queryOwners.some((owner) => owner.state === "cleaning"),
    );
    const routeInputs: RouteInputs = {
      params: input.staticFrame
        ? input.staticFrame.staticResumeBinding.params
        : input.request.params,
      queryParams: query.read,
      signal: routeSignal.signal,
    };
    const preparedLayouts = compositionLayouts.map((module) => {
      assertRequestActive();
      const routeData = routeDataForRole(
        input.routeLoadValues,
        module.routeNodeId,
        input.page.routeNodeId,
      );
      const prepared = prepareLayout(module, routeInputs, routeData);

      assertRequestActive();
      return prepared;
    });

    assertRequestActive();
    const pageRouteData = routeDataForRole(
      input.routeLoadValues,
      input.page.routeNodeId,
      input.page.routeNodeId,
    );
    const preparedPage = preparePage(input.page, routeInputs, pageRouteData, input.staticFrame);

    assertRequestActive();
    const layoutOwners: Owner[] = [];
    const layoutComponentOwners: (Owner | undefined)[] = [];
    const layoutErrorOwners: (Owner | undefined)[] = [];
    const layoutOutletState: { readonly key: string; readonly occurrence: string }[] = [];
    const childOutletIds = new Map<string, string>();
    let layoutSelectedSyncError = false;

    type ErrorBoundaryRecord = {
      readonly role: FilesystemCompositionErrorViewModule;
      readonly roleOwner: Owner;
      readonly result: FilesystemServerErrorBoundaryResult;
      readonly stage: "layout" | "page" | "loader";
      readonly layoutIndex?: number;
    };
    const progressiveController = serverProgressiveControllerFor(session.owner);
    const processedErrorRoles = new Set<string>();
    const errorBoundaryRecords: ErrorBoundaryRecord[] = [];
    let selectedErrorRecord: ErrorBoundaryRecord | undefined;
    const errorRolesForStage = (routeNodeId: string): FilesystemCompositionErrorViewModule[] =>
      errorSelection.roles.filter(
        (role) =>
          !processedErrorRoles.has(role.routeNodeId) &&
          routeNodeIsAncestorOrSelf(role.routeNodeId, routeNodeId),
      );
    const renderErrorBoundaryChain = (
      anchor: Owner,
      roles: readonly FilesystemCompositionErrorViewModule[],
      stage: "layout" | "page" | "loader",
      content: (owner: Owner) => Rendered,
      layoutIndex?: number,
    ): { readonly output: Rendered; readonly outerBoundaryOwner?: Owner } => {
      if (!roles.length) return { output: content(anchor) };

      let outerBoundaryOwner: Owner | undefined;
      const renderRole = (index: number, roleOwner: Owner): Rendered => {
        const role = roles[index]!;
        const roleData = errorRoleDataForRole(
          input.routeLoadValues,
          role.routeNodeId,
          input.page.routeNodeId,
        );
        const result = filesystemServerErrorBoundary(
          roleOwner,
          filesystemErrorBoundarySlot(),
          (viewOwner, readError) =>
            renderErrorView(viewOwner, role, routeInputs, roleData, readError),
          (contentOwner) => {
            assertRequestActive();

            if (routeFailure && routeFailureErrorRole?.routeNodeId === role.routeNodeId)
              throw routeFailure.cause;

            if (index + 1 < roles.length) return renderRole(index + 1, contentOwner);

            return content(contentOwner);
          },
        );

        errorBoundaryRecords.push({
          role,
          roleOwner,
          result,
          stage,
          ...(layoutIndex !== undefined ? { layoutIndex } : {}),
        });
        if (index === 0) outerBoundaryOwner = result.boundaryOwner;

        return result.output;
      };

      const output = renderRole(0, anchor);

      for (const role of roles) processedErrorRoles.add(role.routeNodeId);

      return { output, ...(outerBoundaryOwner ? { outerBoundaryOwner } : {}) };
    };
    const selectedErrorBoundary = (): ErrorBoundaryRecord | undefined => {
      const selected = progressiveController
        .registeredErrorBoundaries()
        .filter((registration) => registration.state().kind === "error");

      if (selected.length > 1)
        routeFault("A filesystem route selected more than one terminal error view");

      const ownerId = selected[0]?.descriptor.ownerId;

      return ownerId
        ? errorBoundaryRecords.find((record) => record.result.boundaryOwner.identity === ownerId)
        : undefined;
    };
    const truncateAtSelectedLayoutError = (record: ErrorBoundaryRecord): void => {
      const declaringRouteNodeId = record.role.routeNodeId;
      const firstDroppedLayout = compositionLayouts.findIndex(
        (layout) =>
          layout.routeNodeId === declaringRouteNodeId ||
          !routeNodeIsAncestorOrSelf(layout.routeNodeId, declaringRouteNodeId),
      );
      const retainedLayoutCount =
        firstDroppedLayout < 0 ? compositionLayouts.length : firstDroppedLayout;

      if (retainedLayoutCount > layoutOwners.length)
        routeFault("A selected filesystem error has no captured route layout prefix");

      layoutOwners.splice(retainedLayoutCount);
      layoutComponentOwners.splice(retainedLayoutCount);
      layoutErrorOwners.splice(retainedLayoutCount);
      layoutOutletState.splice(retainedLayoutCount);

      for (
        let childIndex = retainedLayoutCount;
        childIndex < compositionLayouts.length;
        childIndex++
      )
        childOutletIds.delete(compositionLayouts[childIndex]!.routeNodeId);

      compositionLayouts.splice(retainedLayoutCount);
      layoutSelectedSyncError = true;
      selectedErrorRecord = record;
    };
    let parentOwner = routeHostOwner;
    let parentChildren = rootChildren;

    for (const [index, module] of compositionLayouts.entries()) {
      const roleOwner = new Owner(session.owner.context, parentOwner, `route-layout:${index}`);

      roleOwner.deferStructural = true;
      const occurrence = `filesystem-route:layout-child:${module.routeNodeId}`;
      const children: Rendered[] = [];
      const outletStateStart = layoutOutletState.length;
      let componentOwner: Owner | undefined;
      let errorOwner: Owner | undefined;
      const renderLayout = (actualOwner: Owner): Rendered | Promise<Rendered> => {
        componentOwner = actualOwner;
        actualOwner.deferStructural = true;
        const key = resumeNodeKey(actualOwner, occurrence);
        const childOutlet = serverChild(actualOwner, () => children, occurrence);

        childOutletIds.set(module.routeNodeId, key);
        layoutOutletState.push({ key, occurrence });

        const prepared = withChildren(preparedLayouts[index]!, childOutlet);

        return module.loading
          ? instantiateComponent(actualOwner, prepared).output
          : instantiate(actualOwner, prepared, `layout ${index}`);
      };
      const renderLayoutContent = (contentOwner: Owner): Rendered => {
        const selectedLoading = module.loading;

        if (!selectedLoading) {
          const output = renderLayout(contentOwner);

          if (output instanceof Promise)
            routeFault("A layout without a selected loading view cannot suspend its route body");

          return output;
        }

        const boundary = filesystemServerAsyncBoundary(
          contentOwner,
          "async:filesystem-loading",
          (loadingOwner) => renderLoadingView(loadingOwner, selectedLoading),
          (actualOwner) => renderLayout(actualOwner),
        );

        componentOwner = boundary.contentOwner;

        return boundary.output;
      };
      let layoutOutput: Rendered;
      const stageErrors = errorRolesForStage(module.routeNodeId);

      if (stageErrors.length) {
        const boundaryChain = renderErrorBoundaryChain(
          roleOwner,
          stageErrors,
          "layout",
          renderLayoutContent,
          index,
        );

        errorOwner = boundaryChain.outerBoundaryOwner;
        layoutOutput = boundaryChain.output;
      } else {
        try {
          layoutOutput = renderLayoutContent(roleOwner);
        } catch (error) {
          if (
            input.requestSignal.aborted ||
            isFilesystemServerErrorBoundaryCleanupFault(error) ||
            isNonAuthoredFilesystemFailure(error)
          )
            throw error;

          const selection = progressiveController.selectErrorView(roleOwner, undefined, error);

          if (!selection.view)
            throwFilesystemServerAuthoredFailure(error, selection.reason ?? error);

          const selected = selectedErrorBoundary();

          if (!selected || selected.stage !== "layout")
            routeFault("A selected filesystem error has no declared route role owner");

          truncateAtSelectedLayoutError(selected);
          break;
        }
      }

      if (
        componentOwner &&
        (componentOwner.state === "destroyed" || componentOwner.state === "cleaning")
      ) {
        componentOwner = undefined;
        layoutOutletState.splice(outletStateStart);
        childOutletIds.delete(module.routeNodeId);
      }

      const selectedLayoutError = selectedErrorBoundary();

      if (
        selectedLayoutError?.stage === "layout" &&
        selectedLayoutError.layoutIndex !== undefined &&
        selectedLayoutError.layoutIndex <= index
      ) {
        truncateAtSelectedLayoutError(selectedLayoutError);

        if (selectedLayoutError.layoutIndex === index) {
          parentChildren.push(layoutOutput);
          assertRequestActive();
        }

        break;
      }

      if (!componentOwner) routeFault(`The selected layout ${index} has no actual content Owner`);

      const actualComponentOwner = componentOwner;

      layoutOwners.push(roleOwner);
      layoutComponentOwners.push(actualComponentOwner);
      layoutErrorOwners.push(errorOwner);
      queryOwners = layoutComponentOwners.filter((owner): owner is Owner => owner !== undefined);
      assertRequestActive();
      parentChildren.push(layoutOutput);
      assertRequestActive();

      if (!actualComponentOwner) {
        layoutSelectedSyncError = true;
        break;
      }

      parentOwner = actualComponentOwner;
      parentChildren = children;
    }

    let pageOwner: Owner | undefined;
    let pageComponentOwner: Owner | undefined;
    let pageErrorOwner: Owner | undefined;

    if (routeFailure && !layoutSelectedSyncError) {
      const loaderErrors = errorSelection.roles.filter(
        (role) =>
          !processedErrorRoles.has(role.routeNodeId) &&
          routeNodeIsAncestorOrSelf(role.routeNodeId, routeFailure.producingRouteId),
      );

      if (!loaderErrors.some((role) => role.routeNodeId === routeFailureErrorRole?.routeNodeId))
        routeFault("The selected loader error is outside its remaining checked boundary chain");

      const errorRoleOwner = new Owner(
        session.owner.context,
        parentOwner,
        `route-error:${loaderErrors[0]!.routeNodeId}`,
      );
      const boundaryChain = renderErrorBoundaryChain(errorRoleOwner, loaderErrors, "loader", () => {
        throw routeFailure.cause;
      });

      parentChildren.push(boundaryChain.output);
      const selected = selectedErrorBoundary();

      if (!selected)
        routeFault("The checked loader failure did not select its declared error role");

      truncateAtSelectedLayoutError(selected);
    } else if (!layoutSelectedSyncError) {
      pageOwner = new Owner(
        session.owner.context,
        parentOwner,
        `route-page:${compositionLayouts.length}`,
      );
      assertRequestActive();
      const selectedLoading = input.page.loading;
      const renderPage = (contentOwner: Owner): Rendered => {
        if (!selectedLoading) {
          pageComponentOwner = contentOwner;
          return instantiate(pageComponentOwner, preparedPage, "Page");
        }

        const boundary = filesystemServerAsyncBoundary(
          contentOwner,
          "async:filesystem-loading",
          (loadingOwner) => renderLoadingView(loadingOwner, selectedLoading),
          (actualOwner) => {
            pageComponentOwner = actualOwner;
            return instantiateComponent(actualOwner, preparedPage).output;
          },
        );

        pageComponentOwner = boundary.contentOwner;

        return boundary.output;
      };
      const pageErrors = errorRolesForStage(input.page.routeNodeId);

      if (pageErrors.length) {
        const boundaryChain = renderErrorBoundaryChain(pageOwner, pageErrors, "page", renderPage);

        pageErrorOwner = boundaryChain.outerBoundaryOwner;
        parentChildren.push(boundaryChain.output);
      } else {
        try {
          parentChildren.push(renderPage(pageOwner));
        } catch (error) {
          if (
            input.requestSignal.aborted ||
            isFilesystemServerErrorBoundaryCleanupFault(error) ||
            isNonAuthoredFilesystemFailure(error)
          )
            throw error;

          const selection = progressiveController.selectErrorView(pageOwner, undefined, error);

          if (!selection.view)
            throwFilesystemServerAuthoredFailure(error, selection.reason ?? error);

          const selected = selectedErrorBoundary();

          if (!selected) routeFault("A selected Page error has no declared route role owner");

          if (selected.stage === "layout") truncateAtSelectedLayoutError(selected);
          else if (selected.stage === "page") {
            selectedErrorRecord = selected;
            layoutSelectedSyncError = true;
            pageErrorOwner = selected.result.boundaryOwner;
          } else routeFault("A loader error boundary was selected after Page rendering began");
        }
      }

      if (
        pageComponentOwner &&
        (pageComponentOwner.state === "destroyed" || pageComponentOwner.state === "cleaning")
      )
        pageComponentOwner = undefined;

      const selected = selectedErrorBoundary();

      if (selected?.stage === "layout") truncateAtSelectedLayoutError(selected);
      else if (selected?.stage === "page") {
        selectedErrorRecord = selected;
        layoutSelectedSyncError = true;
        pageErrorOwner = selected.result.boundaryOwner;
      } else if (!pageComponentOwner) routeFault("The selected Page has no actual content Owner");
    }

    const actualPageOwner = pageComponentOwner;

    queryOwners = [
      ...layoutComponentOwners.filter((owner): owner is Owner => owner !== undefined),
      ...(actualPageOwner ? [actualPageOwner] : []),
      ...(!layoutSelectedSyncError && !actualPageOwner && pageOwner ? [pageOwner] : []),
      ...(layoutSelectedSyncError ? [routeHostOwner] : []),
    ];
    assertRequestActive();

    const rootChildRole = selectedErrorRecord
      ? compositionLayouts.length
        ? "layout"
        : "error"
      : compositionLayouts.length
        ? "layout"
        : "page";
    const rootOutlet = {
      id: rootKey,
      ownerId: routeHostOwner.identity,
      occurrence: ROOT_OUTLET_OCCURRENCE,
      key: rootKey,
      childRole: rootChildRole,
    } as const;
    const outletRecords = layoutOutletState.map(({ occurrence, key }, index) => {
      const owner = layoutComponentOwners[index]!;

      return {
        id: key,
        ownerId: owner.identity,
        occurrence,
        key,
        parentOutletId:
          index === 0 ? rootKey : childOutletIds.get(compositionLayouts[index - 1]!.routeNodeId)!,
        childRole:
          index + 1 < layoutOwners.length
            ? ("layout" as const)
            : selectedErrorRecord
              ? ("error" as const)
              : ("page" as const),
      };
    });
    const orderedOutlets = [rootOutlet, ...outletRecords];
    let parentOwnerId = routeHostOwner.identity;
    let routeParentOutletId = rootKey;
    const routeNodes: FilesystemResumeCompositionInput["routeNodes"][number][] = [];
    const instances: FilesystemResumeCompositionInput["instances"][number][] = [];

    for (const [index, module] of compositionLayouts.entries()) {
      if (index >= layoutOwners.length) break;

      const roleOwner = layoutOwners[index]!;
      const owner = layoutComponentOwners[index];
      const errorOwner = layoutErrorOwners[index];
      const childOutletId = owner ? childOutletIds.get(module.routeNodeId) : undefined;

      routeNodes.push({
        role: "layout",
        routeNodeId: module.routeNodeId,
        moduleId: module.moduleId,
        componentId: module.componentId,
        ownerId: roleOwner.identity,
        parentOwnerId,
        ...(owner ? { contentOwnerId: owner.identity } : {}),
        ...(errorOwner ? { errorBoundaryOwnerId: errorOwner.identity } : {}),
        parentOutletId: routeParentOutletId,
        ...(childOutletId ? { childOutletId } : {}),
      });

      if (!owner) {
        if (!errorOwner || !layoutSelectedSyncError)
          routeFault("A route role without content has no actual selected error view");

        break;
      }

      if (!childOutletId) routeFault("A live layout component has no actual child outlet");

      instances.push({
        role: "layout",
        routeNodeId: module.routeNodeId,
        moduleId: module.moduleId,
        componentId: module.componentId,
        ownerId: owner.identity,
        parentOwnerId: owner.parent?.identity ?? parentOwnerId,
        output: { kind: "component-output", ownerId: owner.identity },
        parentOutletId: routeParentOutletId,
        childOutletIds: [childOutletId],
      });

      parentOwnerId = owner.identity;
      routeParentOutletId = childOutletId;
    }

    if (selectedErrorRecord) {
      const roleOwner = selectedErrorRecord.roleOwner;
      const parent = roleOwner.parent;

      if (!parent || selectedErrorRecord.result.viewOwner === undefined)
        routeFault("The selected declared error has no actual role Owner or rendered view Owner");

      routeNodes.push({
        role: "error",
        routeNodeId: selectedErrorRecord.role.routeNodeId,
        moduleId: selectedErrorRecord.role.moduleId,
        componentId: selectedErrorRecord.role.componentId,
        ownerId: roleOwner.identity,
        parentOwnerId: parent.identity,
        errorBoundaryOwnerId: selectedErrorRecord.result.boundaryOwner.identity,
        parentOutletId: routeParentOutletId,
      });
    } else {
      const actualPageOwnerId = actualPageOwner?.identity;

      routeNodes.push({
        role: "page",
        routeNodeId: input.page.routeNodeId,
        moduleId: input.page.moduleId,
        componentId: input.page.componentId,
        ownerId: pageOwner!.identity,
        parentOwnerId,
        ...(actualPageOwnerId ? { contentOwnerId: actualPageOwnerId } : {}),
        ...(pageErrorOwner ? { errorBoundaryOwnerId: pageErrorOwner.identity } : {}),
        parentOutletId: routeParentOutletId,
      });

      if (actualPageOwner) {
        instances.push({
          role: "page",
          routeNodeId: input.page.routeNodeId,
          moduleId: input.page.moduleId,
          componentId: input.page.componentId,
          ownerId: actualPageOwner.identity,
          parentOwnerId: actualPageOwner.parent?.identity ?? pageOwner!.identity,
          output: { kind: "component-output", ownerId: actualPageOwner.identity },
          parentOutletId: routeParentOutletId,
          childOutletIds: [],
        });
      } else {
        routeFault("The Page route role lost its content without a selected declared error role");
      }
    }

    assertRequestActive();
    const resumeIdentity: RouteResumeCaptureIdentityV1 = input.staticFrame
      ? {
          kind: "static-variant",
          ...input.staticFrame.staticResumeBinding,
          buildIdentity: input.buildIdentity,
          renderIdentity: input.renderIdentity,
          closureBindings,
        }
      : input.request;
    const authority = createFilesystemResumeComposition(
      session,
      {
        buildIdentity: input.buildIdentity,
        renderIdentity: input.renderIdentity,
        request: resumeIdentity,
        application: {
          role: "application-shell",
          ownerId: "root",
          parentOwnerId: null,
          moduleId: input.application.moduleId,
          componentId: input.application.componentId,
          output: { kind: "component-output", ownerId: "root" },
          childOutletId: rootKey,
        },
        routeHost: {
          ownerId: "route-host",
          parentOwnerId: "root",
          rootOutletId: rootKey,
          activeRole: selectedErrorRecord ? "error" : "page",
          ...(input.styleCompositionId ? { styleCompositionId: input.styleCompositionId } : {}),
        },
        routeNodes,
        outlets: orderedOutlets,
        instances,
        query: {
          routeNodeId: input.page.routeNodeId,
          ownerId: selectedErrorRecord ? routeHostOwner.identity : pageOwner!.identity,
          read: query.read,
        },
      },
      closureBindings,
    );

    const status = selectedErrorRecord ? 500 : view === "not-found" ? 404 : undefined;

    return {
      routeOutlet,
      authority,
      ...(status !== undefined ? { status } : {}),
      ...(prepareSourcePopulationCheck ? { prepareSourcePopulationCheck } : {}),
    };
  } catch (error) {
    try {
      routeHostOwner.disposeSync(error);
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Filesystem composition and cleanup failed");
    }

    const authoredFailure = filesystemServerAuthoredFailureOutcome(error);

    if (authoredFailure) return { kind: "failure", error: authoredFailure.cause };

    throw error;
  }
}
