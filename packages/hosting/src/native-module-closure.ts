import { createHash } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseSync } from "oxc-parser";
import type { FilesystemStaticBuildPopulationV1 } from "./server-request.ts";
import type {
  NativeStaticEntriesCompilerRuntimeImportV1,
  NativeStaticEntriesFrameworkRouteV1,
  VerifiedNativeFrameworkCaptureV1,
  VerifiedNativeStaticEntriesFrameworkCaptureV1,
  VerifiedNativeStaticFrameworkCaptureV1,
} from "./native-framework-capture.ts";
import type { NativeTargetPolicyV1 } from "./native-target-policy.ts";

/** One paired Node/fetch chunk whose only module import of node:module is Bun's unused prelude. */
export interface VerifiedBunRuntimeImport {
  readonly path: string;
  readonly sha256: string;
}

/** Match only bytes already verified by the paired native output reader. */
export function matchesBunRuntimeImport(
  proof: VerifiedBunRuntimeImport | undefined,
  filename: string,
  bytes: Uint8Array,
  specifier: string,
): boolean {
  return (
    proof !== undefined &&
    specifier === "node:module" &&
    filename === proof.path &&
    createHash("sha256").update(bytes).digest("hex") === proof.sha256
  );
}

interface NativeModuleExports {
  readonly localNames: ReadonlySet<string>;
  readonly reExports: ReadonlyMap<
    string,
    { readonly importedName: string; readonly specifier: string }
  >;
}

interface NativeModuleInspection {
  readonly program: unknown;
  readonly specifiers: readonly string[];
  readonly exports: NativeModuleExports;
}

/** Same-pass literal route-header projections retained for the static input factory. @internal */
export interface NativeStaticRouteHeaderCaptureV1 {
  readonly version: 1;
  readonly artifacts: readonly {
    readonly routeId: string;
    readonly sourceFilename: string;
    readonly moduleFilename: string;
    readonly projection: unknown;
  }[];
  readonly programs: readonly {
    readonly routeId: string;
    readonly layerRouteIds: readonly string[];
  }[];
}

/** Same-pass static loader checks and the exact imports returned with each composition. @internal */
export interface NativeStaticLoadCaptureV1 {
  readonly version: 1;
  readonly mode: "static";
  readonly artifacts: readonly {
    readonly routeId: string;
    readonly sourceFilename: string;
    readonly sourceDigest: string;
    readonly moduleFilename: string;
  }[];
  readonly programs: readonly {
    readonly routeId: string;
    readonly actionRouteIds: readonly string[];
    readonly literalTags: readonly string[];
    readonly literalTagLayers: readonly {
      readonly routeId: string;
      readonly sourceFilename: string;
      readonly sourceDigest: string;
      readonly projection:
        | { readonly version: 1; readonly kind: "none" }
        | { readonly version: 1; readonly kind: "literal"; readonly tags: readonly string[] };
    }[];
  }[];
  readonly checks: readonly {
    readonly routeId: string;
    readonly sourceFilename: string;
    readonly sourceDigest: string;
    readonly mode: "static";
    readonly kind: "callable" | "absent";
  }[];
}

/**
 * Validate the exact literal ESM closure before any captured module evaluates.
 * @param entryPath - Captured entry's relative storage path.
 * @param files - Digest-verified private module bytes.
 * @param directory - Owned staging root used by the native URL resolver.
 * @param policy - Exact closed native policy selected from the declared target.
 * @param framework - Optional private result from verifyNativeFrameworkCapture.
 * @throws TypeError for invalid syntax, unsupported imports or an inexact closure.
 * @internal
 */
export function validateNativeModuleClosure(
  entryPath: string,
  files: ReadonlyMap<string, Uint8Array>,
  directory: string,
  policy: NativeTargetPolicyV1,
  framework?: VerifiedNativeFrameworkCaptureV1,
  bunRuntimeImport?: VerifiedBunRuntimeImport,
): void {
  validateNativeModuleClosureRoots(
    [entryPath],
    files,
    directory,
    policy,
    framework,
    undefined,
    undefined,
    bunRuntimeImport,
  );
}

/** Validate both already selected Workerd roots before either is imported. @internal */
export function validateNativePairedModuleClosure(
  entryPath: string,
  perOwnerInputPath: string,
  files: ReadonlyMap<string, Uint8Array>,
  directory: string,
  policy: NativeTargetPolicyV1,
  framework: VerifiedNativeFrameworkCaptureV1,
): void {
  if (!framework.cloudflareProvider)
    throw new TypeError("Paired native closure requires its installed provider roots");

  validateNativeModuleClosureRoots(
    [
      entryPath,
      perOwnerInputPath,
      framework.cloudflareProvider.durableObjectPath,
      framework.cloudflareProvider.workerPath,
    ],
    files,
    directory,
    policy,
    framework,
    undefined,
    perOwnerInputPath,
  );
}

function validateNativeModuleClosureRoots(
  entryPaths: readonly string[],
  files: ReadonlyMap<string, Uint8Array>,
  directory: string,
  policy: NativeTargetPolicyV1,
  framework?: VerifiedNativeFrameworkCaptureV1,
  compilerRuntimeImport?: NativeStaticEntriesCompilerRuntimeImportV1,
  isolatedRoot?: string,
  bunRuntimeImport?: VerifiedBunRuntimeImport,
): void {
  if (!entryPaths.length || new Set(entryPaths).size !== entryPaths.length)
    throw new TypeError("Native ESM closure requires distinct captured entry roots");

  if (framework) {
    if (
      framework.entryPath !== entryPaths[0] ||
      normalizeDirectory(directory) !== normalizeDirectory(framework.stagingDirectory)
    )
      throw new TypeError(
        "Authenticated native framework capture does not match the selected entry staging root",
      );

    for (const path of [
      ...framework.packagePaths,
      ...framework.metadataPaths,
      ...framework.anchorPaths,
    ])
      if (!files.has(path))
        throw new TypeError("Authenticated native framework path is missing from staging: " + path);
  }

  const pending = entryPaths.map((filename) => ({ filename, isolated: filename === isolatedRoot }));
  const visited = new Set<string>();
  const isolatedVisited = new Set<string>();

  while (pending.length) {
    const next = pending.pop()!;
    const { filename, isolated } = next;

    if (isolated ? isolatedVisited.has(filename) : visited.has(filename)) continue;

    if (isolated && (filename === entryPaths[0] || filename === framework?.bridgePath))
      throw new TypeError("The per-owner input reaches the singleton entry or bridge");

    if (isolated) isolatedVisited.add(filename);

    const bytes = files.get(filename);

    if (!bytes) throw new TypeError("Captured native closure omits module: " + filename);

    const moduleSource = new TextDecoder("utf-8", { fatal: true }).decode(bytes);

    for (const specifier of nativeModuleSpecifiers(filename, moduleSource)) {
      const compilerRuntimeImportEdge =
        filename === entryPaths[0] &&
        compilerRuntimeImport !== undefined &&
        compilerRuntimeImport.namespace === "_$" &&
        compilerRuntimeImport.preparedEdge.kind === "compiler-generated" &&
        compilerRuntimeImport.preparedEdge.importer === compilerRuntimeImport.entryFilename &&
        compilerRuntimeImport.preparedEdge.specifier === compilerRuntimeImport.specifier &&
        specifier === compilerRuntimeImport.specifier;

      if (policy.externalModules.includes(specifier) && !compilerRuntimeImportEdge) continue;

      if (
        policy.binding.descriptorIdentity === "hesperia.target/node-fetch/1" &&
        matchesBunRuntimeImport(bunRuntimeImport, filename, bytes, specifier)
      )
        continue;

      const packageImporter = framework?.packagePaths.has(filename) ?? false;
      const dependency =
        compilerRuntimeImport && compilerRuntimeImportEdge
          ? compilerRuntimeImport.runtimeArtifactPath
          : packageImporter
            ? (framework?.packageImportPaths.get(importKey(filename, specifier)) ??
              capturedSpecifier(directory, filename, specifier))
            : capturedSpecifier(directory, filename, specifier);

      if (
        compilerRuntimeImportEdge &&
        (policy.externalModules.includes(specifier) ||
          dependency !== framework?.runtimePath ||
          !framework?.packagePaths.has(dependency))
      )
        throw new TypeError(
          "Compiler-generated Runtime import differs from its authenticated installed module",
        );

      if (
        framework &&
        (framework.anchorPaths.has(dependency) || framework.metadataPaths.has(dependency))
      )
        throw new TypeError("Native module imports non-executable capture metadata: " + dependency);

      if (
        packageImporter &&
        (!framework ||
          !framework.packagePaths.has(dependency) ||
          framework.anchorPaths.has(dependency))
      )
        throw new TypeError(
          "Installed native package import is outside its authenticated graph: " +
            filename +
            " -> " +
            specifier,
        );

      if (!files.has(dependency))
        throw new TypeError(
          "Native module " + filename + " imports outside its capture: " + specifier,
        );

      if (
        framework &&
        dependency.startsWith("__hesperia_native_bootstrap_v1/node_modules/") &&
        !framework.packagePaths.has(dependency)
      )
        throw new TypeError(
          "Native module imports an unauthenticated staged package path: " + dependency,
        );

      pending.push({ filename: dependency, isolated });
    }

    visited.add(filename);
  }

  if (framework) {
    for (const path of framework.packagePaths)
      if (!visited.has(path))
        throw new TypeError(
          "Authenticated native package path is outside the selected entry closure: " + path,
        );

    const allowedUnvisited = new Set([...framework.metadataPaths, ...framework.anchorPaths]);

    if ([...allowedUnvisited].some((path) => visited.has(path)))
      throw new TypeError(
        "Native capture metadata and authority anchors must not execute as modules",
      );

    const expected = new Set([...visited, ...allowedUnvisited]);

    if (expected.size !== files.size || [...files.keys()].some((path) => !expected.has(path)))
      throw new TypeError(
        "Captured native files must be exactly the selected module closures and explicit metadata",
      );
  } else if (visited.size !== files.size)
    throw new TypeError("Captured native modules must be exactly the selected entry closures");
}

/** Validate the actual static entry and private paired-resume root as one exact native ESM closure. */
export function validateNativeStaticModuleClosure(
  entryPath: string,
  files: ReadonlyMap<string, Uint8Array>,
  directory: string,
  policy: NativeTargetPolicyV1,
  framework: VerifiedNativeStaticFrameworkCaptureV1,
  privateQualificationEntryPath: string,
): void {
  if (
    framework.entryPath !== entryPath ||
    framework.privateQualificationEntryPath !== privateQualificationEntryPath ||
    !files.has(privateQualificationEntryPath)
  )
    throw new TypeError(
      "Static native closure does not retain its exact server and paired-resume roots",
    );

  validateNativeModuleClosureRoots(
    [entryPath, privateQualificationEntryPath],
    files,
    directory,
    policy,
    framework,
  );
}

/**
 * Validate the fixed pre-row entries Program and every source module it imports.
 *
 * @param entryPath - Fixed emitted pre-row entry path.
 * @param files - Digest-verified native modules and explicit closure evidence.
 * @param directory - Owned staging root for resolving captured relative imports.
 * @param policy - Native target policy and builtin allowlist.
 * @param framework - Installed Hosting and Runtime source capture for this role.
 * @param route - Same-session importer, authored route, and bridge artifact identities.
 * @param projectPolicy - Captured frozen project policy embedded in the generated entry.
 * @param maxBoundaryCount - Target boundary limit embedded in the generated entry.
 * @throws TypeError when an import, source path, generated Program, or full closure differs.
 * @internal
 */
export function validateNativeStaticEntriesModuleClosure(
  entryPath: string,
  files: ReadonlyMap<string, Uint8Array>,
  directory: string,
  policy: NativeTargetPolicyV1,
  framework: VerifiedNativeStaticEntriesFrameworkCaptureV1,
  route: NativeStaticEntriesFrameworkRouteV1,
  projectPolicy: unknown,
  maxBoundaryCount: number,
): void {
  if (
    entryPath !== "static-entries-entry.mjs" ||
    framework.entryPath !== entryPath ||
    framework.bridgePath !== "__hesperia_native_owner_v1.mjs" ||
    framework.preRowEvidence.route.routeId !== route.routeId ||
    framework.preRowEvidence.route.importerArtifactPath !== route.importerArtifactPath ||
    framework.preRowEvidence.route.routeArtifactPath !== route.routeArtifactPath ||
    framework.preRowEvidence.route.bridgeArtifactPath !== route.bridgeArtifactPath
  )
    throw new TypeError(
      "The pre-row entries framework capture differs from its selected module roots",
    );

  const bytes = files.get(entryPath);

  if (!bytes) throw new TypeError("The pre-row entries module is absent from its Native closure");

  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const specifiers = nativeModuleSpecifiers(entryPath, source);
  const dynamicSpecifiers = nativeDynamicModuleSpecifiers(entryPath, source);

  if (
    specifiers.length !== 5 ||
    dynamicSpecifiers.length !== 3 ||
    specifiers[0] !== framework.preRowEvidence.compilerRuntimeImport.specifier ||
    specifiers[1] === undefined ||
    dynamicSpecifiers[0] === undefined ||
    dynamicSpecifiers[1] === undefined ||
    dynamicSpecifiers[2] === undefined
  )
    throw new TypeError(
      "The pre-row entries module must import exactly its bridge and three captured roots",
    );

  const compilerRuntimeImport = framework.preRowEvidence.compilerRuntimeImport;
  const bridgeSpecifier = specifiers[1];
  const factorySpecifier = dynamicSpecifiers[0];
  const importerSpecifier = dynamicSpecifiers[1];
  const routeSpecifier = dynamicSpecifiers[2];

  if (
    compilerRuntimeImport.namespace !== "_$" ||
    compilerRuntimeImport.preparedEdge.kind !== "compiler-generated" ||
    compilerRuntimeImport.preparedEdge.importer !== compilerRuntimeImport.entryFilename ||
    compilerRuntimeImport.preparedEdge.specifier !== compilerRuntimeImport.specifier ||
    compilerRuntimeImport.specifier !== specifiers[0] ||
    capturedSpecifier(directory, entryPath, bridgeSpecifier) !== framework.bridgePath ||
    capturedSpecifier(directory, entryPath, factorySpecifier) !== framework.factoryPath ||
    capturedSpecifier(directory, entryPath, importerSpecifier) !== route.importerArtifactPath ||
    capturedSpecifier(directory, entryPath, routeSpecifier) !== route.routeArtifactPath
  )
    throw new TypeError(
      "The pre-row entries imports differ from their authenticated source modules",
    );

  assertNativeStaticEntriesEntryProgram(
    entryPath,
    source,
    bridgeSpecifier,
    factorySpecifier,
    importerSpecifier,
    routeSpecifier,
    framework.preRowEvidence.buildIdentity,
    projectPolicy,
    maxBoundaryCount,
    compilerRuntimeImport,
  );
  validateNativeModuleClosureRoots(
    [entryPath],
    files,
    directory,
    policy,
    framework,
    framework.preRowEvidence.compilerRuntimeImport,
  );
}

/** @internal Parse literal ESM dependencies and named exports from one source string. */
export function inspectNativeModule(
  filename: string,
  source: string,
  lang: "js" | "ts" = "js",
): NativeModuleInspection {
  const parsed = parseSync(filename, source, {
    astType: "js",
    lang,
    range: false,
    sourceType: "module",
  });

  if (parsed.errors.length)
    throw new TypeError(`Captured native module has invalid JavaScript syntax: ${filename}`);

  const specifiers: string[] = [];
  const localNames = new Set<string>();
  const reExports = new Map<
    string,
    { readonly importedName: string; readonly specifier: string }
  >();
  const add = (source: unknown): void => {
    if (
      !source ||
      typeof source !== "object" ||
      (source as { type?: unknown }).type !== "Literal" ||
      typeof (source as { value?: unknown }).value !== "string"
    )
      throw new TypeError(`Native module ${filename} has a non-literal module import`);

    specifiers.push((source as { value: string }).value);
  };
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object") return;

    if (Array.isArray(value)) {
      for (const child of value) visit(child);

      return;
    }

    const node = value as Record<string, unknown>;

    if (node.type === "ImportDeclaration") add(node.source);
    else if (node.type === "ExportAllDeclaration" || node.type === "ExportNamedDeclaration") {
      if (node.source !== undefined && node.source !== null) add(node.source);
    } else if (node.type === "ImportExpression") {
      if (node.options !== undefined && node.options !== null)
        throw new TypeError(`Native module ${filename} uses unsupported import options`);

      add(node.source);
    } else if (
      node.type === "CallExpression" &&
      node.callee &&
      typeof node.callee === "object" &&
      (node.callee as { type?: unknown }).type === "Identifier" &&
      (node.callee as { name?: unknown }).name === "require"
    )
      throw new TypeError(`Native module ${filename} uses require() outside its ESM closure`);

    if (Array.isArray(node.attributes) && node.attributes.length)
      throw new TypeError(`Native module ${filename} uses unsupported import attributes`);

    for (const child of Object.values(node)) visit(child);
  };

  visit(parsed.program.body);

  for (const item of parsed.program.body as unknown as readonly Record<string, unknown>[]) {
    if (item.type !== "ExportNamedDeclaration") continue;

    const sourceSpecifier = literalString(item.source);
    const declaration = item.declaration;

    if (declaration && typeof declaration === "object")
      for (const name of declarationNames(declaration as Record<string, unknown>))
        localNames.add(name);

    if (!Array.isArray(item.specifiers)) continue;

    for (const candidate of item.specifiers) {
      if (candidate === null || typeof candidate !== "object") continue;

      const specifier = candidate as Record<string, unknown>;
      const exportedName = identifierName(specifier.exported);
      const importedName = identifierName(specifier.local);

      if (!exportedName || !importedName) continue;

      if (sourceSpecifier === undefined) localNames.add(exportedName);
      else reExports.set(exportedName, { importedName, specifier: sourceSpecifier });
    }
  }

  return { program: parsed.program, specifiers, exports: { localNames, reExports } };
}

/** Reconstruct Workerd's exact literal-only redirects from independently resolved destinations. */
export function rewriteNativeWorkerdSpecifiers(
  filename: string,
  source: string,
  destinations: ReadonlyMap<string, string>,
): string {
  const parsed = parseSync(filename, source, {
    astType: "js",
    lang: "js",
    range: true,
    sourceType: "module",
  });

  if (parsed.errors.length)
    throw new TypeError("Installed Workerd module has invalid syntax: " + filename);

  const edits: { start: number; end: number; replacement: string }[] = [];
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object") return;

    if (Array.isArray(value)) {
      for (const child of value) visit(child);
      return;
    }

    const node = value as Record<string, unknown>;

    if (
      node.type === "ImportDeclaration" ||
      node.type === "ExportAllDeclaration" ||
      node.type === "ExportNamedDeclaration" ||
      node.type === "ImportExpression"
    ) {
      if (
        node.type !== "ExportNamedDeclaration" ||
        (node.source !== undefined && node.source !== null)
      ) {
        for (const attributes of [node.attributes, node.assertions])
          if (
            attributes !== undefined &&
            attributes !== null &&
            (!Array.isArray(attributes) || attributes.length > 0)
          )
            throw new TypeError("Installed Workerd module uses import attributes: " + filename);

        if (node.type === "ImportExpression" && node.options !== undefined && node.options !== null)
          throw new TypeError("Installed Workerd module uses import options: " + filename);

        const literal = node.source as
          | { value?: unknown; start?: unknown; end?: unknown }
          | undefined;

        if (
          typeof literal?.value !== "string" ||
          typeof literal.start !== "number" ||
          typeof literal.end !== "number" ||
          literal.start < 0 ||
          literal.end <= literal.start ||
          literal.end > source.length
        )
          throw new TypeError("Installed Workerd module has an unbounded import: " + filename);

        const target = destinations.get(literal.value);

        if (target === undefined)
          throw new TypeError(
            "Installed Workerd import has no verified destination: " + literal.value,
          );

        edits.push({ start: literal.start, end: literal.end, replacement: JSON.stringify(target) });
      }
    }

    for (const child of Object.values(node)) visit(child);
  };

  visit(parsed.program.body);
  let result = source;
  let boundary = source.length;

  for (const edit of edits.sort((left, right) => right.start - left.start)) {
    if (edit.end > boundary)
      throw new TypeError("Installed Workerd imports have overlapping ranges: " + filename);

    result = result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
    boundary = edit.start;
  }

  return result;
}

/** Read only the candidate first composition literal from the checked request source. */
export function readNativeRequestFirstComposition(filename: string, source: string): string {
  const program = inspectNativeModule(filename, source, "ts").program as {
    readonly body?: readonly Record<string, unknown>[];
  };
  const declarations = (program.body ?? []).flatMap((node) => {
    if (
      node.type !== "ExportNamedDeclaration" ||
      !node.declaration ||
      typeof node.declaration !== "object"
    )
      return [];

    const declaration = node.declaration as Record<string, unknown>;

    return declaration.type === "FunctionDeclaration" &&
      identifierName(declaration.id) === "createEntryInput"
      ? [declaration]
      : [];
  });

  if (declarations.length !== 1)
    throw new TypeError("The checked request source has no unique entry input");

  const factoryBody = declarations[0]!.body as {
    readonly body?: readonly Record<string, unknown>[];
  };
  const returns = (factoryBody?.body ?? []).filter((node) => node.type === "ReturnStatement");
  const returned =
    returns.length === 1 ? (returns[0]!.argument as Record<string, unknown>) : undefined;

  if (returned?.type !== "ObjectExpression" || !Array.isArray(returned.properties))
    throw new TypeError("The checked request source has no unique input record");

  const loaders = (returned.properties as readonly Record<string, unknown>[]).filter(
    (node) =>
      node.type === "Property" &&
      node.computed !== true &&
      identifierName(node.key) === "loadComposition",
  );
  const loader = loaders.length === 1 ? (loaders[0]!.value as Record<string, unknown>) : undefined;
  const body = loader?.body as
    | { readonly type?: unknown; readonly body?: readonly Record<string, unknown>[] }
    | undefined;
  const statements = body?.body;

  if (
    loader?.type !== "ArrowFunctionExpression" ||
    body?.type !== "BlockStatement" ||
    !Array.isArray(statements) ||
    statements.length !== 2 ||
    statements[0]!.type !== "VariableDeclaration" ||
    statements[1]!.type !== "SwitchStatement"
  )
    throw new TypeError("The checked request source lost its ordered composition switch");

  const declarationsInKey = statements[0]!.declarations;
  const key =
    Array.isArray(declarationsInKey) && declarationsInKey.length === 1
      ? identifierName((declarationsInKey[0] as Record<string, unknown>).id)
      : undefined;

  if (!key || identifierName(statements[1]!.discriminant) !== key)
    throw new TypeError("The checked composition switch lost its route key");

  const cases = statements[1]!.cases;

  if (!Array.isArray(cases) || cases.length < 2)
    throw new TypeError("The checked composition switch has no first case");

  const first = cases[0] as Record<string, unknown>;
  const consequent = first.consequent;
  const returnedCase =
    Array.isArray(consequent) && consequent.length === 1
      ? (consequent[0] as Record<string, unknown>)
      : undefined;
  const imported = returnedCase?.argument as Record<string, unknown> | undefined;
  const specifier =
    imported?.type === "ImportExpression" ? literalString(imported.source) : undefined;

  if (
    !literalString(first.test) ||
    returnedCase?.type !== "ReturnStatement" ||
    !specifier ||
    (!specifier.startsWith("./") && !specifier.startsWith("../"))
  )
    throw new TypeError("The checked request source has no literal first composition import");

  return specifier;
}

/** Return every literal ESM import in source order after validating its syntax. */
export function nativeModuleSpecifiers(filename: string, source: string): readonly string[] {
  return inspectNativeModule(filename, source).specifiers;
}

/** Match the generated static entry wrapper after its authenticated compiler Runtime import is removed. */
export function assertNativeStaticEntryProgram(
  filename: string,
  source: string,
  bridgeSpecifier: string,
  factorySpecifier: string,
  plansSpecifier: string,
  staticRuntimeSpecifier: string,
  buildIdentity: string,
  compilerRuntimeSpecifier?: string,
): void {
  const expectedSource = [
    "import * as bridge from " + JSON.stringify(bridgeSpecifier) + ";",
    "let constructEntry;",
    "const createInput = async (startupImports) => {",
    "  const [factory, plansModule, staticRuntime] = await Promise.all([",
    '    startupImports.start("request-input", () => import(' +
      JSON.stringify(factorySpecifier) +
      ")),",
    '    startupImports.start("plans", () => import(' + JSON.stringify(plansSpecifier) + ")),",
    '    startupImports.start("hosting-runtime", () => import(' +
      JSON.stringify(staticRuntimeSpecifier) +
      ")),",
    "  ]);",
    "  const plans = plansModule.plans;",
    "  if (!Array.isArray(plans) || plans.length !== 1)",
    '    throw new TypeError("The static entry requires exactly one captured bootstrap plan");',
    "  const bootstrap = plans[0];",
    "  if (!bootstrap || bootstrap.buildIdentity !== " + JSON.stringify(buildIdentity) + ")",
    '    throw new TypeError("The static bootstrap plan belongs to a different build identity");',
    "  constructEntry = async (input, pair) => {",
    "    const staticInput = {",
    "      ...input,",
    "      nativeRuntime: bridge.__hesperia_native_owner_v1,",
    "      moduleCustody: bridge.moduleCustody,",
    "      closureBindings: pair,",
    "    };",
    "    const entry = staticRuntime.createFilesystemStaticServerEntry(staticInput);",
    "    return { entry, companion: staticRuntime.filesystemStaticServerEntryOwner(entry) };",
    "  };",
    "  return factory.createEntryInput(bootstrap);",
    "};",
    "const entry = await bridge.createEntry(",
    "  createInput,",
    "  bridge.entryCapability,",
    "  async (input, pair) => {",
    "    if (!constructEntry)",
    '      throw new TypeError("The captured static Hosting factory was not initialized");',
    "    return constructEntry(input, pair);",
    "  },",
    ");",
    "export default entry;",
    "export const __hesperia_native_entry_owner_v1 = bridge.ownerForEntry(entry);",
  ].join("\n");
  const actual = inspectNativeModule(filename, source);
  const expected = inspectNativeModule(filename, expectedSource);
  const program = actual.program as { readonly body?: unknown };
  const body = program.body;

  if (!Array.isArray(body))
    throw new TypeError("Captured static entry has no executable Program body");

  const retained =
    compilerRuntimeSpecifier === undefined
      ? body
      : body.filter((raw) => {
          if (!raw || typeof raw !== "object") return true;

          const node = raw as Record<string, unknown>;

          return (
            node.type !== "ImportDeclaration" ||
            literalString(node.source) !== compilerRuntimeSpecifier
          );
        });

  if (!sameProgram({ ...program, body: retained }, expected.program))
    throw new TypeError("Captured static entry does not retain its exact generated value flow");
}

/**
 * Require the exact generated pre-row entries Program.
 *
 * @param filename - Captured static entries module path.
 * @param source - Authenticated compiled ESM source.
 * @param bridgeSpecifier - Exact native-owner bridge import.
 * @param factorySpecifier - Exact installed Hosting producer import.
 * @param entriesImporterSpecifier - Same-session generated entries importer import.
 * @param routeSpecifier - Original authored route module import.
 * @param buildIdentity - Identity bound to the actual Native bridge.
 * @param projectPolicy - Frozen project policy embedded in the generated source.
 * @param maxBoundaryCount - Target boundary limit embedded in the generated source.
 * @param compilerRuntimeImport - Exact source-bound compiler-generated Runtime edge.
 * @throws TypeError when the Program or any fixed input differs.
 * @internal
 */
export function assertNativeStaticEntriesEntryProgram(
  filename: string,
  source: string,
  bridgeSpecifier: string,
  factorySpecifier: string,
  entriesImporterSpecifier: string,
  routeSpecifier: string,
  buildIdentity: string,
  projectPolicy: unknown,
  maxBoundaryCount: number,
  compilerRuntimeImport: NativeStaticEntriesCompilerRuntimeImportV1,
): void {
  if (
    typeof buildIdentity !== "string" ||
    buildIdentity.length === 0 ||
    compilerRuntimeImport.namespace !== "_$" ||
    compilerRuntimeImport.preparedEdge.kind !== "compiler-generated" ||
    compilerRuntimeImport.preparedEdge.importer !== compilerRuntimeImport.entryFilename ||
    compilerRuntimeImport.preparedEdge.specifier !== compilerRuntimeImport.specifier ||
    !Number.isSafeInteger(maxBoundaryCount) ||
    maxBoundaryCount <= 0
  )
    throw new TypeError(
      "The static entries Program requires its captured build and boundary limits",
    );

  const projectPolicySource = JSON.stringify(projectPolicy);

  if (projectPolicySource === undefined)
    throw new TypeError("The static entries project policy must be literal JSON data");

  const expectedSource = [
    "import * as _$ from " + JSON.stringify(compilerRuntimeImport.specifier) + ";",
    "import * as bridge from " + JSON.stringify(bridgeSpecifier) + ";",
    "let constructEntry;",
    "const projectPolicy = Object.freeze(" + projectPolicySource + ");",
    "const maxBoundaryCount = " + maxBoundaryCount + ";",
    "const createInput = async (startupImports) => {",
    "  const [factory, routeImporterNamespace, routeNamespace] = await Promise.all([",
    '    startupImports.start("hosting-runtime", () => import(' +
      JSON.stringify(factorySpecifier) +
      ")),",
    '    startupImports.start("entries-importer", () => import(' +
      JSON.stringify(entriesImporterSpecifier) +
      ")),",
    '    startupImports.start("route", () => import(' + JSON.stringify(routeSpecifier) + ")),",
    "  ]);",
    "  constructEntry = async (input, pair) => {",
    "    const staticInput = {",
    "      ...input,",
    "      nativeRuntime: bridge.__hesperia_native_owner_v1,",
    "      moduleCustody: bridge.moduleCustody,",
    "      closureBindings: pair,",
    "    };",
    "    const entry = factory.createFilesystemStaticEntriesEntry(staticInput);",
    "    return { entry, companion: factory.filesystemStaticEntriesEntryOwner(entry) };",
    "  };",
    "  return {",
    "    buildIdentity: " + JSON.stringify(buildIdentity) + ",",
    "    projectPolicy,",
    "    maxBoundaryCount,",
    "    routeImporterNamespace,",
    "    routeNamespace,",
    "  };",
    "};",
    "const entry = await bridge.createEntry(",
    "  createInput,",
    "  bridge.entryCapability,",
    "  async (input, pair) => {",
    "    if (!constructEntry)",
    '      throw new TypeError("The captured static Hosting factory was not initialized");',
    "    return constructEntry(input, pair);",
    "  },",
    ");",
    "export default entry;",
    "export const __hesperia_native_entry_owner_v1 = bridge.ownerForEntry(entry);",
  ].join("\n");
  const actual = inspectNativeModule(filename, source);
  const expected = inspectNativeModule(filename, expectedSource);

  if (!sameProgram(actual.program, expected.program))
    throw new TypeError(
      "Captured static entries entry does not retain its exact generated Program",
    );
}

/** Match the finite static entry source and its compiler-emitted JavaScript Program. */
export function assertNativeStaticBuildEntryProgram(
  filename: string,
  typedSource: string,
  emittedSource: string,
  bridgeSpecifier: string,
  inputSpecifier: string,
  plansSpecifier: string,
  staticRuntimeSpecifier: string,
  buildIdentity: string,
  renderIdentity: string,
  compilerRuntimeSpecifier: string,
): void {
  if (!buildIdentity || !renderIdentity || !compilerRuntimeSpecifier)
    throw new TypeError(
      "Finite static entry requires its captured build, render and Runtime identities",
    );

  const identityGuard = [
    "  if (",
    "    population.version !== 1 ||",
    "    population.buildIdentity !== " + JSON.stringify(buildIdentity) + " ||",
    "    population.renderIdentity !== " + JSON.stringify(renderIdentity) + " ||",
    "    population.plans !== plansModule.plans",
    "  )",
    '    throw new TypeError("The finite static population differs from its captured graph module");',
  ];
  const typedSourceLines = [
    "import * as bridge from " + JSON.stringify(bridgeSpecifier) + ";",
    "",
    "import type { createFilesystemStaticServerEntry, filesystemStaticServerEntryOwner, FilesystemStaticBuildServerEntryInputV1 } from " +
      JSON.stringify(staticRuntimeSpecifier) +
      ";",
    'import type { ClosedClosureBindingsV1 } from "hesperia/runtime";',
    "",
    "type StaticInput = FilesystemStaticBuildServerEntryInputV1;",
    'type DeferredStaticInput = Omit<StaticInput, "nativeRuntime" | "moduleCustody" | "closureBindings">;',
    "type StaticEntry = ReturnType<typeof createFilesystemStaticServerEntry>;",
    "type StaticOwner = ReturnType<typeof filesystemStaticServerEntryOwner>;",
    "",
    "let constructEntry: ((input: DeferredStaticInput, pair: ClosedClosureBindingsV1) => Promise<{ readonly entry: StaticEntry; readonly companion: StaticOwner }>) | undefined;",
    "const createInput = async (startupImports: Parameters<Parameters<typeof bridge.createEntry>[0]>[0]): Promise<DeferredStaticInput> => {",
    "  const [factory, plansModule, staticRuntime] = await Promise.all([",
    '    startupImports.start("request-input", () => import(' +
      JSON.stringify(inputSpecifier) +
      ")),",
    '    startupImports.start("plans", () => import(' + JSON.stringify(plansSpecifier) + ")),",
    '    startupImports.start("hosting-runtime", () => import(' +
      JSON.stringify(staticRuntimeSpecifier) +
      ")),",
    "  ]);",
    "  const population = plansModule.population;",
    ...identityGuard,
    "  constructEntry = async (input: DeferredStaticInput, pair: ClosedClosureBindingsV1) => {",
    "    const staticInput: StaticInput = {",
    "      ...input,",
    "      nativeRuntime: bridge.__hesperia_native_owner_v1,",
    "      moduleCustody: bridge.moduleCustody,",
    "      closureBindings: pair,",
    "    };",
    "    const entry = staticRuntime.createFilesystemStaticServerEntry(staticInput);",
    "    return { entry, companion: staticRuntime.filesystemStaticServerEntryOwner(entry) };",
    "  };",
    "  return factory.createEntryInput(population);",
    "};",
    "const entry = await bridge.createEntry(",
    "  createInput,",
    "  bridge.entryCapability,",
    "  async (input: DeferredStaticInput, pair: ClosedClosureBindingsV1) => {",
    "    if (!constructEntry)",
    '      throw new TypeError("The captured static Hosting factory was not initialized");',
    "    return constructEntry(input, pair);",
    "  },",
    ");",
    "",
    "export default entry;",
    "export const __hesperia_native_entry_owner_v1 = bridge.ownerForEntry(entry);",
    "",
  ];
  const expectedTypedSource = typedSourceLines.join("\n");
  const actualTypedProgram = inspectNativeModule(filename, typedSource, "ts").program;
  const expectedTypedProgram = inspectNativeModule(filename, expectedTypedSource, "ts").program;

  if (!sameProgram(actualTypedProgram, expectedTypedProgram))
    throw new TypeError("Finite static entry TypeScript differs from its exact generated Program");

  const emittedSourceLines = [
    "import * as _$ from " + JSON.stringify(compilerRuntimeSpecifier) + ";",
    "import * as bridge from " + JSON.stringify(bridgeSpecifier) + ";",
    "",
    "let constructEntry;",
    "const createInput = async (startupImports) => {",
    "  const [factory, plansModule, staticRuntime] = await Promise.all([",
    '    startupImports.start("request-input", () => import(' +
      JSON.stringify(inputSpecifier) +
      ")),",
    '    startupImports.start("plans", () => import(' + JSON.stringify(plansSpecifier) + ")),",
    '    startupImports.start("hosting-runtime", () => import(' +
      JSON.stringify(staticRuntimeSpecifier) +
      ")),",
    "  ]);",
    "  const population = plansModule.population;",
    ...identityGuard,
    "  constructEntry = async (input, pair) => {",
    "    const staticInput = {",
    "      ...input,",
    "      nativeRuntime: bridge.__hesperia_native_owner_v1,",
    "      moduleCustody: bridge.moduleCustody,",
    "      closureBindings: pair,",
    "    };",
    "    const entry = staticRuntime.createFilesystemStaticServerEntry(staticInput);",
    "    return { entry, companion: staticRuntime.filesystemStaticServerEntryOwner(entry) };",
    "  };",
    "  return factory.createEntryInput(population);",
    "};",
    "const entry = await bridge.createEntry(",
    "  createInput,",
    "  bridge.entryCapability,",
    "  async (input, pair) => {",
    "    if (!constructEntry)",
    '      throw new TypeError("The captured static Hosting factory was not initialized");',
    "    return constructEntry(input, pair);",
    "  },",
    ");",
    "",
    "export default entry;",
    "export const __hesperia_native_entry_owner_v1 = bridge.ownerForEntry(entry);",
    "",
  ].join("\n");
  const actualEmittedProgram = inspectNativeModule(filename, emittedSource).program;
  const expectedEmittedProgram = inspectNativeModule(filename, emittedSourceLines).program;

  if (!sameProgram(actualEmittedProgram, expectedEmittedProgram))
    throw new TypeError("Finite static entry emission differs from its exact generated Program");
}

/**
 * Compare a literal passive graph against the actual route input object it represents.
 *
 * @param filename - Diagnostic path for the captured plans module.
 * @param value - Actual routeRequest.inputs value from the selected bootstrap.
 * @param graphValue - Literal graph tuple retained by the generated plans source.
 * @throws TypeError when identity, descriptors, prototypes, or container contents differ.
 * @internal
 */
export function assertNativeStaticIdentityGraphMatches(
  filename: string,
  value: unknown,
  graphValue: unknown,
): void {
  const graph = nativeStaticGraphTuple(graphValue, 2, filename + " graph");
  const rootReference = nativeStaticGraphTuple(graph[0], 2, filename + " graph root");

  if (rootReference[0] !== "reference" || rootReference[1] !== 0)
    throw new TypeError("A static row input graph must have its record root at identity zero");

  if (!Array.isArray(graph[1]))
    throw new TypeError("A static row input graph must contain its ordered identity records");

  const records: readonly unknown[] = graph[1];
  const identities = new Map<object, number>();
  let nextIdentity = 0;

  const visitValue = (actual: unknown, encodedValue: unknown): void => {
    if (!Array.isArray(encodedValue))
      throw new TypeError("A static identity graph value must be a fixed tuple");

    const encoded: readonly unknown[] = encodedValue;
    const tag = encoded[0];

    if (actual === null) {
      if (encoded.length !== 1 || tag !== "null")
        throw new TypeError("A static identity graph null value differs from its source");

      return;
    }

    if (actual === undefined) {
      if (encoded.length !== 1 || tag !== "undefined")
        throw new TypeError("A static identity graph undefined value differs from its source");

      return;
    }

    if (typeof actual === "string") {
      if (encoded.length !== 2 || tag !== "string" || encoded[1] !== actual)
        throw new TypeError("A static identity graph string differs from its source");

      return;
    }

    if (typeof actual === "boolean") {
      if (encoded.length !== 2 || tag !== "boolean" || encoded[1] !== actual)
        throw new TypeError("A static identity graph boolean differs from its source");

      return;
    }

    if (typeof actual === "number") {
      if (encoded.length !== 2 || tag !== "number")
        throw new TypeError("A static identity graph number has an invalid tag");

      const encodedNumber = encoded[1];

      if (
        (encodedNumber === "NaN" && !Number.isNaN(actual)) ||
        (encodedNumber === "Infinity" && actual !== Number.POSITIVE_INFINITY) ||
        (encodedNumber === "-Infinity" && actual !== Number.NEGATIVE_INFINITY) ||
        (encodedNumber === "-0" && !Object.is(actual, -0)) ||
        (typeof encodedNumber === "number" && !Object.is(actual, encodedNumber)) ||
        (typeof encodedNumber !== "number" &&
          encodedNumber !== "NaN" &&
          encodedNumber !== "Infinity" &&
          encodedNumber !== "-Infinity" &&
          encodedNumber !== "-0")
      )
        throw new TypeError("A static identity graph number differs from its source");

      return;
    }

    if (typeof actual === "bigint") {
      if (encoded.length !== 2 || tag !== "bigint" || encoded[1] !== actual.toString())
        throw new TypeError("A static identity graph bigint differs from its source");

      return;
    }

    if (typeof actual !== "object")
      throw new TypeError("A static identity graph cannot represent this source value");

    if (
      encoded.length !== 2 ||
      tag !== "reference" ||
      typeof encoded[1] !== "number" ||
      !Number.isSafeInteger(encoded[1]) ||
      encoded[1] < 0
    )
      throw new TypeError("A static identity graph object reference is invalid");

    const index = encoded[1];

    if (identities.has(actual)) {
      if (identities.get(actual) !== index)
        throw new TypeError("A static identity graph does not retain an actual object alias");

      return;
    }

    if (index !== nextIdentity)
      throw new TypeError("A static identity graph changes its source traversal order");

    identities.set(actual, index);
    nextIdentity += 1;

    const recordValue = records[index];

    if (!Array.isArray(recordValue))
      throw new TypeError("A static identity graph omits a referenced object record");

    const record: readonly unknown[] = recordValue;
    const prototype = Object.getPrototypeOf(actual);
    const isArray = Array.isArray(actual) && prototype === Array.prototype;
    const isDate = prototype === Date.prototype;
    const isMap = prototype === Map.prototype;
    const isSet = prototype === Set.prototype;
    const kind = record[0];
    let baseValue: unknown;

    if (isArray) {
      if (
        record.length !== 4 ||
        kind !== "array" ||
        typeof record[1] !== "number" ||
        !Number.isSafeInteger(record[1]) ||
        record[1] < 0 ||
        typeof record[2] !== "boolean"
      )
        throw new TypeError("A static identity graph array record is invalid");

      const length = Object.getOwnPropertyDescriptor(actual, "length");

      if (
        !length ||
        !("value" in length) ||
        typeof length.value !== "number" ||
        length.value !== record[1] ||
        length.writable !== record[2]
      )
        throw new TypeError("A static identity graph array length differs from its source");

      baseValue = record[3];
    } else if (isDate) {
      if (record.length !== 3 || kind !== "date")
        throw new TypeError("A static identity graph date record is invalid");

      baseValue = record[2];
    } else if (isMap) {
      if (record.length !== 3 || kind !== "map" || !Array.isArray(record[1]))
        throw new TypeError("A static identity graph map record is invalid");

      baseValue = record[2];
    } else if (isSet) {
      if (record.length !== 3 || kind !== "set" || !Array.isArray(record[1]))
        throw new TypeError("A static identity graph set record is invalid");

      baseValue = record[2];
    } else if (prototype === null || prototype === Object.prototype) {
      if (
        record.length !== 3 ||
        kind !== "object" ||
        typeof record[1] !== "boolean" ||
        record[1] !== (prototype === null)
      )
        throw new TypeError("A static identity graph record prototype differs from its source");

      baseValue = record[2];
    } else {
      throw new TypeError("A static identity graph object has an unsupported source prototype");
    }

    const base = nativeStaticGraphTuple(baseValue, 2, filename + " object base");

    if (!Array.isArray(base[0]) || typeof base[1] !== "boolean")
      throw new TypeError("A static identity graph object base is invalid");

    const encodedProperties: readonly unknown[] = base[0];
    const actualKeys = Reflect.ownKeys(actual).filter((key) => !(isArray && key === "length"));

    if (encodedProperties.length !== actualKeys.length || Object.isExtensible(actual) !== base[1])
      throw new TypeError("A static identity graph property population or extensibility differs");

    for (let propertyIndex = 0; propertyIndex < actualKeys.length; propertyIndex += 1) {
      const actualKey = actualKeys[propertyIndex];
      const encodedPropertyValue = encodedProperties[propertyIndex];

      if (typeof actualKey !== "string")
        throw new TypeError("A static identity graph cannot retain symbol property keys");

      const encodedProperty = nativeStaticGraphTuple(
        encodedPropertyValue,
        5,
        filename + " property",
      );
      const descriptor = Object.getOwnPropertyDescriptor(actual, actualKey);

      if (
        !descriptor ||
        !("value" in descriptor) ||
        encodedProperty[0] !== actualKey ||
        typeof encodedProperty[2] !== "boolean" ||
        typeof encodedProperty[3] !== "boolean" ||
        typeof encodedProperty[4] !== "boolean" ||
        descriptor.enumerable !== encodedProperty[2] ||
        descriptor.configurable !== encodedProperty[3] ||
        descriptor.writable !== encodedProperty[4]
      )
        throw new TypeError("A static identity graph property descriptor differs from its source");

      visitValue(descriptor.value, encodedProperty[1]);
    }

    if (isDate) {
      visitValue(Date.prototype.getTime.call(actual), record[1]);
    } else if (isMap) {
      const encodedEntries = record[1];

      if (!Array.isArray(encodedEntries))
        throw new TypeError("A static identity graph map has no entry records");

      let entryIndex = 0;

      Map.prototype.forEach.call(actual, (entry: unknown, key: unknown) => {
        const encodedEntryValue = encodedEntries[entryIndex];

        if (encodedEntryValue === undefined)
          throw new TypeError("A static identity graph omits a map entry");

        const encodedEntry = nativeStaticGraphTuple(encodedEntryValue, 2, filename + " map entry");

        visitValue(key, encodedEntry[0]);
        visitValue(entry, encodedEntry[1]);
        entryIndex += 1;
      });

      if (entryIndex !== encodedEntries.length)
        throw new TypeError("A static identity graph adds map entries");
    } else if (isSet) {
      const encodedEntries = record[1];

      if (!Array.isArray(encodedEntries))
        throw new TypeError("A static identity graph has no set entry records");

      let entryIndex = 0;

      Set.prototype.forEach.call(actual, (entry: unknown) => {
        const encodedEntry = encodedEntries[entryIndex];

        if (encodedEntry === undefined)
          throw new TypeError("A static identity graph omits a set entry");

        visitValue(entry, encodedEntry);
        entryIndex += 1;
      });

      if (entryIndex !== encodedEntries.length)
        throw new TypeError("A static identity graph adds set entries");
    }
  };

  visitValue(value, graph[0]);

  if (nextIdentity !== records.length || identities.size !== records.length)
    throw new TypeError("A static identity graph contains unreferenced object records");
}

function nativeStaticGraphTuple(value: unknown, length: number, label: string): readonly unknown[] {
  if (!Array.isArray(value) || value.length !== length)
    throw new TypeError(label + " must be an exact tuple");

  const tuple: readonly unknown[] = value;

  return tuple;
}

function removeNativeProgramImport(program: unknown, specifier: string | undefined): unknown {
  if (specifier === undefined) return program;

  if (!isNativeDataRecord(program) || !Array.isArray(program.body))
    throw new TypeError("Captured native Program has no top-level body");

  const body: readonly unknown[] = program.body;
  const retained: unknown[] = [];
  let matches = 0;

  for (const item of body) {
    if (
      isNativeDataRecord(item) &&
      item.type === "ImportDeclaration" &&
      literalString(item.source) === specifier
    ) {
      matches += 1;
      continue;
    }

    retained.push(item);
  }

  if (matches !== 1)
    throw new TypeError(
      "Captured native Program must retain its one authenticated Compiler Runtime import",
    );

  return { ...program, body: retained };
}

function eraseNativeTypeSyntax(value: unknown): unknown {
  if (Array.isArray(value)) {
    const output: unknown[] = [];

    for (const child of value) {
      const erased = eraseNativeTypeSyntax(child);

      if (erased !== undefined) output.push(erased);
    }

    return output;
  }

  if (!isNativeDataRecord(value)) return value;

  if (
    value.type === "TSTypeAliasDeclaration" ||
    value.type === "TSInterfaceDeclaration" ||
    value.type === "TSDeclareFunction" ||
    value.type === "TSImportEqualsDeclaration" ||
    value.type === "TSModuleDeclaration" ||
    value.type === "ExportAssignment"
  )
    return undefined;

  if (value.type === "ImportDeclaration" && value.importKind === "type") return undefined;

  if (value.type === "ExportNamedDeclaration" && value.exportKind === "type") return undefined;

  if (value.type === "TSAsExpression" || value.type === "TSTypeAssertion")
    return eraseNativeTypeSyntax(value.expression);

  const output: Record<string, unknown> = {};

  for (const [key, child] of Object.entries(value)) {
    if (
      key === "typeAnnotation" ||
      key === "returnType" ||
      key === "typeParameters" ||
      key === "typeArguments" ||
      key === "superTypeParameters" ||
      key === "implements" ||
      key === "predicate"
    )
      continue;

    const erased = eraseNativeTypeSyntax(child);

    if (erased !== undefined) output[key] = erased;
  }

  return output;
}

function isNativeDataRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Verify the fixed static plans Program against its captured plans and actual input graphs.
 *
 * Checked TypeScript source uses the exact generated Program. Compiled and staged JavaScript is
 * compared after type erasure and the one independently authenticated Runtime import.
 *
 * @param filename - Checked or captured plans module path.
 * @param source - Checked, compiled, or staged plans source.
 * @param plans - Actual captured static bootstrap plans.
 * @param identityGraphs - Literal witnesses from the existing passive identity traversal.
 * @param language - Whether source is checked TypeScript or captured JavaScript.
 * @param compilerRuntimeSpecifier - Exact original or staged Compiler Runtime import, when present.
 * @throws TypeError when source, plan frames, graph witnesses, or actual route inputs differ.
 * @internal
 */
export function assertNativeStaticRowPlanModuleValue(
  filename: string,
  source: string,
  plans: readonly unknown[],
  identityGraphs: readonly unknown[],
  language: "ts" | "js",
  compilerRuntimeSpecifier?: string,
): void {
  if (plans.length !== identityGraphs.length)
    throw new TypeError("Static plan and identity graph populations differ");

  const frames = plans.map((plan) => nativeStaticPlanFrame(plan));

  for (let index = 0; index < plans.length; index += 1) {
    const plan = plans[index];
    const graph = identityGraphs[index];

    if (plan === undefined || graph === undefined)
      throw new TypeError("A static plan has no captured identity graph");

    assertNativeStaticIdentityGraphMatches(filename, nativeStaticPlanInput(plan), graph);
  }

  const framesSource = JSON.stringify(frames);
  const graphsSource = JSON.stringify(identityGraphs);

  if (framesSource === undefined || graphsSource === undefined)
    throw new TypeError("Static plan frames and identity graphs must be literal data");

  const expectedSource = nativeStaticRowPlanSource(framesSource, graphsSource);
  const expectedProgram = inspectNativeModule(filename, expectedSource, "ts").program;

  if (language === "ts") {
    const actualProgram = inspectNativeModule(filename, source, "ts").program;

    if (!sameProgram(actualProgram, expectedProgram))
      throw new TypeError("Checked static plans differ from their exact generated Program");

    return;
  }

  inspectNativeModule(filename, source);
  const actualProgram = inspectNativeModule(filename, source, "ts").program;
  const actualWithoutRuntime = removeNativeProgramImport(actualProgram, compilerRuntimeSpecifier);
  const actualJavaScript = eraseNativeTypeSyntax(actualWithoutRuntime);
  const expectedJavaScript = eraseNativeTypeSyntax(expectedProgram);

  if (!sameProgram(actualJavaScript, expectedJavaScript))
    throw new TypeError("Compiled static plans differ from their exact generated Program");
}

/** Verify the fixed finite plans Program and every graph against its actual route input. */
export function assertNativeStaticBuildPlanModuleValue(
  filename: string,
  source: string,
  population: FilesystemStaticBuildPopulationV1,
  identityGraphs: readonly unknown[],
  language: "ts" | "js",
  compilerRuntimeSpecifier?: string,
  populationGraph?: unknown,
): void {
  const plans = population.plans;

  if (plans.length !== identityGraphs.length)
    throw new TypeError("Finite static plans and identity graph populations differ");

  for (let index = 0; index < plans.length; index += 1) {
    const plan = plans[index];
    const graph = identityGraphs[index];

    if (plan === undefined || graph === undefined)
      throw new TypeError("A finite static plan has no captured input graph");

    assertNativeStaticIdentityGraphMatches(filename, nativeStaticPlanInput(plan), graph);
  }

  const framesSource = JSON.stringify(plans.map((plan) => nativeStaticPlanFrame(plan)));
  const graphsSource = JSON.stringify(identityGraphs);

  if (framesSource === undefined || graphsSource === undefined)
    throw new TypeError("Finite static plan frames and identity graphs must be literal data");

  const expectedSource = nativeStaticBuildPlanSource(
    framesSource,
    graphsSource,
    population,
    populationGraph,
  );
  const expectedProgram = inspectNativeModule(filename, expectedSource, "ts").program;

  if (language === "ts") {
    const actualProgram = inspectNativeModule(filename, source, "ts").program;

    if (!sameProgram(actualProgram, expectedProgram))
      throw new TypeError("Checked finite static plans differ from their exact generated Program");

    return;
  }

  if (compilerRuntimeSpecifier === undefined)
    throw new TypeError("Finite static plans require their authenticated compiler Runtime import");

  inspectNativeModule(filename, source);
  const actualProgram = inspectNativeModule(filename, source, "ts").program;
  const actualWithoutRuntime = removeNativeProgramImport(actualProgram, compilerRuntimeSpecifier);
  const actualJavaScript = eraseNativeTypeSyntax(actualWithoutRuntime);
  const expectedJavaScript = eraseNativeTypeSyntax(expectedProgram);

  if (!sameProgram(actualJavaScript, expectedJavaScript))
    throw new TypeError("Compiled finite static plans differ from their exact generated Program");
}

function nativeStaticBuildPlanSource(
  framesSource: string,
  graphsSource: string,
  population: FilesystemStaticBuildPopulationV1,
  populationGraph?: unknown,
): string {
  const legacySource = nativeStaticRowPlanSource(framesSource, graphsSource);
  const legacyImport =
    'import type { FilesystemStaticBootstrapPlanV1 } from "@hesperia/hosting/internal";';
  const finiteImport =
    'import type { FilesystemStaticBootstrapPlanV1, FilesystemStaticBuildPopulationV1 } from "@hesperia/hosting/internal";';

  if (!legacySource.startsWith(legacyImport + "\n"))
    throw new TypeError("The legacy static graph decoder lost its fixed Hosting type import");

  if (populationGraph !== undefined) {
    const marker = "const plans: readonly FilesystemStaticBootstrapPlanV1[] = Object.freeze(";
    const offset = legacySource.indexOf(marker);

    if (offset < 0 || legacySource.indexOf(marker, offset + 1) !== -1)
      throw new TypeError("The static graph decoder has no unique plans initializer");

    const prefix = legacySource.slice(0, offset).replace(legacyImport, finiteImport);

    return (
      prefix +
      [
        "const population: FilesystemStaticBuildPopulationV1 =",
        "  materializeStaticIdentityGraphV1(" +
          JSON.stringify(populationGraph) +
          ") as unknown as FilesystemStaticBuildPopulationV1;",
        "const plans = population.plans;",
        "export { plans, population };",
        "",
      ].join("\n")
    );
  }

  const headerRows = population.routes.map(
    (route) =>
      "    Object.freeze({ routeId: " +
      JSON.stringify(route.routeId) +
      ", rowCount: " +
      String(route.rowCount) +
      " }),",
  );
  const populationSource = [
    "const population: FilesystemStaticBuildPopulationV1 = Object.freeze({",
    "  version: 1,",
    "  buildIdentity: " + JSON.stringify(population.buildIdentity) + ",",
    "  renderIdentity: " + JSON.stringify(population.renderIdentity) + ",",
    "  routes: Object.freeze([",
    ...headerRows,
    "  ]),",
    "  plans,",
    "});",
    "export { population };",
    "",
  ].join("\n");
  const sourceWithoutFinalNewline = legacySource.slice(0, -1);

  return sourceWithoutFinalNewline.replace(legacyImport, finiteImport) + "\n" + populationSource;
}
function nativeStaticPlanFrame(plan: unknown): unknown {
  if (!isNativeDataRecord(plan) || !isNativeDataRecord(plan.routeRequest))
    throw new TypeError("A captured static plan must retain its route request record");

  const routeRequest = plan.routeRequest;

  if (!Object.hasOwn(routeRequest, "inputs"))
    throw new TypeError("A captured static plan omits its actual route input graph");

  const routeRequestFrame: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(routeRequest))
    if (key !== "inputs") routeRequestFrame[key] = value;

  const frame: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(plan))
    frame[key] = key === "routeRequest" ? routeRequestFrame : value;

  return frame;
}

function nativeStaticPlanInput(plan: unknown): unknown {
  if (!isNativeDataRecord(plan) || !isNativeDataRecord(plan.routeRequest))
    throw new TypeError("A captured static plan must retain its route request record");

  if (!Object.hasOwn(plan.routeRequest, "inputs"))
    throw new TypeError("A captured static plan omits its actual route input graph");

  return plan.routeRequest.inputs;
}

function nativeStaticRowPlanSource(framesSource: string, graphsSource: string): string {
  return [
    'import type { FilesystemStaticBootstrapPlanV1 } from "@hesperia/hosting/internal";',
    "",
    'type StaticIdentityNumberV1 = number | "NaN" | "Infinity" | "-Infinity" | "-0";',
    "type StaticIdentityGraphValueV1 =",
    '  | readonly ["null"]',
    '  | readonly ["undefined"]',
    '  | readonly ["string", string]',
    '  | readonly ["boolean", boolean]',
    '  | readonly ["number", StaticIdentityNumberV1]',
    '  | readonly ["bigint", string]',
    '  | readonly ["reference", number];',
    "type StaticIdentityGraphPropertyV1 = readonly [",
    "  string,",
    "  StaticIdentityGraphValueV1,",
    "  boolean,",
    "  boolean,",
    "  boolean,",
    "];",
    "type StaticIdentityGraphBaseV1 = readonly [",
    "  readonly StaticIdentityGraphPropertyV1[],",
    "  boolean,",
    "];",
    "type StaticIdentityGraphMapEntryV1 = readonly [",
    "  StaticIdentityGraphValueV1,",
    "  StaticIdentityGraphValueV1,",
    "];",
    "type StaticIdentityGraphObjectV1 =",
    '  | readonly ["array", number, boolean, StaticIdentityGraphBaseV1]',
    '  | readonly ["date", StaticIdentityGraphValueV1, StaticIdentityGraphBaseV1]',
    "  | readonly [",
    '      "map",',
    "      readonly StaticIdentityGraphMapEntryV1[],",
    "      StaticIdentityGraphBaseV1,",
    "    ]",
    '  | readonly ["set", readonly StaticIdentityGraphValueV1[], StaticIdentityGraphBaseV1]',
    '  | readonly ["object", boolean, StaticIdentityGraphBaseV1];',
    "type StaticIdentityGraphV1 = readonly [",
    "  StaticIdentityGraphValueV1,",
    "  readonly StaticIdentityGraphObjectV1[],",
    "];",
    'type StaticPlanFrameV1 = Omit<FilesystemStaticBootstrapPlanV1, "routeRequest"> & {',
    '  readonly routeRequest: Omit<FilesystemStaticBootstrapPlanV1["routeRequest"], "inputs">;',
    "};",
    "const __hesperia_static_plan_frames_v1: readonly StaticPlanFrameV1[] = " + framesSource + ";",
    "const __hesperia_static_identity_graph_v1: readonly StaticIdentityGraphV1[] = " +
      graphsSource +
      ";",
    "",
    "function decodeStaticIdentityValueV1(",
    "  value: StaticIdentityGraphValueV1,",
    "  objects: readonly object[],",
    "): unknown {",
    "  switch (value[0]) {",
    '    case "null":',
    "      return null;",
    '    case "undefined":',
    "      return undefined;",
    '    case "string":',
    '    case "boolean":',
    "      return value[1];",
    '    case "number":',
    '      if (value[1] === "NaN") return Number.NaN;',
    '      if (value[1] === "Infinity") return Number.POSITIVE_INFINITY;',
    '      if (value[1] === "-Infinity") return Number.NEGATIVE_INFINITY;',
    '      if (value[1] === "-0") return -0;',
    "      return value[1];",
    '    case "bigint":',
    "      return BigInt(value[1]);",
    '    case "reference": {',
    "      const target = objects[value[1]];",
    '      if (target === undefined) throw new TypeError("The captured static graph has an invalid reference");',
    "      return target;",
    "    }",
    "  }",
    "",
    '  throw new TypeError("The captured static graph has an unsupported value");',
    "}",
    "",
    "function createStaticIdentityObjectV1(record: StaticIdentityGraphObjectV1): object {",
    '  if (record[0] === "array") return new Array<unknown>(record[1]);',
    '  if (record[0] === "date") return new Date(0);',
    '  if (record[0] === "map") return new Map<unknown, unknown>();',
    '  if (record[0] === "set") return new Set<unknown>();',
    "",
    "  return record[1] ? Object.create(null) : {};",
    "}",
    "",
    "function staticIdentityBaseV1(",
    "  record: StaticIdentityGraphObjectV1,",
    "): StaticIdentityGraphBaseV1 {",
    '  return record[0] === "array" ? record[3] : record[2];',
    "}",
    "",
    "function materializeStaticIdentityGraphV1(",
    "  graph: StaticIdentityGraphV1,",
    "): Readonly<Record<string, unknown>> {",
    "  const rootValue = graph[0];",
    '  if (rootValue[0] !== "reference")',
    '    throw new TypeError("A static row input graph must have a record root");',
    "",
    "  const rootIndex = rootValue[1];",
    "  const rootDefinition = graph[1][rootIndex];",
    '  if (rootDefinition === undefined || rootDefinition[0] !== "object")',
    '    throw new TypeError("A static row input graph must have a plain record root");',
    "",
    "  const rootRecord: Record<string, unknown> = rootDefinition[1]",
    "    ? Object.create(null)",
    "    : {};",
    "  const objects: object[] = graph[1].map((record, index) =>",
    "    index === rootIndex ? rootRecord : createStaticIdentityObjectV1(record),",
    "  );",
    "",
    "  for (let index = 0; index < graph[1].length; index += 1) {",
    "    const record = graph[1][index];",
    "    const target = objects[index];",
    "    if (record === undefined || target === undefined)",
    '      throw new TypeError("The captured static graph is incomplete");',
    "",
    '    if (record[0] === "date") {',
    "      const time = decodeStaticIdentityValueV1(record[1], objects);",
    '      if (!(target instanceof Date) || typeof time !== "number")',
    '        throw new TypeError("The captured static date record is invalid");',
    "",
    "      target.setTime(time);",
    '    } else if (record[0] === "map") {',
    "      if (!(target instanceof Map))",
    '        throw new TypeError("The captured static map record is invalid");',
    "",
    "      for (const [key, value] of record[1])",
    "        target.set(",
    "          decodeStaticIdentityValueV1(key, objects),",
    "          decodeStaticIdentityValueV1(value, objects),",
    "        );",
    '    } else if (record[0] === "set") {',
    "      if (!(target instanceof Set))",
    '        throw new TypeError("The captured static set record is invalid");',
    "",
    "      for (const value of record[1])",
    "        target.add(decodeStaticIdentityValueV1(value, objects));",
    "    }",
    "",
    "    for (const [key, value, enumerable, configurable, writable] of",
    "      staticIdentityBaseV1(record)[0])",
    "      Object.defineProperty(target, key, {",
    "        value: decodeStaticIdentityValueV1(value, objects),",
    "        enumerable,",
    "        configurable,",
    "        writable,",
    "      });",
    "",
    '    if (record[0] === "array" && !record[2])',
    '      Object.defineProperty(target, "length", { writable: false });',
    "",
    "    if (!staticIdentityBaseV1(record)[1]) Object.preventExtensions(target);",
    "  }",
    "",
    "  return rootRecord;",
    "}",
    "",
    "const plans: readonly FilesystemStaticBootstrapPlanV1[] = Object.freeze(",
    "  __hesperia_static_plan_frames_v1.map(",
    "    (frame, index): FilesystemStaticBootstrapPlanV1 => {",
    "      const graph = __hesperia_static_identity_graph_v1[index];",
    '      if (graph === undefined) throw new TypeError("A captured static plan has no input graph");',
    "",
    "      return {",
    "        ...frame,",
    "        routeRequest: {",
    "          ...frame.routeRequest,",
    "          inputs: materializeStaticIdentityGraphV1(graph),",
    "        },",
    "      };",
    "    },",
    "  ),",
    ");",
    "",
    "export { plans };",
    "",
  ].join("\n");
}

/** Require the static composition to preserve its captured inputs and route identity. */
export function assertNativeStaticCompositionFrame(
  filename: string,
  source: string,
  routeId: string,
  expectedLayoutCount?: number,
): void {
  const actualProgram = inspectNativeModule(filename, source, "ts").program as {
    readonly body?: unknown;
  };
  const body = actualProgram.body;

  if (
    !Array.isArray(body) ||
    body.some((statement) => {
      if (!statement || typeof statement !== "object") return true;
      const type = (statement as Record<string, unknown>).type;

      return type !== "ImportDeclaration" && type !== "ExportNamedDeclaration";
    })
  )
    throw new TypeError("Static composition module has unexpected top-level executable statements");

  const exports = body.filter((statement) => {
    if (!statement || typeof statement !== "object") return false;
    return (statement as Record<string, unknown>).type === "ExportNamedDeclaration";
  });

  if (exports.length !== 1)
    throw new TypeError("Static composition must export exactly its checked render function");

  const exported = exports[0] as Record<string, unknown>;
  const declaration = exported.declaration as Record<string, unknown> | undefined;
  const declarations = declaration?.declarations;
  const variable = Array.isArray(declarations)
    ? (declarations[0] as Record<string, unknown> | undefined)
    : undefined;
  const renderFunction = variable?.init as Record<string, unknown> | undefined;

  if (
    exported.type !== "ExportNamedDeclaration" ||
    declaration?.type !== "VariableDeclaration" ||
    declaration.kind !== "const" ||
    !Array.isArray(declarations) ||
    declarations.length !== 1 ||
    !isIdentifier(variable?.id, "renderComposition") ||
    renderFunction?.type !== "ArrowFunctionExpression" ||
    renderFunction.async !== true
  )
    throw new TypeError("Static composition export differs from its checked render function");

  const params = renderFunction.params;

  if (
    !Array.isArray(params) ||
    params.length !== 6 ||
    !isIdentifier(params[0], "session") ||
    !isIdentifier(params[1], "plan") ||
    !isIdentifier(params[2], "inputs") ||
    !isIdentifier(params[3], "signal") ||
    !isIdentifier(params[4], "closureBindings") ||
    !isIdentifier(params[5], "routeLoadValues")
  )
    throw new TypeError(
      "Static composition has an incompatible generated signature; rebuild the application with the selected Hosting and Tooling packages",
    );

  const functionBody = renderFunction.body as Record<string, unknown> | undefined;
  const statements = functionBody?.body;
  const guard = Array.isArray(statements)
    ? (statements[0] as Record<string, unknown> | undefined)
    : undefined;
  const guardTest = guard?.test;

  if (guard?.type !== "IfStatement" || !guardTest || typeof guardTest !== "object")
    throw new TypeError("Static composition omits its exact route identity guard");

  const expectedLayoutProgram = inspectNativeModule(
    filename,
    "const value = plan.composition.layouts.length;",
    "ts",
  ).program as { readonly body?: unknown };
  const layoutStatement = Array.isArray(expectedLayoutProgram.body)
    ? (expectedLayoutProgram.body[0] as Record<string, unknown> | undefined)
    : undefined;
  const layoutDeclarations = layoutStatement?.declarations;
  const layoutDeclaration = Array.isArray(layoutDeclarations)
    ? (layoutDeclarations[0] as Record<string, unknown> | undefined)
    : undefined;
  const layoutExpression = layoutDeclaration?.init;
  const comparisons: Record<string, unknown>[] = [];
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object") return;

    if (Array.isArray(value)) {
      for (const child of value) visit(child);
      return;
    }

    const node = value as Record<string, unknown>;

    if (
      node.type === "BinaryExpression" &&
      node.operator === "!==" &&
      sameProgram(node.left, layoutExpression)
    )
      comparisons.push(node);

    for (const child of Object.values(node)) visit(child);
  };

  visit(guardTest);

  if (comparisons.length !== 1)
    throw new TypeError("Static composition route guard must compare one captured layout count");

  const layoutCountNode = comparisons[0]?.right;
  const layoutCount =
    layoutCountNode && typeof layoutCountNode === "object"
      ? (layoutCountNode as Record<string, unknown>).value
      : undefined;

  if (
    typeof layoutCount !== "number" ||
    !Number.isSafeInteger(layoutCount) ||
    layoutCount < 0 ||
    (expectedLayoutCount !== undefined && layoutCount !== expectedLayoutCount)
  )
    throw new TypeError("Static composition layout count differs from its selected route plans");

  const guardSource = [
    "if (plan.routeId !== " + JSON.stringify(routeId) + " ||",
    "  plan.composition.page.routeNodeId !== " + JSON.stringify(routeId) + " ||",
    "  plan.composition.layouts.length !== " + layoutCount + ")",
    '  throw new Error("The generated static composition does not match its captured route plan");',
  ].join("\n");
  const expectedGuardProgram = inspectNativeModule(filename, guardSource, "ts").program as {
    readonly body?: unknown;
  };
  const expectedGuard = Array.isArray(expectedGuardProgram.body)
    ? (expectedGuardProgram.body[0] as Record<string, unknown> | undefined)
    : undefined;

  if (
    expectedGuard?.type !== "IfStatement" ||
    !sameProgram(guard.test, expectedGuard.test) ||
    !sameProgram(guard.consequent, expectedGuard.consequent)
  )
    throw new TypeError("Static composition route guard differs from its exact route identity");

  const renderCallCount: Record<string, unknown>[] = [];
  const findRenderCalls = (value: unknown): void => {
    if (!value || typeof value !== "object") return;

    if (Array.isArray(value)) {
      for (const child of value) findRenderCalls(child);
      return;
    }

    const node = value as Record<string, unknown>;
    const callee = node.callee;

    if (node.type === "CallExpression" && isIdentifier(callee, "renderFilesystemComposition"))
      renderCallCount.push(node);

    for (const child of Object.values(node)) findRenderCalls(child);
  };

  findRenderCalls(renderFunction);

  if (renderCallCount.length !== 1)
    throw new TypeError("Static composition must render through its one captured static frame");

  const renderArguments = renderCallCount[0]?.arguments;
  const renderConfiguration = Array.isArray(renderArguments)
    ? (renderArguments[1] as Record<string, unknown> | undefined)
    : undefined;
  const configurationProperties = renderConfiguration?.properties;

  if (renderConfiguration?.type !== "ObjectExpression" || !Array.isArray(configurationProperties))
    throw new TypeError("Static composition call has no data configuration frame");

  const propertyValue = (object: Record<string, unknown>, name: string): unknown => {
    const properties = object.properties;

    if (!Array.isArray(properties)) return undefined;
    const matches = properties.filter((raw) => {
      if (!raw || typeof raw !== "object") return false;
      return identifierName((raw as Record<string, unknown>).key) === name;
    });

    if (matches.length !== 1) return undefined;
    return (matches[0] as Record<string, unknown>).value;
  };
  const staticFrame = propertyValue(renderConfiguration, "staticFrame");
  const pageValue = propertyValue(renderConfiguration, "page");
  const pageProperties =
    pageValue && typeof pageValue === "object"
      ? propertyValue(pageValue as Record<string, unknown>, "props")
      : undefined;
  const expectedFrameProgram = inspectNativeModule(
    filename,
    "const value = { executionContext: plan.executionContext, plan, staticResumeBinding: plan.staticResumeBinding, inputs };",
    "ts",
  ).program as { readonly body?: unknown };
  const expectedFrameStatement = Array.isArray(expectedFrameProgram.body)
    ? (expectedFrameProgram.body[0] as Record<string, unknown> | undefined)
    : undefined;
  const frameDeclarationRows = expectedFrameStatement?.declarations;
  const expectedFrame = Array.isArray(frameDeclarationRows)
    ? (frameDeclarationRows[0] as Record<string, unknown> | undefined)?.init
    : undefined;
  const expectedPropsProgram = inspectNativeModule(
    filename,
    'const props = (_inputs, staticInputs) => { if (staticInputs === undefined) throw new TypeError("A static Page requires its captured plain inputs"); return { inputs: staticInputs }; };',
    "ts",
  ).program as { readonly body?: unknown };
  const expectedPropsStatement = Array.isArray(expectedPropsProgram.body)
    ? (expectedPropsProgram.body[0] as Record<string, unknown> | undefined)
    : undefined;
  const expectedPropsRows = expectedPropsStatement?.declarations;
  const expectedProps = Array.isArray(expectedPropsRows)
    ? (expectedPropsRows[0] as Record<string, unknown> | undefined)?.init
    : undefined;

  if (
    staticFrame === undefined ||
    !sameProgram(staticFrame, expectedFrame) ||
    pageProperties === undefined ||
    !sameProgram(pageProperties, expectedProps)
  )
    throw new TypeError(
      "Static composition changed its requestless binding frame or passive page inputs",
    );
}

/** Require the exact finite static input module, route roster, and composition imports. */
export function assertNativeStaticBuildInputFactory(
  filename: string,
  source: string,
  population: FilesystemStaticBuildPopulationV1,
  manifest: unknown,
  projectPolicy: unknown,
  maxBoundaryCount: number,
  compositionSpecifiers: readonly string[],
  routeModuleSpecifiers: readonly (string | undefined)[],
  language: "ts" | "js",
  compilerRuntimeSpecifier?: string,
  routeHeaders?: NativeStaticRouteHeaderCaptureV1,
  staticLoads?: NativeStaticLoadCaptureV1,
): void {
  const routeIds = population.routes.map((route) => route.routeId);

  if (
    routeIds.length !== compositionSpecifiers.length ||
    routeIds.length !== routeModuleSpecifiers.length ||
    new Set(routeIds).size !== routeIds.length ||
    !Number.isSafeInteger(maxBoundaryCount) ||
    maxBoundaryCount <= 0
  )
    throw new TypeError(
      "Finite static input factory requires one exact composition per declared route",
    );

  const manifestSource = JSON.stringify(manifest);
  const projectPolicySource = JSON.stringify(projectPolicy);
  const routeIdsSource = JSON.stringify(routeIds);

  if (
    manifestSource === undefined ||
    projectPolicySource === undefined ||
    routeIdsSource === undefined
  )
    throw new TypeError("Finite static input factory values must be literal JSON data");

  const routeModuleImports: string[] = [];
  const routeModuleRows = routeIds.map((routeId, index) => {
    const specifier = routeModuleSpecifiers[index];

    if (specifier === undefined)
      return "Object.freeze({ routeId: " + JSON.stringify(routeId) + ', kind: "scanner-absent" })';

    if (!specifier.startsWith("./") && !specifier.startsWith("../"))
      throw new TypeError("Finite static route imports must be captured relative paths");

    const namespaceIdentifier = "__hesperiaStaticRoute" + index;

    routeModuleImports.push(
      "import * as " + namespaceIdentifier + " from " + JSON.stringify(specifier) + ";",
    );

    return (
      "Object.freeze({ routeId: " +
      JSON.stringify(routeId) +
      ', kind: "route", routeNamespace: ' +
      namespaceIdentifier +
      " })"
    );
  });
  const loadCases = routeIds.map((routeId, index) => {
    const specifier = compositionSpecifiers[index];

    if (specifier === undefined || (!specifier.startsWith("./") && !specifier.startsWith("../")))
      throw new TypeError("Finite static composition imports must be captured relative paths");

    return (
      "        case " +
      JSON.stringify(routeId) +
      ": return import(" +
      JSON.stringify(specifier) +
      ");"
    );
  });
  const headerParts = routeHeaders
    ? nativeStaticRouteHeaderFactoryParts(filename, routeIds, routeHeaders)
    : undefined;
  const staticLoadParts = staticLoads
    ? nativeStaticLoadFactoryCases(filename, routeIds, compositionSpecifiers, staticLoads)
    : undefined;
  const expectedSource = [
    'import type { FilesystemStaticBuildPopulationV1, FilesystemStaticBuildServerEntryInputV1 } from "@hesperia/hosting/internal";',
    ...routeModuleImports,
    ...(headerParts?.imports ?? []),
    'type StaticDeferredInput = Omit<FilesystemStaticBuildServerEntryInputV1, "nativeRuntime" | "moduleCustody" | "closureBindings">;',
    "const manifest = " + manifestSource + " as const;",
    "const projectPolicy = " + projectPolicySource + " as const;",
    "const routeIds = " + routeIdsSource + " as const;",
    "const routeModules = Object.freeze([",
    ...routeModuleRows.map((row) => "  " + row + ","),
    "] as const);",
    ...(headerParts
      ? ["const routeHeaderPrograms = Object.freeze([", ...headerParts.programs, "]);"]
      : []),
    "",
    "export function createEntryInput(population: FilesystemStaticBuildPopulationV1): StaticDeferredInput {",
    "  if (",
    "    population.version !== 1 ||",
    "    population.buildIdentity !== " + JSON.stringify(population.buildIdentity) + " ||",
    "    population.renderIdentity !== " + JSON.stringify(population.renderIdentity) + " ||",
    "    !Array.isArray(population.routes) ||",
    "    population.routes.length !== routeIds.length ||",
    "    population.routes.some((route, index) => route.routeId !== routeIds[index])",
    "  )",
    '    throw new TypeError("The finite static route roster differs from its captured input factory");',
    "",
    "  return {",
    "    manifest,",
    "    population,",
    "    projectPolicy,",
    "    routeModules,",
    ...(headerParts ? ["    routeHeaderPrograms,"] : []),
    "    maxBoundaryCount: " + maxBoundaryCount + ",",
    "    loadComposition: " +
      (staticLoadParts?.hasActions ? "async " : "") +
      "(routeId: string) => {",
    "      switch (routeId) {",
    ...(staticLoadParts?.hasActions
      ? staticLoadParts.cases.flatMap((item) => item.split("\n").map((line) => "        " + line))
      : loadCases),
    '        default: throw new TypeError("The selected static route has no captured composition");',
    "      }",
    "    },",
    "  };",
    "}",
    "",
  ].join("\n");
  const expectedProgram = inspectNativeModule(filename, expectedSource, "ts").program;
  const actualProgram = inspectNativeModule(
    filename,
    source,
    language === "ts" ? "ts" : "js",
  ).program;

  if (language === "ts") {
    if (!sameProgram(actualProgram, expectedProgram))
      throw new TypeError("Checked finite static input differs from its exact generated Program");

    return;
  }

  if (compilerRuntimeSpecifier === undefined)
    throw new TypeError("Compiled finite static input requires its authenticated Runtime import");

  const actualWithoutRuntime = removeNativeProgramImport(actualProgram, compilerRuntimeSpecifier);
  const actualJavaScript = eraseNativeTypeSyntax(actualWithoutRuntime);
  const expectedJavaScript = eraseNativeTypeSyntax(expectedProgram);

  if (!sameProgram(actualJavaScript, expectedJavaScript))
    throw new TypeError("Compiled finite static input differs from its exact generated Program");
}

/** Require one checked header artifact to equal its retained compiler projection. @internal */
export function assertNativeStaticRouteHeaderArtifact(
  filename: string,
  source: string,
  artifact: NativeStaticRouteHeaderCaptureV1["artifacts"][number],
): void {
  if (
    !artifact ||
    typeof artifact.routeId !== "string" ||
    artifact.routeId.length === 0 ||
    typeof artifact.sourceFilename !== "string" ||
    artifact.sourceFilename.length === 0 ||
    typeof artifact.moduleFilename !== "string" ||
    artifact.moduleFilename.length === 0
  )
    throw new TypeError("Static route-header artifact has incomplete source identity");

  const projection = nativeStaticRouteHeaderProjection(
    artifact.projection,
    artifact.sourceFilename,
  );
  const entries = projection.map(
    ([name, value]) =>
      "  Object.freeze([" + JSON.stringify(name) + ", " + JSON.stringify(value) + "] as const),",
  );
  const expected =
    "export const routeHeaderEntries: readonly (readonly [string, string])[] = Object.freeze([\n" +
    entries.join("\n") +
    "\n]);\n";

  if (filename !== artifact.moduleFilename || source !== expected)
    throw new TypeError(
      "Static route-header artifact differs from its checked compiler projection",
    );
}

function nativeStaticRouteHeaderFactoryParts(
  filename: string,
  routeIds: readonly string[],
  capture: NativeStaticRouteHeaderCaptureV1,
): { readonly imports: readonly string[]; readonly programs: readonly string[] } {
  if (
    capture.version !== 1 ||
    !Array.isArray(capture.artifacts) ||
    !Array.isArray(capture.programs) ||
    capture.programs.length !== routeIds.length
  )
    throw new TypeError("Static route-header capture has another input factory population");

  const routeImports = new Map<string, string>();
  const imports: string[] = [];
  const specifier = (target: string): string => {
    const path = relative(dirname(filename), target).replaceAll("\\", "/");

    if (!path.startsWith(".") && !path.startsWith("/")) return "./" + path;
    return path;
  };

  for (let index = 0; index < capture.artifacts.length; index += 1) {
    const artifact = capture.artifacts[index];

    if (
      !artifact ||
      typeof artifact.routeId !== "string" ||
      artifact.routeId.length === 0 ||
      typeof artifact.sourceFilename !== "string" ||
      artifact.sourceFilename.length === 0 ||
      typeof artifact.moduleFilename !== "string" ||
      artifact.moduleFilename.length === 0 ||
      routeImports.has(artifact.routeId)
    )
      throw new TypeError("Static route-header capture repeats or omits an artifact identity");

    nativeStaticRouteHeaderProjection(artifact.projection, artifact.sourceFilename);

    const local = "routeHeaderEntries" + index;

    routeImports.set(artifact.routeId, local);
    const path = specifier(artifact.moduleFilename);

    if (!path.startsWith("./") && !path.startsWith("../"))
      throw new TypeError("Static route-header imports must be captured relative paths");

    imports.push(
      "import { routeHeaderEntries as " + local + " } from " + JSON.stringify(path) + ";",
    );
  }

  const used = new Set<string>();
  const expectedProgramRouteIds = new Set(routeIds);
  const programs = capture.programs.map((program, index) => {
    const routeId = routeIds[index];

    if (
      !program ||
      routeId === undefined ||
      program.routeId !== routeId ||
      !Array.isArray(program.layerRouteIds) ||
      program.layerRouteIds.some((layerRouteId: unknown) => typeof layerRouteId !== "string")
    )
      throw new TypeError("Static route-header programs differ from the selected page roster");

    const layers = program.layerRouteIds.map((layerRouteId: string) => {
      used.add(layerRouteId);
      const local = routeImports.get(layerRouteId);

      if (!local)
        throw new TypeError("Static route-header program has no projected layer artifact");

      return local;
    });

    return [
      "  Object.freeze({",
      "    routeId: " + JSON.stringify(routeId) + ",",
      "    layerRouteIds: Object.freeze(" + JSON.stringify(program.layerRouteIds) + "),",
      "    program: Object.freeze({",
      "      version: 1 as const,",
      "      layers: Object.freeze([" + layers.join(", ") + "]),",
      "    }),",
      "  }),",
    ].join("\n");
  });

  if (
    used.size !== routeImports.size ||
    [...routeImports.keys()].some((routeId) => !used.has(routeId)) ||
    JSON.stringify([...used]) !== JSON.stringify([...routeImports.keys()]) ||
    expectedProgramRouteIds.size !== routeIds.length
  )
    throw new TypeError("Static route-header artifacts differ from the selected route layers");

  return { imports, programs };
}

/** Revalidate a literal tag projection against its retained authored route source. @internal */
export function assertNativeStaticTagProjection(
  filename: string,
  source: string,
  expected: NativeStaticLoadCaptureV1["programs"][number]["literalTagLayers"][number]["projection"],
): void {
  const parsed = parseSync(filename, source, {
    astType: "js",
    lang: "ts",
    range: false,
    sourceType: "module",
  });

  if (parsed.errors.length) throw new TypeError("Static tag route source contains invalid syntax");

  const node = (value: unknown): Record<string, unknown> | undefined =>
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  const unwrap = (value: unknown): Record<string, unknown> | undefined => {
    let current = node(value);

    while (
      current &&
      (current.type === "TSAsExpression" ||
        current.type === "TSTypeAssertion" ||
        current.type === "TSNonNullExpression" ||
        current.type === "TSSatisfiesExpression" ||
        current.type === "ParenthesizedExpression")
    )
      current = node(current.expression);

    return current;
  };
  const program = node(parsed.program);

  if (!program || !Array.isArray(program.body))
    throw new TypeError("Static tag route has no parsed program");

  const imports = new Set<string>();
  const constants = new Map<string, string>();
  let defaultExport: Record<string, unknown> | undefined;

  for (const item of program.body) {
    const statement = node(item);

    if (!statement) throw new TypeError("Static tag route contains an invalid statement");
    const variable =
      statement.type === "ExportNamedDeclaration" ? node(statement.declaration) : statement;

    if (
      !defaultExport &&
      variable?.type === "VariableDeclaration" &&
      variable.kind === "const" &&
      Array.isArray(variable.declarations)
    )
      for (const raw of variable.declarations) {
        const declaration = node(raw);
        const identifier = node(declaration?.id);
        const initializer = unwrap(declaration?.init);

        if (
          identifier?.type === "Identifier" &&
          typeof identifier.name === "string" &&
          initializer?.type === "Literal" &&
          typeof initializer.value === "string" &&
          initializer.value
        )
          constants.set(identifier.name, initializer.value);
      }

    if (
      statement.type === "ImportDeclaration" &&
      node(statement.source)?.value === "hesperia/routing"
    ) {
      if (statement.importKind === "type" || !Array.isArray(statement.specifiers)) continue;

      for (const raw of statement.specifiers) {
        const specifier = node(raw);
        const imported = node(specifier?.imported);
        const local = node(specifier?.local);

        if (
          specifier?.type === "ImportSpecifier" &&
          specifier.importKind !== "type" &&
          (imported?.name === "route" || imported?.value === "route") &&
          local?.type === "Identifier" &&
          typeof local.name === "string"
        )
          imports.add(local.name);
      }
    }

    if (statement.type === "ExportDefaultDeclaration") {
      if (defaultExport) throw new TypeError("Static tag route repeats its default export");
      defaultExport = unwrap(statement.declaration);
    }
  }

  const callee = node(defaultExport?.callee);

  if (
    defaultExport?.type !== "CallExpression" ||
    callee?.type !== "Identifier" ||
    typeof callee.name !== "string" ||
    !imports.has(callee.name) ||
    !Array.isArray(defaultExport.arguments) ||
    defaultExport.arguments.length !== 1
  )
    throw new TypeError("Static tag route does not use its imported route factory");

  const configuration = unwrap(defaultExport.arguments[0]);

  if (configuration?.type !== "ObjectExpression" || !Array.isArray(configuration.properties))
    throw new TypeError("Static tag route configuration is unproved");

  let tagsProperty: Record<string, unknown> | undefined;

  for (const raw of configuration.properties) {
    const property = node(raw);
    const key = node(property?.key);

    if (!property || property.type !== "Property" || property.computed === true || !key)
      throw new TypeError("Static tag route has an unproved property");

    const name =
      key.type === "Identifier" ? key.name : key.type === "Literal" ? key.value : undefined;

    if (typeof name !== "string" && typeof name !== "number")
      throw new TypeError("Static tag route property name is unproved");

    if (name === "__proto__" && property.kind === "init" && !property.method && !property.shorthand)
      throw new TypeError("Static tag route has an unproved prototype");

    if (name === "tags") {
      if (tagsProperty || property.kind !== "init" || property.method || property.shorthand)
        throw new TypeError("Static tag declaration is duplicated or unproved");

      tagsProperty = property;
    }
  }

  if (!tagsProperty) {
    if (expected.kind !== "none") throw new TypeError("Static tag absence differs from source");
    return;
  }

  const declaration = unwrap(tagsProperty.value);

  if (declaration?.type !== "ArrayExpression" || !Array.isArray(declaration.elements))
    throw new TypeError("Static tag declaration value is unproved");

  const tags = new Set<string>();

  for (const raw of declaration.elements) {
    const element = unwrap(raw);
    const value =
      element?.type === "Literal"
        ? element.value
        : element?.type === "Identifier" && typeof element.name === "string"
          ? constants.get(element.name)
          : undefined;

    if (typeof value !== "string" || !value)
      throw new TypeError("Static tag declaration contains an invalid or unproved value");

    tags.add(value);
  }

  if (expected.kind !== "literal" || JSON.stringify([...tags]) !== JSON.stringify(expected.tags))
    throw new TypeError("Static tag declaration differs from its checked projection");
}

/** Require one checked STATIC importer artifact to export its original route loader. @internal */
export function assertNativeStaticLoadArtifact(
  filename: string,
  source: string,
  artifact: NativeStaticLoadCaptureV1["artifacts"][number],
): void {
  if (
    !artifact ||
    typeof artifact.routeId !== "string" ||
    artifact.routeId.length === 0 ||
    typeof artifact.sourceFilename !== "string" ||
    artifact.sourceFilename.length === 0 ||
    typeof artifact.sourceDigest !== "string" ||
    !/^sha256-[0-9a-f]{64}$/u.test(artifact.sourceDigest) ||
    typeof artifact.moduleFilename !== "string" ||
    artifact.moduleFilename.length === 0
  )
    throw new TypeError("Static load artifact has incomplete source identity");

  const sourcePath = relative(dirname(artifact.moduleFilename), artifact.sourceFilename).replaceAll(
    "\\",
    "/",
  );
  const specifier = sourcePath.startsWith(".") ? sourcePath : "./" + sourcePath;
  const expected =
    "import routeConfiguration from " +
    JSON.stringify(specifier) +
    ";\nexport const staticLoad = routeConfiguration.load!;\n";

  if (filename !== artifact.moduleFilename || source !== expected)
    throw new TypeError("Static load artifact differs from its exact generated route importer");
}

function nativeStaticLoadFactoryCases(
  filename: string,
  routeIds: readonly string[],
  compositionSpecifiers: readonly string[],
  capture: NativeStaticLoadCaptureV1,
): { readonly cases: readonly string[]; readonly hasActions: boolean } {
  if (
    capture.version !== 1 ||
    capture.mode !== "static" ||
    !Array.isArray(capture.artifacts) ||
    !Array.isArray(capture.programs) ||
    !Array.isArray(capture.checks) ||
    capture.programs.length !== routeIds.length ||
    compositionSpecifiers.length !== routeIds.length
  )
    throw new TypeError("Static load capture has another selected input population");

  const artifacts = new Map<string, NativeStaticLoadCaptureV1["artifacts"][number]>();
  const artifactNames = new Map<string, string>();

  capture.artifacts.forEach((artifact, index) => {
    if (
      !artifact ||
      typeof artifact.routeId !== "string" ||
      artifact.routeId.length === 0 ||
      typeof artifact.sourceFilename !== "string" ||
      artifact.sourceFilename.length === 0 ||
      typeof artifact.sourceDigest !== "string" ||
      !/^sha256-[0-9a-f]{64}$/u.test(artifact.sourceDigest) ||
      typeof artifact.moduleFilename !== "string" ||
      artifact.moduleFilename.length === 0 ||
      artifacts.has(artifact.routeId)
    )
      throw new TypeError("Static load capture repeats or omits an artifact identity");

    artifacts.set(artifact.routeId, artifact);
    artifactNames.set(artifact.routeId, "__hesperiaStaticLoadModule" + index);
  });

  const cases = capture.programs.map((program, index) => {
    const routeId = routeIds[index];
    const compositionSpecifier = compositionSpecifiers[index];

    if (
      !program ||
      routeId === undefined ||
      compositionSpecifier === undefined ||
      program.routeId !== routeId ||
      !Array.isArray(program.actionRouteIds) ||
      program.actionRouteIds.some(
        (actionRouteId: unknown) =>
          typeof actionRouteId !== "string" || !artifacts.has(actionRouteId),
      ) ||
      new Set(program.actionRouteIds).size !== program.actionRouteIds.length ||
      !Array.isArray(program.literalTags) ||
      program.literalTags.some((tag: unknown) => typeof tag !== "string" || !tag) ||
      new Set(program.literalTags).size !== program.literalTags.length ||
      !Array.isArray(program.literalTagLayers)
    )
      throw new TypeError("Static load program differs from its actual selected route IDs");

    const actionImports = program.actionRouteIds.map((actionRouteId: string) => {
      const artifact = artifacts.get(actionRouteId);

      if (!artifact) throw new TypeError("Static load action has no exact importer artifact");
      const relativePath = relative(dirname(filename), artifact.moduleFilename).replaceAll(
        "\\",
        "/",
      );
      const specifier = relativePath.startsWith(".") ? relativePath : "./" + relativePath;

      return "    import(" + JSON.stringify(specifier) + "),";
    });
    const actionModules = program.actionRouteIds.map((actionRouteId: string) => {
      const name = artifactNames.get(actionRouteId);

      if (!name) throw new TypeError("Static load action has no exact module local");
      return name;
    });
    const actions = program.actionRouteIds.map((actionRouteId: string, actionIndex: number) => {
      const name = actionModules[actionIndex];

      if (!name) throw new TypeError("Static load action has no exact module local");
      return (
        "        Object.freeze({ producingRouteId: " +
        JSON.stringify(actionRouteId) +
        ", load: " +
        name +
        ".staticLoad }),"
      );
    });

    return [
      "case " + JSON.stringify(routeId) + ": {",
      "  const [" + ["composition", ...actionModules].join(", ") + "] = await Promise.all([",
      "    import(" + JSON.stringify(compositionSpecifier) + "),",
      ...actionImports,
      "  ]);",
      "  return Object.freeze({",
      "    ...composition,",
      "    staticLoadProgram: Object.freeze({",
      "      version: 1 as const,",
      "      literalTags: Object.freeze(" + JSON.stringify(program.literalTags) + "),",
      "      actions: Object.freeze([",
      ...actions,
      "      ]),",
      "    }),",
      "  });",
      "}",
    ].join("\n");
  });

  if (
    [...artifacts.keys()].some(
      (routeId) => !capture.programs.some((program) => program.actionRouteIds.includes(routeId)),
    ) ||
    capture.checks.some(
      (check) =>
        !check ||
        check.mode !== "static" ||
        (check.kind !== "callable" && check.kind !== "absent") ||
        typeof check.routeId !== "string" ||
        typeof check.sourceFilename !== "string" ||
        typeof check.sourceDigest !== "string",
    )
  )
    throw new TypeError("Static load artifacts or checker outcomes are not joined to programs");

  return { cases, hasActions: true };
}

function nativeStaticCompositionSpecifiers(
  filename: string,
  routeIds: readonly string[],
): readonly string[] {
  const root = resolve(dirname(dirname(dirname(filename))));

  return routeIds.map((routeId) => {
    const token = createHash("sha256").update(routeId).digest("hex").slice(0, 24);
    const target = join(root, ".hesperia", "generated", "static-route-compositions", token + ".ts");
    const path = relative(dirname(filename), target).replaceAll("\\", "/");

    return path.startsWith(".") ? path : "./" + path;
  });
}

function assertNativeStaticLoadCompositionFunction(
  filename: string,
  value: unknown,
  cases: readonly string[],
): void {
  const expected = inspectNativeModule(
    filename,
    [
      "const value = async (routeId: string) => {",
      "  switch (routeId) {",
      ...cases.flatMap((item) => item.split("\n").map((line) => "    " + line)),
      '    default: throw new TypeError("The selected static route has no captured composition");',
      "  }",
      "};",
    ].join("\n"),
    "ts",
  ).program as { readonly body?: unknown };
  const declaration = (expected.body as readonly Record<string, unknown>[] | undefined)?.[0]
    ?.declarations as readonly Record<string, unknown>[] | undefined;

  if (!sameProgram(value, declaration?.[0]?.init))
    throw new TypeError(
      "Checked static input factory must return its exact same-Promise StaticLoad imports",
    );
}

function nativeStaticRouteHeaderProjection(
  value: unknown,
  sourceFilename: string,
): readonly (readonly [string, string])[] {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Static route-header compiler projection must be a literal record");

  const projection = value as Record<string, unknown>;

  if (!nativeStaticHasKeys(projection, ["version", "kind", "declaration", "entries"]))
    throw new TypeError("Static route-header compiler projection has unexpected fields");

  const declaration = projection.declaration;

  if (
    projection.version !== 1 ||
    projection.kind !== "literal" ||
    !declaration ||
    typeof declaration !== "object" ||
    Array.isArray(declaration)
  )
    throw new TypeError("Static route-header compiler projection must be literal");

  const sourceDeclaration = declaration as Record<string, unknown>;

  if (!nativeStaticHasKeys(sourceDeclaration, ["filename", "source", "span"]))
    throw new TypeError("Static route-header compiler declaration has unexpected fields");

  const span = sourceDeclaration.span;

  if (!span || typeof span !== "object" || Array.isArray(span))
    throw new TypeError("Static route-header compiler projection has no source span");

  const sourceSpan = span as Record<string, unknown>;

  if (
    !nativeStaticHasKeys(sourceSpan, ["start", "end"]) ||
    sourceDeclaration.filename !== sourceFilename ||
    sourceDeclaration.source !==
      sourceFilename + ":" + String(sourceSpan.start) + "-" + String(sourceSpan.end) ||
    !Number.isSafeInteger(sourceSpan.start) ||
    !Number.isSafeInteger(sourceSpan.end) ||
    (sourceSpan.start as number) < 0 ||
    (sourceSpan.end as number) < (sourceSpan.start as number) ||
    !Array.isArray(projection.entries) ||
    projection.entries.some(
      (entry) =>
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        typeof entry[0] !== "string" ||
        typeof entry[1] !== "string",
    )
  )
    throw new TypeError("Static route-header compiler projection has invalid source or entries");

  return projection.entries as readonly (readonly [string, string])[];
}

function nativeStaticHasKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Reflect.ownKeys(value);

  return (
    keys.length === expected.length &&
    keys.every((key) => typeof key === "string" && expected.includes(key))
  );
}

/** Read one generated factory constant as its original JSON literal value. */
export function readNativeStaticInputFactoryValue(
  filename: string,
  source: string,
  name: "manifest" | "projectPolicy",
): unknown {
  const program = inspectNativeModule(filename, source, "ts").program as {
    readonly body?: unknown;
  };

  if (!Array.isArray(program.body))
    throw new TypeError("Checked static input module has no TypeScript Program body");

  const declarations: Record<string, unknown>[] = [];

  for (const raw of program.body) {
    if (!raw || typeof raw !== "object") continue;

    const statement = raw as Record<string, unknown>;

    if (statement.type !== "VariableDeclaration" || !Array.isArray(statement.declarations))
      continue;

    for (const candidate of statement.declarations) {
      if (!candidate || typeof candidate !== "object") continue;

      const declaration = candidate as Record<string, unknown>;

      if (isIdentifier(declaration.id, name)) declarations.push(declaration);
    }
  }

  if (declarations.length !== 1)
    throw new TypeError("Checked static input module must declare one " + name + " value");

  const declaration = declarations[0]!;

  if (!declaration.init)
    throw new TypeError("Checked static input module has no " + name + " initializer");

  return readStaticLiteral(declaration.init);
}

/** Require the checked TypeScript singleton factory to preserve its bootstrap and route roster. */
export function assertNativeStaticInputFactory(
  filename: string,
  source: string,
  routeIds: readonly string[],
  routeModuleSpecifiers: readonly (string | undefined)[],
  routeHeaders?: NativeStaticRouteHeaderCaptureV1,
  staticLoads?: NativeStaticLoadCaptureV1,
  compositionSpecifiers?: readonly string[],
): void {
  if (
    routeIds.length === 0 ||
    routeIds.length !== routeModuleSpecifiers.length ||
    routeIds.some((routeId) => typeof routeId !== "string" || routeId.length === 0) ||
    new Set(routeIds).size !== routeIds.length
  )
    throw new TypeError(
      "Singleton static input requires one unique route module record per route id",
    );

  const routeImportSource: string[] = [];
  const routeModuleRows = routeIds.map((routeId, index) => {
    const specifier = routeModuleSpecifiers[index];

    if (specifier === undefined)
      return "Object.freeze({ routeId: " + JSON.stringify(routeId) + ', kind: "scanner-absent" })';

    if (!specifier.startsWith("./") && !specifier.startsWith("../"))
      throw new TypeError("Singleton static route imports must be captured relative paths");

    const namespaceIdentifier = "__hesperiaStaticRoute" + index;

    routeImportSource.push(
      "import * as " + namespaceIdentifier + " from " + JSON.stringify(specifier) + ";",
    );

    return (
      "Object.freeze({ routeId: " +
      JSON.stringify(routeId) +
      ', kind: "route", routeNamespace: ' +
      namespaceIdentifier +
      " })"
    );
  });
  const headerParts = routeHeaders
    ? nativeStaticRouteHeaderFactoryParts(filename, routeIds, routeHeaders)
    : undefined;
  const staticCompositionSpecifiers =
    compositionSpecifiers ?? nativeStaticCompositionSpecifiers(filename, routeIds);
  const staticLoadParts = staticLoads
    ? nativeStaticLoadFactoryCases(filename, routeIds, staticCompositionSpecifiers, staticLoads)
    : undefined;
  const headerImportSource = headerParts?.imports ?? [];
  const expectedRouteImports =
    routeImportSource.length || headerImportSource.length
      ? ((
          inspectNativeModule(
            filename,
            [...routeImportSource, ...headerImportSource].join("\n"),
            "ts",
          ).program as {
            readonly body?: unknown;
          }
        ).body as readonly unknown[] | undefined)
      : [];
  const expectedRouteModulesProgram = inspectNativeModule(
    filename,
    [
      "const routeModules = Object.freeze([",
      ...routeModuleRows.map((row) => "  " + row + ","),
      "] as const);",
    ].join("\n"),
    "ts",
  ).program as { readonly body?: unknown };
  const expectedRouteIdsProgram = inspectNativeModule(
    filename,
    "const routeIds = " + JSON.stringify(routeIds) + " as const;",
    "ts",
  ).program as { readonly body?: unknown };
  const expectedRouteHeaderProgramsProgram = headerParts
    ? (inspectNativeModule(
        filename,
        ["const routeHeaderPrograms = Object.freeze([", ...headerParts.programs, "]);"].join("\n"),
        "ts",
      ).program as { readonly body?: unknown })
    : undefined;
  const expectedFactoryProgram = inspectNativeModule(
    filename,
    [
      "export function createEntryInput(bootstrap: FilesystemStaticBootstrapPlanV1) {",
      "  if (bootstrap.version !== 1 || bootstrap.buildIdentity !== bootstrap.compositionPlan.buildIdentity ||",
      "    bootstrap.routePlan.routeId !== bootstrap.compositionPlan.routeId ||",
      "    bootstrap.routePlan.routeId !== bootstrap.routeRequest.routeId)",
      '    throw new TypeError("The static bootstrap, route request, and composition plan identities differ");',
      "  if (!routeIds.some((routeId) => routeId === bootstrap.routePlan.routeId))",
      '    throw new TypeError("The static bootstrap route is outside its selected route roster");',
      "  const selectedRouteModules = routeModules.filter((route) => route.routeId === bootstrap.routePlan.routeId);",
      "  if (selectedRouteModules.length !== 1)",
      '    throw new TypeError("The static bootstrap has no unique selected route module row");',
      ...(headerParts
        ? [
            "  const selectedRouteHeaderPrograms = routeHeaderPrograms.filter((route) => route.routeId === bootstrap.routePlan.routeId);",
            "  if (selectedRouteHeaderPrograms.length !== 1)",
            '    throw new TypeError("The static bootstrap has no unique selected route-header program");',
          ]
        : []),
      "  return {};",
      "}",
    ].join("\n"),
    "ts",
  ).program as { readonly body?: unknown };
  const expectedFactoryDeclaration = (
    expectedFactoryProgram.body as readonly Record<string, unknown>[] | undefined
  )?.[0]?.declaration as Record<string, unknown> | undefined;
  const expectedFactoryStatements = expectedFactoryDeclaration?.body as
    | Record<string, unknown>
    | undefined;
  const expectedStatements = expectedFactoryStatements?.body as readonly unknown[] | undefined;
  const expectedRouteModulesDeclaration = (
    expectedRouteModulesProgram.body as readonly unknown[] | undefined
  )?.[0];
  const expectedRouteHeaderProgramsDeclaration = (
    expectedRouteHeaderProgramsProgram?.body as readonly unknown[] | undefined
  )?.[0];
  const expectedRouteIdsDeclaration = (
    expectedRouteIdsProgram.body as readonly unknown[] | undefined
  )?.[0];
  const expectedRouteModulesReturn = inspectNativeModule(
    filename,
    "const value = Object.freeze(selectedRouteModules);",
    "ts",
  ).program as { readonly body?: unknown };
  const expectedRouteModulesReturnDeclaration = (
    expectedRouteModulesReturn.body as readonly Record<string, unknown>[] | undefined
  )?.[0]?.declarations as readonly Record<string, unknown>[] | undefined;
  const expectedRouteModulesReturnExpression = expectedRouteModulesReturnDeclaration?.[0]?.init;
  const expectedRouteHeaderProgramsReturn = headerParts
    ? (inspectNativeModule(
        filename,
        "const value = Object.freeze(selectedRouteHeaderPrograms);",
        "ts",
      ).program as { readonly body?: unknown })
    : undefined;
  const expectedRouteHeaderProgramsReturnDeclaration = (
    expectedRouteHeaderProgramsReturn?.body as readonly Record<string, unknown>[] | undefined
  )?.[0]?.declarations as readonly Record<string, unknown>[] | undefined;
  const expectedRouteHeaderProgramsReturnExpression =
    expectedRouteHeaderProgramsReturnDeclaration?.[0]?.init;
  const program = inspectNativeModule(filename, source, "ts").program as {
    readonly body?: unknown;
  };
  const body = program.body;
  const routeImportCount = routeImportSource.length + headerImportSource.length;
  const typeAliasIndex = 1 + routeImportCount;
  const manifestIndex = typeAliasIndex + 1;
  const policyIndex = manifestIndex + 1;
  const routeIdsIndex = policyIndex + 1;
  const routeModulesIndex = routeIdsIndex + 1;
  const routeHeaderProgramsIndex = routeModulesIndex + 1;
  const factoryIndex = routeHeaderProgramsIndex + (headerParts ? 1 : 0);

  if (
    !Array.isArray(body) ||
    body.length !== factoryIndex + 1 ||
    !body[0] ||
    typeof body[0] !== "object" ||
    (body[0] as Record<string, unknown>).type !== "ImportDeclaration" ||
    (body[0] as Record<string, unknown>).importKind !== "type" ||
    !Array.isArray(expectedRouteImports) ||
    !sameProgram(body.slice(1, 1 + routeImportCount), expectedRouteImports) ||
    !body[typeAliasIndex] ||
    typeof body[typeAliasIndex] !== "object" ||
    (body[typeAliasIndex] as Record<string, unknown>).type !== "TSTypeAliasDeclaration" ||
    !isIdentifier((body[typeAliasIndex] as Record<string, unknown>).id, "StaticDeferredInput")
  )
    throw new TypeError("Checked static input module has unexpected executable statements");

  const manifestDeclaration = body[manifestIndex] as Record<string, unknown> | undefined;
  const policyDeclaration = body[policyIndex] as Record<string, unknown> | undefined;
  const routeIdsDeclaration = body[routeIdsIndex];
  const manifestRows = manifestDeclaration?.declarations;
  const policyRows = policyDeclaration?.declarations;

  if (
    manifestDeclaration?.type !== "VariableDeclaration" ||
    manifestDeclaration.kind !== "const" ||
    !Array.isArray(manifestRows) ||
    manifestRows.length !== 1 ||
    !manifestRows[0] ||
    typeof manifestRows[0] !== "object" ||
    !isIdentifier((manifestRows[0] as Record<string, unknown>).id, "manifest") ||
    policyDeclaration?.type !== "VariableDeclaration" ||
    policyDeclaration.kind !== "const" ||
    !Array.isArray(policyRows) ||
    policyRows.length !== 1 ||
    !policyRows[0] ||
    typeof policyRows[0] !== "object" ||
    !isIdentifier((policyRows[0] as Record<string, unknown>).id, "projectPolicy") ||
    !sameProgram(routeIdsDeclaration, expectedRouteIdsDeclaration) ||
    !sameProgram(body[routeModulesIndex], expectedRouteModulesDeclaration) ||
    (headerParts !== undefined &&
      !sameProgram(body[routeHeaderProgramsIndex], expectedRouteHeaderProgramsDeclaration))
  )
    throw new TypeError(
      "Checked static input module must retain its captured policy and exact route module table",
    );

  const exported = body[factoryIndex] as Record<string, unknown> | undefined;
  const fn = exported?.declaration as Record<string, unknown> | undefined;

  if (
    exported?.type !== "ExportNamedDeclaration" ||
    exported.source != null ||
    fn?.type !== "FunctionDeclaration" ||
    !isIdentifier(fn.id, "createEntryInput") ||
    !Array.isArray(fn.params) ||
    fn.params.length !== 1 ||
    !isIdentifier(fn.params[0], "bootstrap")
  )
    throw new TypeError("Checked static input module must export one bootstrap-preserving factory");

  const functionBody = fn.body as Record<string, unknown> | undefined;
  const statements = functionBody?.body;

  if (
    functionBody?.type !== "BlockStatement" ||
    !Array.isArray(statements) ||
    statements.length !== 5 + (headerParts ? 2 : 0)
  )
    throw new TypeError("Checked static input factory has unexpected executable statements");

  const returned = statements[statements.length - 1] as Record<string, unknown> | undefined;
  const returnObject = returned?.argument as Record<string, unknown> | undefined;
  const properties = returnObject?.properties;

  if (
    !expectedStatements ||
    expectedStatements.length !== statements.length ||
    expectedStatements
      .slice(0, -1)
      .some((statement, index) => !sameProgram(statements[index], statement)) ||
    returned?.type !== "ReturnStatement" ||
    returnObject?.type !== "ObjectExpression" ||
    !Array.isArray(properties) ||
    properties.length !== 6 + (headerParts ? 1 : 0)
  )
    throw new TypeError(
      "Checked static input factory must preserve its identity guards, route selection, and input record",
    );

  const expectedNames = [
    "manifest",
    "bootstrap",
    "projectPolicy",
    "routeModules",
    ...(headerParts ? ["routeHeaderPrograms"] : []),
    "maxBoundaryCount",
    "loadComposition",
  ];
  const names: string[] = [];

  for (let index = 0; index < properties.length; index++) {
    const raw = properties[index];

    if (!raw || typeof raw !== "object")
      throw new TypeError("Checked static input factory has an invalid return property");

    const property = raw as Record<string, unknown>;
    const expectedName = expectedNames[index];
    const name = identifierName(property.key);

    if (
      property.type !== "Property" ||
      property.kind !== "init" ||
      property.method !== false ||
      property.computed !== false ||
      expectedName === undefined ||
      name !== expectedName ||
      property.shorthand !== index < 3
    )
      throw new TypeError(
        "Checked static input factory return properties differ from its fixed generated input",
      );

    names.push(expectedName);

    if (index < 3 && !isIdentifier(property.value, expectedName))
      throw new TypeError(
        "Checked static input factory must return its captured input values directly",
      );

    if (
      expectedName === "routeModules" &&
      !sameProgram(property.value, expectedRouteModulesReturnExpression)
    )
      throw new TypeError(
        "Checked static input factory must return its selected route module rows",
      );

    if (
      expectedName === "routeHeaderPrograms" &&
      !sameProgram(property.value, expectedRouteHeaderProgramsReturnExpression)
    )
      throw new TypeError(
        "Checked static input factory must return its selected route-header program",
      );

    if (expectedName === "maxBoundaryCount") {
      const limit = property.value as Record<string, unknown> | undefined;

      if (
        limit?.type !== "Literal" ||
        typeof limit.value !== "number" ||
        !Number.isSafeInteger(limit.value) ||
        limit.value <= 0
      )
        throw new TypeError(
          "Checked static input factory boundary limit must remain its positive captured literal",
        );
    }

    if (expectedName === "loadComposition") {
      if (staticLoadParts?.hasActions)
        assertNativeStaticLoadCompositionFunction(filename, property.value, staticLoadParts.cases);
      else assertStaticCompositionSwitch(property.value);
    }
  }

  if (JSON.stringify(names) !== JSON.stringify(expectedNames))
    throw new TypeError("Checked static input factory return field order changed");
}

/** Compare the actual retained singleton JavaScript input with its checked TypeScript Program. */
export function assertNativeStaticInputFactoryEmission(
  filename: string,
  checkedSource: string,
  compiledSource: string,
  routeIds: readonly string[],
  routeModuleSpecifiers: readonly (string | undefined)[],
  compilerRuntimeSpecifier: string,
  routeHeaders?: NativeStaticRouteHeaderCaptureV1,
  staticLoads?: NativeStaticLoadCaptureV1,
  compositionSpecifiers?: readonly string[],
): void {
  if (compilerRuntimeSpecifier.length === 0)
    throw new TypeError(
      "Compiled singleton static input requires its authenticated Runtime import",
    );

  assertNativeStaticInputFactory(
    filename,
    checkedSource,
    routeIds,
    routeModuleSpecifiers,
    routeHeaders,
    staticLoads,
    compositionSpecifiers,
  );

  const checkedProgram = inspectNativeModule(filename, checkedSource, "ts").program;
  const compiledProgram = inspectNativeModule(filename, compiledSource, "js").program;
  const compiledWithoutRuntime = removeNativeProgramImport(
    compiledProgram,
    compilerRuntimeSpecifier,
  );

  if (
    !sameProgram(
      eraseNativeTypeSyntax(compiledWithoutRuntime),
      eraseNativeTypeSyntax(checkedProgram),
    )
  )
    throw new TypeError(
      "Compiled singleton static input differs from its checked TypeScript Program",
    );
}

function assertStaticCompositionSwitch(value: unknown): void {
  if (!value || typeof value !== "object")
    throw new TypeError("Checked static input factory has no route composition switch");

  const arrow = value as Record<string, unknown>;
  const params = arrow.params;
  const body = arrow.body as Record<string, unknown> | undefined;
  const statements = body?.body;

  if (
    arrow.type !== "ArrowFunctionExpression" ||
    arrow.async === true ||
    !Array.isArray(params) ||
    params.length !== 1 ||
    !isIdentifier(params[0], "routeId") ||
    body?.type !== "BlockStatement" ||
    !Array.isArray(statements) ||
    statements.length !== 1
  )
    throw new TypeError("Checked static input factory must retain its route composition callback");

  const switchStatement = statements[0] as Record<string, unknown> | undefined;
  const cases = switchStatement?.cases;

  if (
    switchStatement?.type !== "SwitchStatement" ||
    !isIdentifier(switchStatement.discriminant, "routeId") ||
    !Array.isArray(cases) ||
    cases.length === 0
  )
    throw new TypeError(
      "Checked static input factory must dispatch its actual route composition cases",
    );

  const seen = new Set<string>();

  for (let index = 0; index < cases.length; index++) {
    const item = cases[index] as Record<string, unknown> | undefined;
    const test = item?.test;
    const consequent = item?.consequent;

    if (
      !Array.isArray(consequent) ||
      consequent.length !== 1 ||
      !consequent[0] ||
      typeof consequent[0] !== "object"
    )
      throw new TypeError("Checked static input route cases must retain one direct result");

    if (test === null) {
      if (
        index !== cases.length - 1 ||
        (consequent[0] as Record<string, unknown>).type !== "ThrowStatement"
      )
        throw new TypeError(
          "Checked static input default route case must remain its final rejecting branch",
        );

      continue;
    }

    const routeId = literalString(test);
    const result = consequent[0] as Record<string, unknown>;
    const importCall = result.argument as Record<string, unknown> | undefined;

    if (
      !routeId ||
      seen.has(routeId) ||
      result.type !== "ReturnStatement" ||
      importCall?.type !== "ImportExpression" ||
      importCall.options != null ||
      literalString(importCall.source) === undefined
    )
      throw new TypeError(
        "Checked static input route case must return its captured composition module",
      );

    seen.add(routeId);
  }

  if (
    cases[cases.length - 1] === undefined ||
    (cases[cases.length - 1] as Record<string, unknown>).test !== null
  )
    throw new TypeError(
      "Checked static input composition switch must retain its final default branch",
    );
}

function isIdentifier(value: unknown, name: string): boolean {
  if (value === null || typeof value !== "object") return false;

  const identifier = value as Record<string, unknown>;

  return identifier.type === "Identifier" && identifier.name === name;
}

/**
 * Require the complete bridge Program to match the closed expected Program.
 * Only parser source-position fields are ignored; import order, literal spelling, declarations,
 * expressions and every other AST field remain part of the comparison.
 * @param filename - Diagnostic path used for both source parses.
 * @param actualSource - Captured native bridge bytes decoded as JavaScript.
 * @param expectedSource - Closed bridge source built from installed verified paths and identity.
 * @throws TypeError when either Program is invalid or the complete semantic trees differ.
 * @internal
 */
export function assertNativeBridgeProgramMatches(
  filename: string,
  actualSource: string,
  expectedSource: string,
): void {
  const actualProgram = inspectNativeModule(filename, actualSource).program;
  const expectedProgram = inspectNativeModule(filename, expectedSource).program;

  if (!sameProgram(actualProgram, expectedProgram))
    throw new TypeError(
      `Captured native bridge does not match its closed generated Program: ${filename}`,
    );
}

/** Read literal dynamic imports from a fully parsed module in source order. */
export function nativeDynamicModuleSpecifiers(filename: string, source: string): readonly string[] {
  const program = inspectNativeModule(filename, source).program;
  const specifiers: string[] = [];
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object") return;

    if (Array.isArray(value)) {
      for (const child of value) visit(child);

      return;
    }

    const node = value as Record<string, unknown>;

    if (node.type === "ImportExpression") {
      const specifier = literalString(node.source);

      if (specifier === undefined)
        throw new TypeError("Native module " + filename + " has a non-literal dynamic import");

      specifiers.push(specifier);
    }

    for (const child of Object.values(node)) visit(child);
  };

  visit(program);
  return Object.freeze(specifiers);
}

/** Read the generated plans array only when it is an exported, frozen literal data value. */
export function readNativeStaticPlanModuleValue(
  filename: string,
  source: string,
  allowedImportSpecifier?: string,
): unknown {
  const inspection = inspectNativeModule(filename, source);
  const program = inspection.program as { readonly body?: unknown };
  const body = program.body;
  const expectedTypes =
    allowedImportSpecifier === undefined
      ? ["VariableDeclaration", "ExportNamedDeclaration"]
      : ["ImportDeclaration", "VariableDeclaration", "ExportNamedDeclaration"];

  if (
    !Array.isArray(body) ||
    body.length !== expectedTypes.length ||
    !inspection.exports.localNames.has("plans") ||
    body.some(
      (raw, index) =>
        !raw ||
        typeof raw !== "object" ||
        (raw as Record<string, unknown>).type !== expectedTypes[index],
    )
  )
    throw new TypeError(
      "Static plans module must contain only its authorized import, plans value and export: " +
        filename,
    );

  if (allowedImportSpecifier !== undefined) {
    const importDeclaration = body[0] as Record<string, unknown>;

    if (literalString(importDeclaration.source) !== allowedImportSpecifier)
      throw new TypeError(
        "Static plans module import differs from its authenticated Runtime redirect: " + filename,
      );
  }

  const declarationStatement = body[allowedImportSpecifier === undefined ? 0 : 1] as Record<
    string,
    unknown
  >;
  const declarations = declarationStatement.declarations;

  if (
    declarationStatement.kind !== "const" ||
    !Array.isArray(declarations) ||
    declarations.length !== 1 ||
    !declarations[0] ||
    typeof declarations[0] !== "object"
  )
    throw new TypeError("Static plans module must declare one const plans value: " + filename);

  const declaration = declarations[0] as Record<string, unknown>;
  const id = declaration.id as Record<string, unknown> | undefined;
  const init = declaration.init;

  if (id?.type !== "Identifier" || id.name !== "plans" || !init || typeof init !== "object")
    throw new TypeError("Static plans module has no exact plans initializer: " + filename);

  const call = init as Record<string, unknown>;
  const callee = call.callee as Record<string, unknown> | undefined;
  const object = callee?.object as Record<string, unknown> | undefined;
  const property = callee?.property as Record<string, unknown> | undefined;
  const args = call.arguments;

  if (
    call.type !== "CallExpression" ||
    callee?.type !== "MemberExpression" ||
    callee.computed !== false ||
    object?.type !== "Identifier" ||
    object.name !== "Object" ||
    property?.type !== "Identifier" ||
    property.name !== "freeze" ||
    !Array.isArray(args) ||
    args.length !== 1
  )
    throw new TypeError(
      "Static plans initializer must be Object.freeze of its exact array: " + filename,
    );

  const exportStatement = body[body.length - 1] as Record<string, unknown>;
  const exportSpecifiers = exportStatement.specifiers;

  if (
    exportStatement.type !== "ExportNamedDeclaration" ||
    exportStatement.source != null ||
    exportStatement.declaration != null ||
    !Array.isArray(exportSpecifiers) ||
    exportSpecifiers.length !== 1
  )
    throw new TypeError(
      "Static plans module must directly export only its plans value: " + filename,
    );

  const specifier = exportSpecifiers[0] as Record<string, unknown> | undefined;

  if (
    identifierName(specifier?.local) !== "plans" ||
    identifierName(specifier?.exported) !== "plans"
  )
    throw new TypeError(
      "Static plans module export differs from its captured plans value: " + filename,
    );

  const value = readStaticLiteral(args[0]);

  if (!Array.isArray(value))
    throw new TypeError("Static plans value must be a literal array: " + filename);

  return value;
}

/** Read the literal plan and boundary limit passed by a complete resume entry. @internal */
export function readNativeStaticResumeEntryPlan(
  filename: string,
  source: string,
): { readonly plan: unknown; readonly maxBoundaryCount: unknown } {
  const inspection = inspectNativeModule(filename, source, "ts");
  const program = inspection.program as { readonly body?: unknown };
  const body = program.body;

  if (!Array.isArray(body)) throw new TypeError("The resume entry has no module body");

  const imports = body.filter((item): item is Record<string, unknown> => {
    if (!item || typeof item !== "object") return false;
    const declaration = item as Record<string, unknown>;

    if (
      declaration.type !== "ImportDeclaration" ||
      literalString(declaration.source) !== "hesperia/runtime" ||
      !Array.isArray(declaration.specifiers)
    )
      return false;

    return declaration.specifiers.some((raw) => {
      if (!raw || typeof raw !== "object") return false;
      const specifier = raw as Record<string, unknown>;

      return (
        specifier.type === "ImportSpecifier" &&
        identifierName(specifier.imported) === "bootstrapFilesystemResume" &&
        identifierName(specifier.local) === "bootstrapFilesystemResume"
      );
    });
  });
  const calls = body.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const statement = item as Record<string, unknown>;

    if (statement.type !== "ExpressionStatement" || !statement.expression) return [];
    const awaited = statement.expression as Record<string, unknown>;

    if (awaited.type !== "AwaitExpression" || !awaited.argument) return [];
    const call = awaited.argument as Record<string, unknown>;

    if (
      call.type !== "CallExpression" ||
      identifierName(call.callee) !== "bootstrapFilesystemResume" ||
      !Array.isArray(call.arguments) ||
      call.arguments.length !== 2 ||
      identifierName(call.arguments[0]) !== "window"
    )
      return [];

    return [call];
  });

  if (imports.length !== 1 || calls.length !== 1)
    throw new TypeError("A static resume entry requires its unique actual Runtime bootstrap call");

  const options = (calls[0]!.arguments as readonly unknown[])[1];

  if (!options || typeof options !== "object")
    throw new TypeError("The static resume bootstrap has no options object");

  const object = options as Record<string, unknown>;

  if (object.type !== "ObjectExpression" || !Array.isArray(object.properties))
    throw new TypeError("The static resume bootstrap options must be literal properties");

  const expectedProperties = new Set([
    "channelDefaults",
    "plan",
    "maxBoundaryCount",
    "selectedMount",
    "carrierText",
    "loadConfiguration",
    "loadShell",
    "loadRoutes",
    "loadDescriptors",
    "loadStyles",
  ]);
  const actualProperties = new Set<string>();

  for (const raw of object.properties) {
    if (!raw || typeof raw !== "object")
      throw new TypeError("The static resume bootstrap has a malformed option");

    const property = raw as Record<string, unknown>;
    const name = identifierName(property.key);

    if (
      property.type !== "Property" ||
      property.kind !== "init" ||
      property.computed !== false ||
      property.method !== false ||
      property.shorthand !== false ||
      name === undefined ||
      !expectedProperties.has(name) ||
      actualProperties.has(name)
    )
      throw new TypeError("The static resume bootstrap has an unsupported or repeated option");

    actualProperties.add(name);
  }

  if (actualProperties.size !== expectedProperties.size)
    throw new TypeError("The static resume bootstrap lost a required option");

  const plans = object.properties.filter((raw) => {
    if (!raw || typeof raw !== "object") return false;
    const property = raw as Record<string, unknown>;

    return (
      property.type === "Property" &&
      property.kind === "init" &&
      property.computed === false &&
      property.method === false &&
      property.shorthand === false &&
      identifierName(property.key) === "plan"
    );
  });

  if (plans.length !== 1)
    throw new TypeError("The static resume bootstrap must use one literal plan");

  const limit = object.properties.find((raw) => {
    const property = raw as Record<string, unknown>;

    return identifierName(property.key) === "maxBoundaryCount";
  }) as Record<string, unknown>;

  return {
    plan: readStaticLiteral((plans[0] as Record<string, unknown>).value),
    maxBoundaryCount: readStaticLiteral(limit.value),
  };
}

/** Require staged module bytes to differ only by its Runtime and optional bridge-owner redirects. */
export function assertNativeModuleSpecifierRewrite(
  filename: string,
  compiledSource: string,
  stagedSource: string,
  runtimeSpecifier: string,
  redirectedRuntimeSpecifier: string,
  ownerSpecifier?: string,
  redirectedOwnerSpecifier?: string,
): void {
  if (
    !runtimeSpecifier ||
    !redirectedRuntimeSpecifier ||
    runtimeSpecifier === redirectedRuntimeSpecifier ||
    (ownerSpecifier === undefined) !== (redirectedOwnerSpecifier === undefined) ||
    (ownerSpecifier !== undefined &&
      (!ownerSpecifier ||
        !redirectedOwnerSpecifier ||
        ownerSpecifier === redirectedOwnerSpecifier ||
        ownerSpecifier === runtimeSpecifier ||
        redirectedOwnerSpecifier === redirectedRuntimeSpecifier ||
        ownerSpecifier === redirectedRuntimeSpecifier ||
        redirectedOwnerSpecifier === runtimeSpecifier))
  )
    throw new TypeError("Captured native module import redirection is invalid");

  const compiled = inspectNativeModule(filename, compiledSource);
  const staged = inspectNativeModule(filename, stagedSource);
  const compilerRuntimeImports = compiled.specifiers.filter(
    (specifier) => specifier === runtimeSpecifier,
  );
  const stagedRuntimeRedirects = staged.specifiers.filter(
    (specifier) => specifier === redirectedRuntimeSpecifier,
  );

  if (
    compilerRuntimeImports.length !== 1 ||
    stagedRuntimeRedirects.length !== 1 ||
    staged.specifiers.includes(runtimeSpecifier)
  )
    throw new TypeError(
      "Captured native module must contain exactly one authorized Runtime redirect: " + filename,
    );

  const compiledBody = (compiled.program as { readonly body?: readonly unknown[] }).body ?? [];
  const runtimeDeclarations = compiledBody.filter((item) => {
    if (!item || typeof item !== "object") return false;
    const node = item as Record<string, unknown>;
    const source = node.source as { readonly value?: unknown } | undefined;

    return node.type === "ImportDeclaration" && source?.value === runtimeSpecifier;
  });
  const runtimeDeclaration =
    runtimeDeclarations.length === 1
      ? (runtimeDeclarations[0] as Record<string, unknown>)
      : undefined;
  const runtimeSpecifiers = runtimeDeclaration?.specifiers;

  if (
    !Array.isArray(runtimeSpecifiers) ||
    runtimeSpecifiers.length !== 1 ||
    (runtimeSpecifiers[0] as { readonly type?: unknown }).type !== "ImportNamespaceSpecifier"
  )
    throw new TypeError(`Captured native Runtime import must be one namespace import: ${filename}`);

  let runtimeReplacements = 0;
  let rewritten = rewriteImportSpecifier(
    compiled.program,
    runtimeSpecifier,
    redirectedRuntimeSpecifier,
    {
      count: () => runtimeReplacements++,
    },
  );

  if (runtimeReplacements !== 1)
    throw new TypeError(`Captured native Runtime redirect is not unique: ${filename}`);

  if (ownerSpecifier !== undefined && redirectedOwnerSpecifier !== undefined) {
    const compilerOwnerImports = compiled.specifiers.filter(
      (specifier) => specifier === ownerSpecifier,
    );
    const stagedOwnerRedirects = staged.specifiers.filter(
      (specifier) => specifier === redirectedOwnerSpecifier,
    );

    if (
      compilerOwnerImports.length !== 1 ||
      stagedOwnerRedirects.length !== 1 ||
      staged.specifiers.includes(ownerSpecifier)
    )
      throw new TypeError(
        "Captured native bridge owner import must contain exactly one authorized redirect: " +
          filename,
      );

    const ownerImports = compiledBody.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const declaration = item as Record<string, unknown>;
      const source = declaration.source as { readonly value?: unknown } | undefined;
      const specifiers = declaration.specifiers;

      if (declaration.type !== "ImportDeclaration" || source?.value !== ownerSpecifier) return [];

      if (!Array.isArray(specifiers)) return [];

      return specifiers.flatMap((candidate) => {
        if (!candidate || typeof candidate !== "object") return [];
        const specifier = candidate as Record<string, unknown>;
        const importedName = identifierName(specifier.imported);

        return specifier.type === "ImportSpecifier" &&
          importedName === "createNativeModuleEntryBridge"
          ? [{ declaration, specifiers, specifier }]
          : [];
      });
    });

    if (
      ownerImports.length !== 1 ||
      ownerImports[0]!.specifiers.length !== 1 ||
      ownerImports[0]!.declaration.importKind === "type" ||
      ownerImports[0]!.specifier.importKind === "type"
    )
      throw new TypeError(
        `Captured native bridge owner import must be the unique named creator import: ${filename}`,
      );

    let ownerReplacements = 0;

    rewritten = rewriteImportSpecifier(rewritten, ownerSpecifier, redirectedOwnerSpecifier, {
      count: () => ownerReplacements++,
    });

    if (ownerReplacements !== 1)
      throw new TypeError(`Captured native bridge owner redirect is not unique: ${filename}`);
  }

  if (!sameProgram(rewritten, staged.program))
    throw new TypeError(
      "Staged native module changes more than its authorized import redirects: " + filename,
    );
}

function rewriteImportSpecifier(
  value: unknown,
  originalSpecifier: string,
  redirectedSpecifier: string,
  changed: { count(): void },
): unknown {
  if (Array.isArray(value))
    return value.map((child) =>
      rewriteImportSpecifier(child, originalSpecifier, redirectedSpecifier, changed),
    );

  if (!value || typeof value !== "object") return value;

  const node = value as Record<string, unknown>;
  const importNode =
    node.type === "ImportDeclaration" ||
    node.type === "ExportAllDeclaration" ||
    node.type === "ExportNamedDeclaration" ||
    node.type === "ImportExpression";
  const output: Record<string, unknown> = {};

  for (const [key, child] of Object.entries(node)) {
    if (
      importNode &&
      key === "source" &&
      child &&
      typeof child === "object" &&
      literalString(child) === originalSpecifier
    ) {
      const literal = child as Record<string, unknown>;

      output[key] = {
        ...literal,
        value: redirectedSpecifier,
        raw: JSON.stringify(redirectedSpecifier),
      };
      changed.count();
    } else
      output[key] = rewriteImportSpecifier(child, originalSpecifier, redirectedSpecifier, changed);
  }

  return output;
}

function readStaticLiteral(value: unknown): unknown {
  if (value === null || typeof value !== "object")
    throw new TypeError("Static captured data contains a nonliteral value");

  const node = value as Record<string, unknown>;

  if (node.type === "TSAsExpression" || node.type === "TSTypeAssertion")
    return readStaticLiteral(node.expression);

  if (node.type === "Literal") {
    if (
      node.value === null ||
      typeof node.value === "string" ||
      typeof node.value === "boolean" ||
      (typeof node.value === "number" && Number.isFinite(node.value))
    )
      return node.value;

    throw new TypeError("Static plans contain a non-JSON literal");
  }

  if (node.type === "UnaryExpression" && node.operator === "-" && node.prefix === true) {
    const operand = readStaticLiteral(node.argument);

    if (typeof operand === "number") return -operand;
  }

  if (node.type === "ArrayExpression" && Array.isArray(node.elements))
    return node.elements.map((element) => readStaticLiteral(element));

  if (node.type === "ObjectExpression" && Array.isArray(node.properties)) {
    const result: Record<string, unknown> = Object.create(null);

    for (const raw of node.properties) {
      if (!raw || typeof raw !== "object")
        throw new TypeError("Static plans contain an invalid object property");

      const property = raw as Record<string, unknown>;
      const key = property.key as Record<string, unknown> | undefined;
      const name =
        key?.type === "Identifier" && typeof key.name === "string" ? key.name : literalString(key);

      if (
        property.type !== "Property" ||
        property.kind !== "init" ||
        property.method !== false ||
        property.computed !== false ||
        property.shorthand !== false ||
        name === undefined ||
        Object.hasOwn(result, name)
      )
        throw new TypeError("Static plans contain an unsupported or duplicate object property");

      result[name] = readStaticLiteral(property.value);
    }

    return result;
  }

  throw new TypeError("Static plans contain an unsupported expression");
}

function sameProgram(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;

  if (Array.isArray(left) || Array.isArray(right))
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => sameProgram(value, right[index]))
    );

  if (left === null || right === null || typeof left !== "object" || typeof right !== "object")
    return false;

  const omit = new Set(["start", "end", "loc"]);
  const leftKeys = Object.keys(left)
    .filter((key) => !omit.has(key))
    .sort();
  const rightKeys = Object.keys(right)
    .filter((key) => !omit.has(key))
    .sort();

  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key, index) =>
        key === rightKeys[index] &&
        sameProgram(
          (left as Record<string, unknown>)[key],
          (right as Record<string, unknown>)[key],
        ),
    )
  );
}

function literalString(value: unknown): string | undefined {
  if (value === null || typeof value !== "object") return undefined;

  const literal = value as { readonly type?: unknown; readonly value?: unknown };

  return literal.type === "Literal" && typeof literal.value === "string"
    ? literal.value
    : undefined;
}

function identifierName(value: unknown): string | undefined {
  if (value === null || typeof value !== "object") return undefined;

  const identifier = value as {
    readonly type?: unknown;
    readonly name?: unknown;
    readonly value?: unknown;
  };

  if (identifier.type === "Identifier" && typeof identifier.name === "string")
    return identifier.name;

  if (identifier.type === "Literal" && typeof identifier.value === "string")
    return identifier.value;

  return undefined;
}

function declarationNames(declaration: Record<string, unknown>): readonly string[] {
  if (declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration") {
    const name = identifierName(declaration.id);

    return name ? [name] : [];
  }

  if (declaration.type !== "VariableDeclaration" || !Array.isArray(declaration.declarations))
    return [];

  return declaration.declarations.flatMap((value) => {
    if (value === null || typeof value !== "object") return [];

    const name = identifierName((value as Record<string, unknown>).id);

    return name ? [name] : [];
  });
}

function importKey(importerPath: string, specifier: string): string {
  return `${importerPath}\0${specifier}`;
}

function normalizeDirectory(directory: string): string {
  const normalized = resolve(directory);

  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function capturedSpecifier(directory: string, importer: string, specifier: string): string {
  if (!specifier.startsWith("./") && !specifier.startsWith("../"))
    throw new TypeError(`Native module import is not a captured relative path: ${specifier}`);

  const target = new URL(specifier, pathToFileURL(join(directory, ...importer.split("/"))));

  if (target.protocol !== "file:" || target.search || target.hash)
    throw new TypeError(`Native module import is not a captured file URL: ${specifier}`);

  const pathname = relative(directory, resolve(fileURLToPath(target))).replaceAll("\\", "/");

  if (!pathname || pathname === ".." || pathname.startsWith("../") || isAbsolute(pathname))
    throw new TypeError(`Native module import escapes its capture: ${specifier}`);

  return pathname;
}
