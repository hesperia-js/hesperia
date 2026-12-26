import { createHash } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import type { Project } from "typescript/unstable/async";
import type { CheckingView } from "./checking-view.ts";
import { isImmutableInputList, type CheckingInputSnapshot } from "./checking-inputs.ts";
import type { ModuleResolver } from "./module-resolution.ts";
import type { ModuleAnalysis } from "./compilation.ts";
import type { CheckingSession, ProjectCheckingResult, VirtualModule } from "./checking.ts";
import { normalizeFilename } from "./utils.ts";

const managedRouteProjections = new WeakMap<object, ManagedRouteProjectionOwner>();

export interface ManagedRouteImportSite {
  readonly siteId: string;
  readonly specifier: string;
  readonly filename: string;
  readonly start: number;
  readonly end: number;
}

export interface ManagedRouteProjectionOwner {
  readonly resolver: ModuleResolver;
  readonly root: string;
  readonly filename: string;
  readonly checkingFilename: string;
  readonly source: string;
  readonly assetAttemptId: string;
  readonly sites: readonly ManagedRouteImportSite[];
  readonly current: () => boolean;
}

export function issueManagedRouteProjection(key: object, owner: ManagedRouteProjectionOwner): void {
  managedRouteProjections.set(key, Object.freeze(owner));
}

export function managedRouteProjectionOwner(key: object): ManagedRouteProjectionOwner | undefined {
  const owner = managedRouteProjections.get(key);

  return owner?.current() ? owner : undefined;
}

export interface CapturedCheckingModules {
  readonly modules: readonly VirtualModule[];
  readonly sourceFacts: readonly {
    readonly filename: string;
    readonly source: string;
    readonly sourceDigest: string;
  }[];
}

export interface CheckedAnalysisOrigin {
  readonly filename: string;
  readonly analysis: ModuleAnalysis;
  readonly emissionAnalysis: ModuleAnalysis;
  readonly sourceDigest: string;
  readonly fingerprint: string;
  readonly emissionFingerprint: string;
  readonly originalNodeForEmission: (node: object) => object | undefined;
  readonly mapOffset: ModuleAnalysis["mapOffset"];
  readonly normalized: ModuleAnalysis["normalized"];
  readonly normalizedCode: string | undefined;
  readonly normalizedMap: unknown;
  readonly normalizedMapEncoding: string;
  readonly componentProps: ModuleAnalysis["componentProps"];
  readonly checkingView: CheckingView;
  readonly checkingViewSource: string;
  readonly checkingViewMapOffset: CheckingView["mapOffset"];
}

export interface CheckedSourceOrigin {
  readonly project: Project;
  readonly session: CheckingSession;
  readonly population: readonly {
    readonly filename: string;
    readonly source: string;
    readonly sourceDigest: string;
    readonly nativeKey: string;
  }[];
  readonly analyses: ReadonlyMap<string, CheckedAnalysisOrigin>;
  readonly analysisEntries: readonly (readonly [string, ModuleAnalysis])[];
  readonly viewEntries: readonly (readonly [string, CheckingView])[];
  readonly inputSnapshot: CheckingInputSnapshot;
  readonly isActive: () => boolean;
}

interface ResultRecord {
  readonly owner: Owner;
  readonly result: ProjectCheckingResult;
  readonly checkingInputs: ProjectCheckingResult["checkingInputs"];
  readonly encoding: string;
}

interface Owner extends CheckedSourceOrigin {
  readonly sessionShape: string;
  readonly analysisMap: ReadonlyMap<string, ModuleAnalysis>;
  readonly viewMap: ReadonlyMap<string, CheckingView>;
  readonly dispose: CheckingSession["dispose"];
  readonly fixedResult: string;
  readonly checkingDependencyIntact: () => boolean;
}

const failedResults = new WeakMap<
  CheckingSession,
  (result: ProjectCheckingResult, inputs: CheckingInputSnapshot) => boolean
>();

interface CheckingDeclarations {
  readonly resolver: ModuleResolver;
  readonly root: string;
  readonly page: string | undefined;
  readonly jsx: string;
}

const checkingDeclarations = new WeakMap<CheckingSession, CheckingDeclarations>();

export function takeCheckingDeclarations(session: CheckingSession) {
  const selection = checkingDeclarations.get(session);

  checkingDeclarations.delete(session);

  return selection;
}

const projectOwners = new WeakMap<Project, Owner>();
const sessionOwners = new WeakMap<CheckingSession, Owner>();
const analysisOwners = new WeakMap<
  ModuleAnalysis,
  { readonly owner: Owner; readonly fact: CheckedAnalysisOrigin }
>();
const resultOwners = new WeakMap<ProjectCheckingResult, ResultRecord>();
const frozenEmissionAnalyses = new WeakMap<
  ModuleAnalysis,
  {
    readonly fingerprint: string;
    readonly emissionFingerprint: string;
    readonly shape: AnalysisShape;
  }
>();
const objectIds = new WeakMap<object, number>();
const symbolIds = new Map<symbol, number>();
let nextId = 1;

/**
 * Copy eligible own-data module inputs synchronously. If a malformed input or accessor is
 * present, return undefined so the caller keeps its existing ordinary-checker path.
 */
export function captureCheckingModules(
  modules: readonly VirtualModule[],
): CapturedCheckingModules | undefined {
  try {
    const copied: VirtualModule[] = [];
    const facts: { filename: string; source: string; sourceDigest: string }[] = [];

    for (let index = 0; index < modules.length; index++) {
      const item = Object.getOwnPropertyDescriptor(modules, String(index));

      if (!item || !("value" in item)) return undefined;
      const value: unknown = item.value;

      if (typeof value !== "object" || value === null) return undefined;
      const filename = Object.getOwnPropertyDescriptor(value, "filename");
      const source = Object.getOwnPropertyDescriptor(value, "source");

      if (
        !filename ||
        !("value" in filename) ||
        typeof filename.value !== "string" ||
        !source ||
        !("value" in source) ||
        typeof source.value !== "string"
      )
        return undefined;

      const module = Object.freeze({ filename: filename.value, source: source.value });

      copied.push(module);
      facts.push(
        Object.freeze({
          filename: filename.value,
          source: source.value,
          sourceDigest: digest(source.value),
        }),
      );
    }

    return Object.freeze({
      modules: Object.freeze(copied),
      sourceFacts: Object.freeze(facts),
    });
  } catch {
    return undefined;
  }
}

export function nativePopulation(
  captured: CapturedCheckingModules | undefined,
  root: string,
): CheckedSourceOrigin["population"] | undefined {
  try {
    if (!captured) return undefined;
    const keys = new Set<string>();
    const population: {
      filename: string;
      source: string;
      sourceDigest: string;
      nativeKey: string;
    }[] = [];

    for (const fact of captured.sourceFacts) {
      const path = isAbsolute(fact.filename)
        ? resolve(fact.filename)
        : resolve(root, fact.filename);
      const nativeKey = normalizeFilename(path);

      if (keys.has(nativeKey)) return undefined;
      keys.add(nativeKey);
      population.push(Object.freeze({ ...fact, nativeKey }));
    }

    return Object.freeze(population);
  } catch {
    return undefined;
  }
}
/** Identify project modules that need executable analysis in addition to TypeScript checking. */
export function isExecutableCheckedModule(filename: string): boolean {
  return /\.(?:ts|tsx|mts)$/u.test(filename) && !/\.d\.(?:ts|mts)$/u.test(filename);
}

/** @internal Recognize only an original failing result while its checking session is active. */
export function isCurrentCheckingFailure(
  session: CheckingSession,
  result: ProjectCheckingResult,
  inputs: CheckingInputSnapshot,
): boolean {
  try {
    return failedResults.get(session)?.(result, inputs) === true;
  } catch {
    return false;
  }
}

/**
 * Capture the original session and result before returning from createCheckingSession.
 * Only successful checks can issue source and analysis origins.
 */
export function issueNativeCheckingOrigin(
  project: Project,
  session: CheckingSession,
  population: CheckedSourceOrigin["population"] | undefined,
  analyses: ReadonlyMap<string, ModuleAnalysis>,
  views: ReadonlyMap<string, CheckingView>,
  finalFiles: ReadonlyMap<string, string>,
  inputSnapshot: CheckingInputSnapshot,
  internalResult: ProjectCheckingResult,
  isActive: () => boolean,
  checkingDependencyIntact: () => boolean,
  captureTypingEvidence: boolean,
  declarations?: CheckingDeclarations,
): (
  result: ProjectCheckingResult,
  checkingInputs: ProjectCheckingResult["checkingInputs"],
) => void {
  const refuse = (
    _result: ProjectCheckingResult,
    _checkingInputs: ProjectCheckingResult["checkingInputs"],
  ): void => {};

  if (!population || session.project !== project) return refuse;

  if (internalResult.diagnostics.some((item) => item.severity === "error")) {
    if (!captureTypingEvidence) return refuse;

    // Diagnostics can describe the failed check without authorizing a source or analysis.
    const baseline = encodeFixedResult(internalResult);
    const shape = encodeSessionShape(session);

    if (!baseline || !shape) return refuse;
    const originalAnalyses = freezeEntries(analyses);
    const originalViews = freezeEntries(views);

    const originalInputs = new WeakMap<
      ProjectCheckingResult,
      ProjectCheckingResult["checkingInputs"]
    >();

    failedResults.set(
      session,
      (result, snapshot) =>
        snapshot === inputSnapshot &&
        isActive() &&
        checkingDependencyIntact() &&
        session.project === project &&
        originalInputs.get(result) === result.checkingInputs &&
        snapshot.ownsCaptured(result.checkingInputs) &&
        encodeSessionShape(session) === shape &&
        sameEntries(analyses, originalAnalyses) &&
        sameEntries(views, originalViews) &&
        encodeFixedResult(internalResult) === baseline &&
        encodeFixedResult(result) === baseline,
    );

    return (result, inputs) => {
      originalInputs.set(result, inputs);
    };
  }

  const analysisFacts = new Map<string, CheckedAnalysisOrigin>();
  const expectedAnalysisNames: string[] = [];

  for (const module of population) {
    const view = views.get(module.nativeKey);

    if (!view || view.source !== finalFiles.get(module.nativeKey)) return refuse;

    if (!isExecutableCheckedModule(module.filename)) continue;
    expectedAnalysisNames.push(module.filename);
    const analysis = analyses.get(module.filename);

    if (!analysis || analysis.authoredSourceDigest !== module.sourceDigest) return refuse;
    const normalized = analysis.normalized;
    const normalizedMapEncoding = checkedDataEncoding(normalized?.map, true);

    if (normalizedMapEncoding === undefined) return refuse;
    const emission = captureEmissionAnalysis(analysis);

    if (!emission) return refuse;
    analysisFacts.set(
      module.filename,
      Object.freeze({
        filename: module.filename,
        analysis,
        emissionAnalysis: emission.analysis,
        sourceDigest: module.sourceDigest,
        fingerprint: emission.fingerprint,
        emissionFingerprint: emission.emissionFingerprint,
        originalNodeForEmission: emission.originalNodeForEmission,
        mapOffset: analysis.mapOffset,
        normalized,
        normalizedCode: normalized?.code,
        normalizedMap: normalized?.map,
        normalizedMapEncoding,
        componentProps: analysis.componentProps,
        checkingView: view,
        checkingViewSource: view.source,
        checkingViewMapOffset: view.mapOffset,
      }),
    );
  }

  if (
    analyses.size !== expectedAnalysisNames.length ||
    !sameMapKeys(analyses, expectedAnalysisNames)
  )
    return refuse;

  const analysisEntries = freezeEntries(analyses);
  const viewEntries = freezeEntries(views);
  const fixedResult = encodeFixedResult(internalResult);
  const sessionShape = encodeSessionShape(session);

  if (!fixedResult || !sessionShape) return refuse;

  const owner: Owner = Object.freeze({
    project,
    session,
    population,
    analyses: analysisFacts,
    analysisEntries,
    viewEntries,
    inputSnapshot,
    isActive,
    sessionShape,
    analysisMap: analyses,
    viewMap: views,
    dispose: session.dispose,
    fixedResult,
    checkingDependencyIntact,
  });

  if (captureTypingEvidence && declarations) {
    const { root, page, jsx } = declarations;

    if (
      finalFiles.get(normalizeFilename(resolve(root, ".hesperia", "jsx.d.ts"))) !== jsx ||
      (page !== undefined &&
        finalFiles.get(normalizeFilename(resolve(root, "hesperia.d.ts"))) !== page)
    )
      return refuse;

    checkingDeclarations.set(session, declarations);
  }

  projectOwners.set(project, owner);
  sessionOwners.set(session, owner);
  for (const fact of analysisFacts.values()) analysisOwners.set(fact.analysis, { owner, fact });

  return (result, checkingInputs): void => {
    try {
      if (
        projectOwners.get(project) !== owner ||
        sessionOwners.get(session) !== owner ||
        !owner.isActive() ||
        !sourceOwnerIntact(session, owner) ||
        result.checkingInputs !== checkingInputs ||
        !inputSnapshot.ownsCaptured(checkingInputs) ||
        encodeFixedResult(internalResult) !== owner.fixedResult ||
        encodeFixedResult(result) !== owner.fixedResult
      )
        return;

      const encoding = encodeIssuedResult(result);

      if (encoding === undefined) return;
      resultOwners.set(result, Object.freeze({ owner, result, checkingInputs, encoding }));
    } catch {
      return;
    }
  };
}

/** Exact actual project/session/result join. Existing issued results remain usable after disposal. */
export function checkedSourceOrigin(
  session: CheckingSession,
  result: ProjectCheckingResult,
): CheckedSourceOrigin | undefined {
  try {
    const owner = sessionOwners.get(session);
    const resultRecord = resultOwners.get(result);

    if (
      !owner ||
      !resultRecord ||
      resultRecord.owner !== owner ||
      resultRecord.result !== result ||
      !sourceOwnerIntact(session, owner) ||
      !issuedResultIntact(result, resultRecord)
    )
      return undefined;

    return owner;
  } catch {
    return undefined;
  }
}
/** New emissions may enroll only from an unchanged active native session. */
export function checkedAnalysisOrigin(
  analysis: ModuleAnalysis,
): { readonly origin: CheckedSourceOrigin; readonly fact: CheckedAnalysisOrigin } | undefined {
  try {
    const found = analysisOwners.get(analysis);

    if (!found || !found.owner.isActive()) return undefined;
    const mapOffset = ownData(analysis, "mapOffset");

    if (
      !mapOffset.ok ||
      found.fact.analysis !== analysis ||
      mapOffset.value !== found.fact.mapOffset ||
      !analysisFieldsMatch(analysis, found.fact) ||
      analysisFingerprint(analysis) !== found.fact.fingerprint ||
      !sourceOwnerIntact(found.owner.session, found.owner)
    )
      return undefined;

    return { origin: found.owner, fact: found.fact };
  } catch {
    return undefined;
  }
}

function analysisFieldsMatch(analysis: ModuleAnalysis, fact: CheckedAnalysisOrigin): boolean {
  const normalized = ownData(analysis, "normalized");
  const componentProps = ownData(analysis, "componentProps");
  const checkingSource = ownData(fact.checkingView, "source");
  const checkingMapOffset = ownData(fact.checkingView, "mapOffset");

  if (
    !normalized.ok ||
    !componentProps.ok ||
    !checkingSource.ok ||
    !checkingMapOffset.ok ||
    normalized.value !== fact.normalized ||
    componentProps.value !== fact.componentProps ||
    checkingSource.value !== fact.checkingViewSource ||
    checkingMapOffset.value !== fact.checkingViewMapOffset
  )
    return false;

  if (normalized.value === undefined)
    return (
      fact.normalizedCode === undefined &&
      fact.normalizedMap === undefined &&
      checkedDataEncoding(undefined, true) === fact.normalizedMapEncoding
    );

  if (typeof normalized.value !== "object" || normalized.value === null) return false;
  const code = ownData(normalized.value, "code");
  const map = ownData(normalized.value, "map");

  if (!code.ok || !map.ok || code.value !== fact.normalizedCode || map.value !== fact.normalizedMap)
    return false;

  return checkedDataEncoding(map.value, true) === fact.normalizedMapEncoding;
}

export function checkedDataEncoding(value: unknown, includeIdentity = true): string | undefined {
  try {
    const encoded = encodeData(value, new WeakSet<object>(), includeIdentity);

    return encoded === undefined ? undefined : JSON.stringify(encoded);
  } catch {
    return undefined;
  }
}

/** @internal Identify original compiler-owned metadata objects without admitting them as data. */
export function checkedObjectIdentity(value: object): number {
  return objectId(value);
}

export function analysisFingerprint(analysis: ModuleAnalysis): string | undefined {
  // Only the compiler's deep-frozen emission copy can reuse its recorded fingerprint.
  const frozen = frozenEmissionAnalyses.get(analysis);

  if (frozen) return frozen.emissionFingerprint;

  const projection = analysisProjection(analysis);

  if (!projection) return undefined;

  const encoded = checkedDataEncoding(projection, false);

  return encoded === undefined ? undefined : digest(encoded);
}

function analysisProjection(analysis: ModuleAnalysis) {
  const result = ownData(analysis, "result");

  if (!result.ok || typeof result.value !== "object" || result.value === null) return undefined;
  const canonical = ownData(result.value, "ir");
  const semanticHash = ownData(result.value, "semanticHash");
  const diagnostics = ownData(result.value, "diagnostics");
  const sourceDigest = ownData(analysis, "authoredSourceDigest");
  const normalized = ownData(analysis, "normalized");
  const props = ownData(analysis, "componentProps");
  const operations = ownData(analysis, "operationCalls");

  if (
    !canonical.ok ||
    !semanticHash.ok ||
    !diagnostics.ok ||
    !sourceDigest.ok ||
    !normalized.ok ||
    !props.ok ||
    !operations.ok
  )
    return undefined;

  let normalizedCode: unknown;

  if (normalized.value === undefined) {
    normalizedCode = undefined;
  } else if (typeof normalized.value === "object" && normalized.value !== null) {
    const code = ownData(normalized.value, "code");

    if (!code.ok) return undefined;
    normalizedCode = code.value;
  } else {
    return undefined;
  }

  return {
    sourceDigest: sourceDigest.value,
    canonical: canonical.value,
    semanticHash: semanticHash.value,
    diagnostics: diagnostics.value,
    normalized: normalizedCode,
    props: props.value,
    operations: operations.value,
  };
}

function captureEmissionAnalysis(analysis: ModuleAnalysis):
  | {
      readonly analysis: ModuleAnalysis;
      readonly fingerprint: string;
      readonly emissionFingerprint: string;
      readonly originalNodeForEmission: (node: object) => object | undefined;
    }
  | undefined {
  try {
    const result = analysis.result;
    const normalized = analysis.normalized;
    const originalByEmissionNode = new WeakMap<object, object>();
    const projection = copyPlainData(
      {
        sourceDigest: analysis.authoredSourceDigest,
        canonical: result.ir,
        semanticHash: result.semanticHash,
        diagnostics: result.diagnostics,
        normalized: normalized?.code,
        props: analysis.componentProps,
        operations: analysis.operationCalls,
      },
      originalByEmissionNode,
    );
    const encoded = checkedDataEncoding(projection, false);

    if (encoded === undefined) return undefined;
    const fingerprint = digest(encoded);

    if (fingerprint !== analysisFingerprint(analysis)) return undefined;

    // Freeze only our descriptor copy, after recording its original descriptor shape.
    const shape = freezePlainData(projection);

    const emissionAnalysis = Object.freeze({
      ...analysis,
      result: Object.freeze({
        ...result,
        ir: projection.canonical,
        semanticHash: projection.semanticHash,
        diagnostics: projection.diagnostics,
      }),
      authoredSourceDigest: projection.sourceDigest,
      normalized:
        projection.normalized === undefined
          ? undefined
          : Object.freeze({ ...normalized, code: projection.normalized }),
      componentProps: projection.props,
      operationCalls: projection.operations,
    });
    const emissionFingerprint = analysisFingerprint(emissionAnalysis);

    if (emissionFingerprint === undefined) return undefined;

    // The encoded fields come from the deeply frozen copy, not from the live Analysis.
    if (shape)
      frozenEmissionAnalyses.set(emissionAnalysis, { fingerprint, emissionFingerprint, shape });

    return {
      fingerprint,
      emissionFingerprint,
      originalNodeForEmission: (node) => originalByEmissionNode.get(node),
      analysis: emissionAnalysis,
    };
  } catch {
    return undefined;
  }
}

function copyPlainData<T>(
  value: T,
  originalByCopy: WeakMap<object, object>,
  active = new WeakSet<object>(),
): T {
  if (value === null || typeof value !== "object") {
    if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint")
      throw new TypeError("Unsupported checked analysis value.");

    return value;
  }

  if (active.has(value)) throw new TypeError("Cyclic checked analysis value.");
  const prototype = Object.getPrototypeOf(value);
  const array = Array.isArray(value);

  if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null)
    throw new TypeError("Unsupported checked analysis prototype.");

  const copied: object = array ? [] : Object.create(prototype);

  originalByCopy.set(copied, value);

  active.add(value);

  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor))
      throw new TypeError("Checked analysis requires own data properties.");

    Object.defineProperty(copied, key, {
      ...descriptor,
      value: copyPlainData(descriptor.value, originalByCopy, active),
    });
  }

  active.delete(value);
  return copied as T;
}

// Retain the original data descriptors before freezing the compiler's private copy.
// A live analysis can change between any two checks, including within one emission.
interface AnalysisShape {
  readonly prototype: object | null;
  readonly fields: readonly {
    readonly key: string;
    readonly descriptor: PropertyDescriptor;
    readonly child: AnalysisShape | undefined;
  }[];
}

function freezePlainData(value: object): AnalysisShape | undefined {
  const fields: AnalysisShape["fields"][number][] = [];
  let cacheable = true;

  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor)) throw new TypeError("Invalid analysis copy");

    const nested = descriptor.value !== null && typeof descriptor.value === "object";
    const child = nested ? freezePlainData(descriptor.value) : undefined;

    if (typeof key !== "string" || (nested && !child)) cacheable = false;
    else fields.push({ key, descriptor, child });
  }

  Object.freeze(value);

  return cacheable ? { prototype: Object.getPrototypeOf(value), fields } : undefined;
}

function matchesAnalysisShape(
  value: unknown,
  shape: AnalysisShape,
  active: object[] | WeakSet<object>,
): boolean {
  if (
    value === null ||
    typeof value !== "object" ||
    (Array.isArray(active) ? active.includes(value) : active.has(value)) ||
    Object.getPrototypeOf(value) !== shape.prototype
  )
    return false;

  const keys = Reflect.ownKeys(value);

  if (keys.length !== shape.fields.length) return false;

  // Most paths are short. Bound linear ancestor scans on deeply nested inputs.
  const path = Array.isArray(active) && active.length === 64 ? new WeakSet(active) : active;

  if (Array.isArray(path)) path.push(value);
  else path.add(value);

  for (let index = 0; index < keys.length; index++) {
    const { key, descriptor, child } = shape.fields[index]!;

    if (keys[index] !== key) return false;

    const current = Object.getOwnPropertyDescriptor(value, key);

    if (
      !current ||
      !("value" in current) ||
      current.enumerable !== descriptor.enumerable ||
      current.configurable !== descriptor.configurable ||
      current.writable !== descriptor.writable ||
      (child
        ? !matchesAnalysisShape(current.value, child, path)
        : !Object.is(current.value, descriptor.value))
    )
      return false;
  }

  if (Array.isArray(path)) path.pop();
  else path.delete(value);

  return true;
}

function analysisIntact(fact: CheckedAnalysisOrigin): boolean {
  const copy = frozenEmissionAnalyses.get(fact.emissionAnalysis);

  if (!copy)
    return (
      analysisFingerprint(fact.analysis) === fact.fingerprint &&
      analysisFingerprint(fact.emissionAnalysis) === fact.emissionFingerprint
    );

  return (
    copy.fingerprint === fact.fingerprint &&
    copy.emissionFingerprint === fact.emissionFingerprint &&
    matchesAnalysisShape(analysisProjection(fact.analysis), copy.shape, [])
  );
}

function ownData(
  value: unknown,
  key: PropertyKey,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  try {
    if (typeof value !== "object" || value === null) return { ok: false };
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor) return { ok: true, value: undefined };
    if (!("value" in descriptor)) return { ok: false };
    return { ok: true, value: descriptor.value };
  } catch {
    return { ok: false };
  }
}
function sourceOwnerIntact(session: CheckingSession, owner: Owner): boolean {
  if (
    !owner.checkingDependencyIntact() ||
    projectOwners.get(owner.project) !== owner ||
    sessionOwners.get(session) !== owner ||
    session !== owner.session ||
    session.project !== owner.project ||
    session.analyses !== owner.analysisMap ||
    session.views !== owner.viewMap ||
    session.dispose !== owner.dispose ||
    encodeSessionShape(session) !== owner.sessionShape ||
    !sameEntries(session.analyses, owner.analysisEntries) ||
    !sameEntries(session.views, owner.viewEntries)
  )
    return false;

  for (const fact of owner.analyses.values()) {
    const mapOffset = ownData(fact.analysis, "mapOffset");

    if (
      !mapOffset.ok ||
      mapOffset.value !== fact.mapOffset ||
      !analysisFieldsMatch(fact.analysis, fact) ||
      !analysisIntact(fact)
    )
      return false;
  }

  return true;
}

function issuedResultIntact(result: ProjectCheckingResult, record: ResultRecord): boolean {
  return (
    resultOwners.get(result) === record &&
    record.result === result &&
    result.checkingInputs === record.checkingInputs &&
    encodeIssuedResult(result) === record.encoding
  );
}

function sameMapKeys(map: ReadonlyMap<string, unknown>, expected: readonly string[]): boolean {
  if (map.size !== expected.length) return false;
  let index = 0;

  for (const key of map.keys()) if (key !== expected[index++]) return false;
  return true;
}

function freezeEntries<T>(map: ReadonlyMap<string, T>): readonly (readonly [string, T])[] {
  return Object.freeze([...map].map(([key, value]) => Object.freeze([key, value] as const)));
}

function sameEntries<T>(
  map: ReadonlyMap<string, T>,
  entries: readonly (readonly [string, T])[],
): boolean {
  if (map.size !== entries.length) return false;
  let index = 0;

  for (const [key, value] of map)
    if (key !== entries[index]?.[0] || value !== entries[index++]?.[1]) return false;

  return true;
}

function encodeFixedResult(result: ProjectCheckingResult): string | undefined {
  return encodeResultFields(result, true);
}

function encodeIssuedResult(result: ProjectCheckingResult): string | undefined {
  return encodeResultFields(result, false);
}

function encodeResultFields(
  result: ProjectCheckingResult,
  omitCheckingInputValue: boolean,
): string | undefined {
  try {
    if (Object.getPrototypeOf(result) !== Object.prototype) return undefined;
    const fields = Reflect.ownKeys(result).map((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(result, key);

      if (!descriptor || !("value" in descriptor)) throw new TypeError();
      const shape = [
        encodeKey(key),
        descriptor.enumerable,
        descriptor.configurable,
        descriptor.writable,
      ];

      if (key === "checkingInputs") {
        if (omitCheckingInputValue) return [shape, "dynamic-checking-inputs"];

        // The snapshot owns the immutable rows. Still bind the issued array and property flags.
        if (isImmutableInputList(descriptor.value))
          return [shape, "captured-inputs", objectId(descriptor.value)];
      }

      const value = encodeData(descriptor.value);

      if (value === undefined) throw new TypeError();
      return [shape, value];
    });

    return JSON.stringify(fields);
  } catch {
    return undefined;
  }
}

function encodeSessionShape(session: CheckingSession): string | undefined {
  try {
    if (Object.getPrototypeOf(session) !== Object.prototype) return undefined;
    return JSON.stringify(
      Reflect.ownKeys(session).map((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(session, key);

        if (!descriptor) throw new TypeError();
        const shape = [encodeKey(key), descriptor.enumerable, descriptor.configurable];

        if ("value" in descriptor)
          return [shape, "value", descriptor.writable, identity(descriptor.value)];

        return [
          shape,
          "accessor",
          descriptor.get ? identity(descriptor.get) : null,
          descriptor.set ? identity(descriptor.set) : null,
        ];
      }),
    );
  } catch {
    return undefined;
  }
}
function encodeData(
  value: unknown,
  active = new WeakSet<object>(),
  includeIdentity = true,
): unknown | undefined {
  if (typeof value === "number") {
    if (Number.isNaN(value)) return ["number", "NaN"];
    if (value === Number.POSITIVE_INFINITY) return ["number", "+Infinity"];
    if (value === Number.NEGATIVE_INFINITY) return ["number", "-Infinity"];
    if (Object.is(value, -0)) return ["number", "-0"];
    return ["number", value];
  }

  if (value === null || typeof value !== "object") {
    if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint")
      return undefined;

    return [typeof value, value];
  }

  if (active.has(value)) return undefined;
  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Array.prototype && prototype !== Object.prototype && prototype !== null)
    return undefined;

  active.add(value);
  const properties: unknown[] = [];

  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor)) {
      active.delete(value);
      return undefined;
    }

    const child = encodeData(descriptor.value, active, includeIdentity);

    if (child === undefined) {
      active.delete(value);
      return undefined;
    }

    properties.push([
      encodeKey(key),
      descriptor.enumerable,
      descriptor.configurable,
      descriptor.writable,
      child,
    ]);
  }

  active.delete(value);
  return includeIdentity
    ? [
        "object",
        objectId(value),
        prototype === null ? "null" : prototype === Array.prototype ? "array" : "record",
        properties,
      ]
    : [
        "object",
        prototype === null ? "null" : prototype === Array.prototype ? "array" : "record",
        properties,
      ];
}
function encodeKey(key: PropertyKey): unknown {
  if (typeof key !== "symbol") return ["string", key];
  let id = symbolIds.get(key);

  if (id === undefined) {
    id = nextId++;
    symbolIds.set(key, id);
  }

  return ["symbol", key.description ?? "", id];
}

function identity(value: unknown): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  )
    return [typeof value, value];

  if (typeof value === "object" && value !== null) return ["object", objectId(value)];
  if (typeof value === "function") return ["function", objectId(value)];
  if (typeof value === "undefined") return ["undefined"];
  return undefined;
}

function objectId(value: object): number {
  let id = objectIds.get(value);

  if (id === undefined) {
    id = nextId++;
    objectIds.set(value, id);
  }

  return id;
}

function digest(value: string): string {
  return "sha256-" + createHash("sha256").update(value).digest("hex");
}
