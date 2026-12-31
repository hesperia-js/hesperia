import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  isCallExpression,
  isFunctionDeclaration,
  isStringLiteral,
  SyntaxKind,
  type Node,
  type SourceFile,
} from "typescript/unstable/ast";
import {
  analyzeCheckedRouteEntries,
  captureCheckedStaticEntriesBinding,
  captureWorkerdBindingScope,
  analyzeCheckedRouteLoad as analyzeCheckedRouteLoadForMode,
  analyzeCheckedStaticPageDimensions,
  checkProjectModules,
  checkedRouteModeResult,
  checkedRouteModeSession,
  checkedStaticEntriesBindingProjection,
  openCheckingProject,
  readBrowserNativeModuleBindings,
} from "../../packages/compiler/src/checking.ts";
import { checkedAnalysisOrigin } from "../../packages/compiler/src/checking-origin.ts";
import { compile } from "../../packages/compiler/src/index.ts";
import {
  compileProjectModules,
  emitCheckingSession,
} from "../../packages/compiler/src/project-compilation.ts";
import {
  captureWorkerdPreFork,
  ModuleResolver,
} from "../../packages/compiler/src/module-resolution.ts";
import { normalizeFilename } from "../../packages/compiler/src/utils.ts";
import {
  analyzeCheckedRouteInputs,
  analyzeCheckedRouteLoad,
} from "../../packages/compiler/src/tooling.ts";
import { createRouteInputsArtifacts } from "../../packages/tooling/src/route-load-artifact.ts";
import { requestTypingEvidenceCapture } from "../../packages/compiler/src/typing-inputs.ts";
import { EditorProject } from "../../packages/language-server/src/project.ts";

test("Workerd enrollment retains original resolver order and refuses changed overlays", () => {
  const root = process.cwd();
  const source = "export const first = 1;";
  const sources = new Map([
    ["entry.ts", source],
    ["next.ts", "export const next = 2;"],
  ]);
  const resolver = new ModuleResolver(root, sources, "production");
  const roots = [...sources].map(([filename, text]) => ({
    filename,
    digest: "sha256-" + createHash("sha256").update(text).digest("hex"),
  }));
  const before = captureWorkerdPreFork(resolver, roots);

  if (!before) throw new Error("Expected a pre-fork resolver checkpoint");

  expect(before.checkpoint.checkedRoots).toStrictEqual(roots);
  expect(
    before.enroll(new Map([["entry.ts", "changed"]]), new Map(), [], before.current),
  ).toBeUndefined();

  const fork = before.enroll(sources, new Map(), [], before.current);

  if (!fork) throw new Error("The original source overlay should be enrolled");

  expect(before.owns(fork.resolver, fork.invocation)).toBe(true);
  expect(before.owns(resolver, fork.invocation)).toBe(false);
  expect(fork.current()).toBe(true);
  sources.delete("entry.ts");
  sources.set("entry.ts", source);
  expect(fork.current()).toBe(false);
});

test("Workerd reuses inherited shell, style and resource aliases without adding emitter inputs", () => {
  const root = process.cwd();
  const shell = join(root, "app.tsx");
  const startup = join(root, ".hesperia", "generated", "startup.ts");
  const style = join(root, ".hesperia", "generated", "style-plan.ts");
  const resource = join(root, ".hesperia", "markup-resources", "page-0.ts");
  const resourceAlias = "hesperia:markup-resource:page:0";
  const styleAlias =
    "hesperia:style-plan:project:" + createHash("sha256").update(root).digest("hex").slice(0, 16);
  const shellAlias = "hesperia-app-resume-shell";
  const resourceCode = 'export default "/assets/page.png";';
  const startupCode = 'import "' + shellAlias + '"; import "' + styleAlias + '";';
  const styleCode = 'import "' + resourceAlias + '";';
  const resolver = new ModuleResolver(
    root,
    new Map([
      [shell, "export default function App() {}"],
      [resource, resourceCode],
    ]),
    "production",
    {},
    new Map([[resourceAlias, resource]]),
  );
  const generated = resolver.forkWithGeneratedSources(
    new Map([
      [startup, startupCode],
      [style, styleCode],
      [resource, resourceCode],
    ]),
    new Map([
      [shellAlias, shell],
      [styleAlias, style],
    ]),
  );

  expect(generated.resolve(startup, shellAlias).kind).toBe("resolved");
  expect(generated.resolve(startup, styleAlias).kind).toBe("resolved");
  expect(generated.resolve(style, resourceAlias).kind).toBe("resolved");

  const parent = generated.forkWithGeneratedSources(new Map(), new Map());
  const checkpoint = captureWorkerdPreFork(parent, [
    {
      filename: startup,
      digest: "sha256-" + createHash("sha256").update(startupCode).digest("hex"),
    },
  ]);

  if (!checkpoint) throw new Error("Missing Workerd pre-fork checkpoint");

  const aliases = new Map([
    [resourceAlias, resource],
    [shellAlias, shell],
    [styleAlias, style],
  ]);
  const empty = checkpoint.enroll(new Map(), aliases, [], checkpoint.current);

  if (!empty) throw new Error("A CSS-only build must retain the original generated imports");

  expect(empty.invocation.offered.sources).toStrictEqual([]);
  expect(empty.invocation.parent.requests.map((row) => row.edgeIndex)).toStrictEqual([0, 1, 2]);
  expect(empty.invocation.parent.edges.map((row) => row.specifier)).toStrictEqual([
    shellAlias,
    styleAlias,
    resourceAlias,
  ]);

  const sources = new Map([[resource, resourceCode]]);
  const enrolled = checkpoint.enroll(sources, aliases, [], checkpoint.current);

  if (!enrolled) throw new Error("The captured resource and its alias should share one record");

  expect(enrolled.invocation.offered.sources).toStrictEqual([
    { filename: resource, sourceIndex: 0 },
  ]);
  expect(enrolled.invocation.offered.generatedImports).toStrictEqual([
    { specifier: resourceAlias, filename: resource, sourceIndex: 0 },
    { specifier: shellAlias, filename: shell, sourceIndex: 1 },
    { specifier: styleAlias, filename: style, sourceIndex: 2 },
  ]);
  expect(enrolled.invocation.applied).toStrictEqual({ sources: [], generatedImports: [] });

  const conflicting = new Map(aliases);

  conflicting.set(styleAlias, shell);
  expect(checkpoint.enroll(sources, conflicting, [], checkpoint.current)).toBeUndefined();
  expect(
    checkpoint.enroll(new Map([[resource, "changed"]]), aliases, [], checkpoint.current),
  ).toBeUndefined();
  expect(enrolled.current()).toBe(true);
  aliases.set("hesperia:unexpected", style);
  expect(enrolled.current()).toBe(false);
  expect(checkpoint.enroll(sources, aliases, [], checkpoint.current)).toBeUndefined();

  const id = "plugin:page";
  const filename = join(root, ".hesperia", "plugin-project", "page.js");
  const checked = filename.replace(/\.js$/u, ".tsx");
  const source = "export const page = 1;";
  const pluginAliases = new Map([[id, checked]]);
  const plugin = parent.forkWithGeneratedSources(new Map([[checked, source]]), pluginAliases);
  const before = captureWorkerdPreFork(plugin, checkpoint.checkpoint.checkedRoots);

  if (!before) throw new Error("Missing checked plugin checkpoint");

  expect(
    before.enroll(
      new Map([[filename, source]]),
      pluginAliases,
      [{ id, filename, source }],
      before.current,
    ),
  ).toBeUndefined();
});

test("Workerd binding rejects distinct selected runtime bytes behind a shared declaration", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-workerd-bindings-"));
  const entry = { filename: "entry.ts", source: 'export { value } from "./leaf.js";' };
  const roots = Object.freeze([entry]);
  const declaration = { filename: "leaf.d.ts", source: "export declare const value: number;" };
  const open = (browserTarget: boolean) => {
    const resolution = new ModuleResolver(
      root,
      new Map([
        [entry.filename, entry.source],
        ["leaf.js", browserTarget ? "export const value = 1;" : "export const value = 2;"],
      ]),
      "production",
      {},
      new Map(),
      browserTarget ? undefined : ["workerd", "worker", "browser", "import", "default"],
    );

    expect(resolution.resolve(entry.filename, "./leaf.js").kind).toBe("resolved");

    return openCheckingProject(
      roots,
      requestTypingEvidenceCapture({
        root,
        browserTarget,
        resolution,
        additionalFiles: [declaration],
      }),
    );
  };
  let browserSession;
  let nativeSession;

  try {
    await writeFile(join(root, declaration.filename), declaration.source, "utf8");
    browserSession = await open(true);
    nativeSession = await open(false);

    const result = await captureWorkerdBindingScope({
      browserSession,
      nativeSession,
      browserRoots: roots,
    });

    if (result.kind !== "unproved")
      throw new Error("Different Workerd runtime bytes were accepted");

    expect(result.issues).toContainEqual(
      expect.objectContaining({
        target: "both",
        code: "PROGRAM_SOURCE_MISMATCH",
        specifier: "./leaf.js",
        message:
          "Browser and native resolution selected different outcomes, canonical source paths, or source bytes.",
      }),
    );
    expect(result.issues.map((issue) => issue.code)).toContain(
      "NATIVE_OWNER_ASSOCIATION_UNAVAILABLE",
    );
  } finally {
    await browserSession?.dispose();
    await nativeSession?.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("binding reader retains same-Project exported-member and full declaration observations", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-exported-member-"));
  const importerFilename = "binding-reader.ts";
  const missingConsumer = {
    filename: "missing-consumer.ts",
    source: 'import { nativePromiseBrand as absent } from "./absent.js"; export { absent };',
  };
  const missingImport = 'import { nativePromiseBrand as absent } from "./absent.js";';
  const originalSource = [
    'import { nativePromiseBrand as valid } from "./valid.js";',
    missingImport,
    'import { nativePromiseBrand as malformed } from "./malformed.js";',
    'import { nativePromiseBrand as aliased } from "./alias.js";',
    'import { nativePromiseBrand as overloaded } from "./overloaded.js";',
    "export const bindings = [valid, absent, malformed, aliased, overloaded];",
  ].join("\r\n");
  const importerSource = originalSource.replace(
    missingImport,
    'import { absent } from "./missing-consumer.ts";',
  );
  const runtimeSources = new Map<string, string>([
    [importerFilename, importerSource],
    [missingConsumer.filename, missingConsumer.source],
    ["valid.js", "export const nativePromiseBrand = undefined;"],
    ["absent.js", "export const other = true;"],
    ["malformed.js", "export const nativePromiseBrand = undefined;"],
    ["alias.js", 'export { nativePromiseBrand } from "./alias-target.js";'],
    ["alias-target.js", "export const nativePromiseBrand = undefined;"],
    ["overloaded.js", "export function nativePromiseBrand(value) { return !!value; }"],
  ]);
  const validBrowserDeclaration =
    "/** variant A\r\n * Source includes this leading comment.\r\n */\r\nexport declare const nativePromiseBrand: ((value: unknown) => boolean) | undefined;\r\n";
  const validNativeDeclaration =
    "/** variant B\r\n * Source includes this leading comment.\r\n */\r\nexport declare const nativePromiseBrand: ((value: unknown) => boolean) | undefined;\r\n";
  const absentDeclaration = "export declare const other: true;\r\n";
  const malformedDeclaration =
    "export declare const nativePromiseBrand: (value: string) => number;\r\n";
  const aliasDeclaration = 'export { nativePromiseBrand } from "./alias-target.js";\r\n';
  const aliasTargetDeclaration =
    "export declare const nativePromiseBrand: ((value: unknown) => boolean) | undefined;\r\n";
  const overloadedBrowserDeclaration = [
    "export declare function nativePromiseBrand(value: unknown): boolean;",
    "export declare function nativePromiseBrand(value: string): boolean;",
    "",
  ].join("\r\n");
  const overloadedNativeDeclaration = [
    "export declare function nativePromiseBrand(value: unknown): boolean;",
    "export declare function nativePromiseBrand(value: string): boolean;",
    "export declare function nativePromiseBrand(value: number): boolean;",
    "",
  ].join("\r\n");
  const digest = (source: string) => "sha256-" + createHash("sha256").update(source).digest("hex");
  let browserSession: Awaited<ReturnType<typeof openCheckingProject>> | undefined;
  let nativeSession: Awaited<ReturnType<typeof openCheckingProject>> | undefined;

  try {
    await writeFile(join(root, "valid.d.ts"), validBrowserDeclaration, "utf8");

    await writeFile(join(root, "absent.d.ts"), absentDeclaration, "utf8");

    await writeFile(join(root, "malformed.d.ts"), malformedDeclaration, "utf8");

    await writeFile(join(root, "alias.d.ts"), aliasDeclaration, "utf8");

    await writeFile(join(root, "alias-target.d.ts"), aliasTargetDeclaration, "utf8");

    await writeFile(join(root, "overloaded.d.ts"), overloadedBrowserDeclaration, "utf8");

    const browserAdditionalFiles = await Promise.all(
      [
        "valid.d.ts",
        "absent.d.ts",
        "malformed.d.ts",
        "alias.d.ts",
        "alias-target.d.ts",
        "overloaded.d.ts",
      ].map(async (filename) => ({
        filename,
        source: await readFile(join(root, filename), "utf8"),
      })),
    );

    const browserResolver = new ModuleResolver(root, runtimeSources, "production");

    for (const specifier of [
      "./valid.js",
      "./missing-consumer.ts",
      "./malformed.js",
      "./alias.js",
      "./overloaded.js",
    ])
      expect(browserResolver.resolve(importerFilename, specifier).kind).toBe("resolved");

    expect(browserResolver.resolve(missingConsumer.filename, "./absent.js").kind).toBe("resolved");
    expect(browserResolver.resolve("alias.js", "./alias-target.js").kind).toBe("resolved");

    // Keep the failed root diagnostic independent of the two readers' checked roots.
    const missingResult = await checkProjectModules(
      [{ filename: importerFilename, source: originalSource }],
      {
        root,
        additionalFiles: browserAdditionalFiles,
      },
    );

    expect(missingResult.diagnostics).toContainEqual(
      expect.objectContaining({ code: "TS2305", severity: "error" }),
    );

    const browserOptions = requestTypingEvidenceCapture({
      root,
      resolution: browserResolver,
      additionalFiles: browserAdditionalFiles,
    });

    browserSession = await openCheckingProject(
      [{ filename: importerFilename, source: importerSource }],
      browserOptions,
    );

    await writeFile(join(root, "valid.d.ts"), validNativeDeclaration, "utf8");

    await writeFile(join(root, "overloaded.d.ts"), overloadedNativeDeclaration, "utf8");

    const nativeAdditionalFiles = await Promise.all(
      [
        "valid.d.ts",
        "absent.d.ts",
        "malformed.d.ts",
        "alias.d.ts",
        "alias-target.d.ts",
        "overloaded.d.ts",
      ].map(async (filename) => ({
        filename,
        source: await readFile(join(root, filename), "utf8"),
      })),
    );
    const nativeResolver = new ModuleResolver(root, runtimeSources, "production");

    for (const specifier of [
      "./missing-consumer.ts",
      "./malformed.js",
      "./alias.js",
      "./overloaded.js",
    ])
      expect(nativeResolver.resolve(importerFilename, specifier).kind).toBe("resolved");

    expect(nativeResolver.resolve(missingConsumer.filename, "./absent.js").kind).toBe("resolved");
    expect(nativeResolver.resolve("alias.js", "./alias-target.js").kind).toBe("resolved");

    const nativeOptions = requestTypingEvidenceCapture({
      root,
      resolution: nativeResolver,
      additionalFiles: nativeAdditionalFiles,
    });

    nativeSession = await openCheckingProject(
      [{ filename: importerFilename, source: importerSource }],
      nativeOptions,
    );

    const result = await readBrowserNativeModuleBindings({
      browserSession,
      nativeSession,
      browserRoots: [{ filename: importerFilename, source: importerSource }],
    });

    expect(result.kind).toBe("unproved");

    const browserRequest = (specifier: string) =>
      result.browser.requests.find((item) => item.request.specifier === specifier);
    const nativeRequest = (specifier: string) =>
      result.native.requests.find((item) => item.request.specifier === specifier);
    const browserValid = browserRequest("./valid.js")?.exportedMembers[0];
    const nativeValid = nativeRequest("./valid.js")?.exportedMembers[0];
    const browserAbsent = browserRequest("./absent.js")?.exportedMembers[0];
    const browserMalformed = browserRequest("./malformed.js")?.exportedMembers[0];
    const browserAliased = browserRequest("./alias.js")?.exportedMembers[0];
    const nativeAliased = nativeRequest("./alias.js")?.exportedMembers[0];
    const browserOverloaded = browserRequest("./overloaded.js")?.exportedMembers[0];
    const nativeOverloaded = nativeRequest("./overloaded.js")?.exportedMembers[0];

    expect(
      browserSession.result.diagnostics.filter((item) => item.severity === "error"),
    ).toStrictEqual([]);
    expect(
      nativeSession.result.diagnostics.filter((item) => item.severity === "error"),
    ).toStrictEqual([]);
    expect(nativeRequest("./valid.js")).toBeDefined();

    expect(nativeRequest("./valid.js")?.edge).toBeUndefined();

    expect(nativeValid?.type?.isUnion).toBe(true);

    expect(browserValid?.type?.isUnion).toBe(true);

    expect(browserValid?.type?.structuralDetailState).toBe("captured");

    expect(
      browserValid?.type?.constituents.some((item) => item.primitiveKind === "undefined"),
    ).toBe(true);

    const browserCallable = browserValid?.type?.constituents.find((item) => item.kind === "object");
    const browserSignature = browserCallable?.callSignatures?.[0];

    expect(browserCallable?.callSignatureCount).toBe(1);

    expect(browserCallable).toMatchObject({
      constructSignatureCount: 0,
      propertyCount: 0,
      indexCount: 0,
    });

    expect(browserSignature).toMatchObject({
      typeParameterCount: 0,
      hasThisParameter: false,
      hasPredicate: false,
      hasRestParameter: false,
      parameterCount: 1,
      parameterDetailState: "captured",
    });

    expect(browserSignature?.parameters?.[0]).toMatchObject({
      optional: false,
      rest: false,
      typeKind: "unknown",
    });

    expect(browserSignature?.returnTypeKind).toBe("boolean");

    expect(
      browserValid?.declarations.some(
        (item) => item.role === "member" && item.sourceDigest === digest(validBrowserDeclaration),
      ),
    ).toBe(true);

    expect(browserSignature?.declaration).toMatchObject({
      role: "call-signature",
      sourceDigest: digest(validBrowserDeclaration),
    });

    expect(
      result.browser.liveTyping.environment?.sourceFiles.some(
        (item) =>
          resolve(item.filename) === resolve(root, "valid.d.ts") &&
          item.source === validBrowserDeclaration &&
          item.digest === digest(validBrowserDeclaration),
      ),
    ).toBe(true);

    expect(browserValid?.declarations.every((item) => item.canonicalFilename === undefined)).toBe(
      true,
    );

    expect(browserSignature?.declaration?.canonicalFilename).toBeUndefined();

    expect(
      result.issues.some(
        (item) =>
          item.code === "PATH_IDENTITY_NOT_CAPTURED" &&
          item.filename !== undefined &&
          resolve(item.filename) === resolve(root, "valid.d.ts"),
      ),
    ).toBe(true);

    expect(browserAbsent?.state).toBe("missing");
    expect(nativeRequest("./absent.js")?.exportedMembers[0]?.state).toBe("missing");

    for (const request of [browserRequest("./absent.js"), nativeRequest("./absent.js")])
      expect(request?.importer.sourceDigest).toBe(digest(missingConsumer.source));

    expect(
      result.issues.some(
        (item) => item.code === "EXPORTED_MEMBER_MISSING" && item.specifier === "./absent.js",
      ),
    ).toBe(true);

    expect(browserMalformed?.type?.isUnion).toBe(false);

    expect(browserAliased).toMatchObject({
      state: "unavailable",
      reason: "member-declaration-ambiguous",
      declarationCount: 1,
      isAlias: true,
      declarations: [],
    });

    expect(browserAliased?.type).toBeUndefined();

    expect(browserAliased?.declarations).toStrictEqual([]);

    expect(nativeAliased).toMatchObject({
      state: "unavailable",
      reason: "member-declaration-ambiguous",
      declarationCount: 1,
      isAlias: true,
      declarations: [],
    });

    expect(nativeAliased?.type).toBeUndefined();

    expect(nativeAliased?.declarations).toStrictEqual([]);

    expect(browserOverloaded).toMatchObject({
      state: "unavailable",
      reason: "member-declaration-ambiguous",
      declarationCount: 2,
      isAlias: false,
      declarations: [],
    });

    expect(browserOverloaded?.type).toBeUndefined();

    expect(browserOverloaded?.declarations).toStrictEqual([]);

    expect(nativeOverloaded).toMatchObject({
      state: "unavailable",
      reason: "member-declaration-ambiguous",
      declarationCount: 3,
      isAlias: false,
      declarations: [],
    });

    expect(nativeOverloaded?.type).toBeUndefined();

    expect(nativeOverloaded?.declarations).toStrictEqual([]);

    expect(
      result.issues.some(
        (item) => item.code === "EXPORTED_MEMBER_MISMATCH" && item.specifier === "./overloaded.js",
      ),
    ).toBe(true);

    const malformedSignature = browserMalformed?.type?.constituents[0]?.callSignatures?.[0];

    expect(malformedSignature?.parameters?.[0]?.typeKind).toBe("string");

    expect(malformedSignature?.returnTypeKind).toBe("number");

    expect(
      result.issues.some(
        (item) =>
          item.code === "EXPORTED_MEMBER_SHAPE_UNSUPPORTED" && item.specifier === "./malformed.js",
      ),
    ).toBe(true);

    expect(
      nativeValid?.declarations.some(
        (item) => item.role === "member" && item.sourceDigest === digest(validNativeDeclaration),
      ),
    ).toBe(true);

    const browserMemberDeclaration = browserValid?.declarations.find(
      (item) => item.role === "member",
    );
    const nativeMemberDeclaration = nativeValid?.declarations.find(
      (item) => item.role === "member",
    );

    expect(browserMemberDeclaration?.start).toBe(nativeMemberDeclaration?.start);

    expect(browserMemberDeclaration?.end).toBe(nativeMemberDeclaration?.end);

    expect(browserMemberDeclaration?.textDigest).toBe(nativeMemberDeclaration?.textDigest);

    expect(browserMemberDeclaration?.sourceDigest).not.toBe(nativeMemberDeclaration?.sourceDigest);

    expect(
      result.issues.some(
        (item) => item.code === "EXPORTED_MEMBER_MISMATCH" && item.specifier === "./valid.js",
      ),
    ).toBe(true);

    expect(
      result.issues.some(
        (item) =>
          item.code === "EXPORTED_MEMBER_SHAPE_UNSUPPORTED" && item.specifier === "./valid.js",
      ),
    ).toBe(false);

    const nativeCallable = nativeValid?.type?.constituents.find((item) => item.kind === "object");
    const nativeSignature = nativeCallable?.callSignatures?.[0];

    expect(nativeCallable).toMatchObject({
      callSignatureCount: 1,
      constructSignatureCount: 0,
      propertyCount: 0,
      indexCount: 0,
    });

    expect(nativeSignature).toMatchObject({
      typeParameterCount: 0,
      hasThisParameter: false,
      hasPredicate: false,
      hasRestParameter: false,
      parameterCount: 1,
      parameterDetailState: "captured",
      returnTypeKind: "boolean",
    });

    expect(nativeSignature?.parameters?.[0]).toMatchObject({
      optional: false,
      rest: false,
      typeKind: "unknown",
    });

    expect(nativeSignature?.declaration?.sourceDigest).toBe(digest(validNativeDeclaration));

    expect(browserSignature?.declaration?.start).toBe(nativeSignature?.declaration?.start);

    expect(browserSignature?.declaration?.end).toBe(nativeSignature?.declaration?.end);

    expect(browserSignature?.declaration?.textDigest).toBe(
      nativeSignature?.declaration?.textDigest,
    );

    expect(browserSignature?.declaration?.sourceDigest).not.toBe(
      nativeSignature?.declaration?.sourceDigest,
    );

    expect(
      result.issues.some(
        (item) =>
          item.code === "EXPORTED_MEMBER_SHAPE_UNSUPPORTED" &&
          item.target === "native" &&
          item.specifier === "./valid.js",
      ),
    ).toBe(false);
  } finally {
    await browserSession?.dispose();

    await nativeSession?.dispose();

    await rm(root, { recursive: true, force: true });
  }
});

function singleDynamicImportSpecifier(sourceFile: SourceFile): Node {
  let moduleSpecifier: Node | undefined;
  let dynamicImportCount = 0;

  const visit = (node: Node): void => {
    if (
      isCallExpression(node) &&
      node.expression.kind === SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      isStringLiteral(node.arguments[0]!)
    ) {
      moduleSpecifier = node.arguments[0];
      dynamicImportCount++;
    }

    node.forEachChild(visit);
  };

  visit(sourceFile);

  expect(dynamicImportCount).toBe(1);

  if (!moduleSpecifier) throw new Error("The generated resume source lost its dynamic import");

  return moduleSpecifier;
}

async function generatedShellCheckingFixture() {
  const root = await mkdtemp(join(tmpdir(), "hesperia-native-generated-shell-"));
  const alias = "hesperia-app-resume-shell";
  const shell = {
    filename: resolve(root, "app.tsx"),
    source: [
      "interface ShellProps { label: string; }",
      "export default function Shell(props: ShellProps) { return <main>{props.label}</main>; }",
    ].join("\n"),
  };
  const resume = {
    filename: resolve(root, ".hesperia/generated/resume.mts"),
    source: [
      "export const resume = {",
      '  loadShell: () => import("hesperia-app-resume-shell").then(module => module.default),',
      "};",
      "export async function verifyShellProps() {",
      "  const Shell = await resume.loadShell();",
      '  const valid = Shell({ label: "checked" });',
      "  const invalid = Shell({ label: 17 });",
      "  return { valid, invalid };",
      "}",
    ].join("\n"),
  };
  const modules = [shell, resume];
  const constructorConditions = ["node", "import", "module-sync", "node-addons", "default"];

  return { root, alias, shell, resume, modules, constructorConditions };
}

test("native checking resolves a generated dynamic shell import through its captured resolver", async () => {
  const { root, alias, shell, resume, modules, constructorConditions } =
    await generatedShellCheckingFixture();
  const resolution = new ModuleResolver(
    root,
    new Map(modules.map((module) => [module.filename, module.source])),
    "production",
    {},
    new Map([[alias, shell.filename]]),
    constructorConditions,
  );
  const digest = (source: string) => "sha256-" + createHash("sha256").update(source).digest("hex");
  let session: Awaited<ReturnType<typeof openCheckingProject>> | undefined;

  try {
    const selected = resolution.resolve(resume.filename, alias);

    expect(selected.kind).toBe("resolved");

    if (selected.kind !== "resolved")
      throw new Error("The generated shell resolver did not select its captured source");

    expect(selected.filename).toBe(shell.filename);
    expect(selected.source).toBe(shell.source);
    expect(selected.digest).toBe(digest(shell.source));

    const edge = resolution.capturedRequestEdge(resume.filename, alias);

    expect(edge).toMatchObject({
      from: resume.filename,
      specifier: alias,
      outcome: "resolved",
      resolvedFilename: shell.filename,
      resolvedDigest: digest(shell.source),
      conditionPath: ["generated-entry", alias],
    });

    session = await openCheckingProject(modules, {
      root,
      resolution,
      resolutionOverrides: { browser: {} },
      checkingRoots: [resume],
    });

    const project = session.project;

    if (!project)
      throw new Error("The generated shell fixture requires its native checking project");

    const shellFile = await project.program.getSourceFile(shell.filename);
    const resumeFile = await project.program.getSourceFile(resume.filename);
    const shellView = session.views.get(normalizeFilename(shell.filename));
    const resumeView = session.views.get(normalizeFilename(resume.filename));

    if (!shellFile || !resumeFile || !shellView || !resumeView)
      throw new Error(
        "The generated shell fixture is missing an original native source or checking view",
      );

    expect(shellFile.text).toBe(shellView.source);
    expect(resumeFile.text).toBe(resumeView.source);

    const moduleSpecifier = singleDynamicImportSpecifier(resumeFile);

    const moduleSymbol = await project.checker.getSymbolAtLocation(moduleSpecifier);
    const moduleDeclarations = moduleSymbol
      ? await Promise.all(moduleSymbol.declarations.map((handle) => handle.resolve(project)))
      : [];
    const defaultSymbol = moduleSymbol
      ? await project.checker.getMemberInModuleExports(moduleSymbol, "default")
      : undefined;
    const defaultDeclarations = defaultSymbol
      ? await Promise.all(defaultSymbol.declarations.map((handle) => handle.resolve(project)))
      : [];
    const shellDeclaration = shellFile.statements
      .filter(isFunctionDeclaration)
      .find((declaration) => declaration.name?.text === "Shell");
    const errors = session.result.diagnostics.filter(
      (diagnostic) => diagnostic.severity === "error",
    );

    expect(errors.map((diagnostic) => diagnostic.code)).toStrictEqual(["TS2322"]);
    expect(
      session.result.modules
        .filter((module) => module.diagnostics.includes(errors[0]!))
        .map((module) => module.filename),
    ).toStrictEqual([resume.filename]);
    expect(errors[0]?.message).toContain("number");
    expect(errors[0]?.message).toContain("string");
    expect(moduleDeclarations).toContain(shellFile);
    expect(
      moduleDeclarations.every((declaration) => declaration?.getSourceFile() === shellFile),
    ).toBe(true);
    expect(shellDeclaration).toBeDefined();
    expect(defaultDeclarations).toContain(shellDeclaration);
    expect(
      defaultDeclarations.every((declaration) => declaration?.getSourceFile() === shellFile),
    ).toBe(true);
  } finally {
    await session?.dispose();

    await rm(root, { recursive: true, force: true });
  }
});

test.each(["uncaptured target", "conflicting issuer cache"] as const)(
  "native generated alias checking refuses %s",
  async (scenario) => {
    const { root, alias, shell, resume, modules, constructorConditions } =
      await generatedShellCheckingFixture();
    const other = {
      filename: resolve(root, "other.ts"),
      source: "export default function Other(props: { label: number }) { return props.label; }",
    };
    const capturedModules = scenario === "uncaptured target" ? [resume] : [...modules, other];
    const resolution = new ModuleResolver(
      root,
      new Map(capturedModules.map((module) => [module.filename, module.source])),
      "production",
      {},
      new Map([[alias, shell.filename]]),
      constructorConditions,
    );
    let session: Awaited<ReturnType<typeof openCheckingProject>> | undefined;

    try {
      if (scenario === "conflicting issuer cache") {
        const previous = resolution.resolveGeneratedEntry(resume.filename, alias, other.filename);

        expect(previous.kind).toBe("resolved");
        expect(resolution.capturedRequestEdge(resume.filename, alias)).toMatchObject({
          outcome: "resolved",
          resolvedFilename: other.filename,
          conditionPath: ["generated-entry", alias],
        });
      }

      expect(resolution.resolve(resume.filename, alias).kind).toBe("failure");

      session = await openCheckingProject(
        scenario === "uncaptured target" ? modules : [...modules, other],
        { root, resolution, resolutionOverrides: { browser: {} }, checkingRoots: [resume] },
      );

      const project = session.project;

      if (!project) throw new Error("The generated alias refusal needs its actual native project");

      const shellFile = await project.program.getSourceFile(shell.filename);
      const resumeFile = await project.program.getSourceFile(resume.filename);
      const shellView = session.views.get(normalizeFilename(shell.filename));
      const resumeView = session.views.get(normalizeFilename(resume.filename));

      if (!shellFile || !resumeFile || !shellView || !resumeView)
        throw new Error("The alias refusal lost its original Program sources or checking views");

      expect(shellFile.text).toBe(shellView.source);
      expect(resumeFile.text).toBe(resumeView.source);

      const errors = session.result.diagnostics.filter(
        (diagnostic) => diagnostic.severity === "error",
      );

      expect(errors.map((diagnostic) => diagnostic.code)).toStrictEqual(["TS2307"]);
      expect(
        session.result.modules
          .filter((module) => module.diagnostics.includes(errors[0]!))
          .map((module) => module.filename),
      ).toStrictEqual([resume.filename]);
      expect(errors[0]?.message).toContain(alias);
      expect(
        await project.checker.getSymbolAtLocation(singleDynamicImportSpecifier(resumeFile)),
      ).toBeUndefined();
    } finally {
      await session?.dispose();

      await rm(root, { recursive: true, force: true });
    }
  },
);

test("binding reader joins a non-root package issuer to reachable generated alias uses", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-alias-reader-"));
  const packageRoot = join(root, "node_modules", "alias-reader-runtime");
  const entryFilename = "entry.ts";
  const issuerFilename = "composition.ts";
  const secondaryIssuerFilename = "secondary-composition.ts";
  const requestSpecifier = "alias-reader-runtime/runtime";
  const aliasSpecifier = "alias-reader-runtime/runtime-generated";
  const secondaryAliasSpecifier = "alias-reader-runtime/runtime-secondary-generated";
  const entrySource = [
    `import { nativePromiseBrand as generatedBrand } from "${aliasSpecifier}";`,
    `import { type NativePromiseBrandType } from "${aliasSpecifier}";`,
    `import { nativePromiseBrand as secondaryBrand } from "${secondaryAliasSpecifier}";`,
    "export const generated = generatedBrand;",
    "export const secondary = secondaryBrand;",
    "export type GeneratedType = NativePromiseBrandType;",
  ].join("\r\n");
  const issuerSource = [
    `import { nativePromiseBrand } from "${requestSpecifier}";`,
    `import type { NativePromiseBrandType } from "${requestSpecifier}";`,
    "export const compositionBrand = nativePromiseBrand;",
    "export type CompositionBrand = NativePromiseBrandType;",
  ].join("\r\n");
  const secondaryIssuerValueSource = [
    `import { nativePromiseBrand } from "${requestSpecifier}";`,
    "export const TypeOnlyComposition = nativePromiseBrand;",
  ].join("\r\n");
  const secondaryIssuerTypeSource = [
    `import { type NativePromiseBrandType } from "${requestSpecifier}";`,
    "export type TypeOnlyComposition = NativePromiseBrandType;",
  ].join("\r\n");
  const runtimeSource = "export const nativePromiseBrand = undefined;\r\n";
  const declarationSource = [
    "export declare const nativePromiseBrand: ((value: unknown) => boolean) | undefined;",
    "export interface NativePromiseBrandType { readonly token: string; }",
    "",
  ].join("\r\n");
  const runtimeExports = {
    types: "./runtime.d.ts",
    workerd: "./runtime.js",
    browser: "./runtime.js",
    import: "./runtime.js",
    default: "./runtime.js",
  };
  const manifestSource = JSON.stringify(
    {
      name: "alias-reader-runtime",
      type: "module",
      exports: {
        "./runtime": runtimeExports,
        "./runtime-generated": runtimeExports,
        "./runtime-secondary-generated": runtimeExports,
      },
    },
    null,
    2,
  );
  const digest = (source: string) => "sha256-" + createHash("sha256").update(source).digest("hex");
  let browserSession: Awaited<ReturnType<typeof openCheckingProject>> | undefined;
  let nativeSession: Awaited<ReturnType<typeof openCheckingProject>> | undefined;

  const openTarget = async (conditions: readonly string[], secondaryIssuerSource: string) => {
    const resolution = new ModuleResolver(
      root,
      new Map([
        [entryFilename, entrySource],
        [issuerFilename, issuerSource],
        [secondaryIssuerFilename, secondaryIssuerSource],
      ]),
      "production",
      {},
      new Map(),
      conditions,
    );
    const packageRequest = resolution.resolve(issuerFilename, requestSpecifier);

    if (packageRequest.kind !== "resolved")
      throw new Error("The package issuer fixture did not resolve its runtime request");

    resolution.bindGeneratedAliasToPackageRequest(issuerFilename, requestSpecifier, aliasSpecifier);

    const secondaryPackageRequest = resolution.resolve(secondaryIssuerFilename, requestSpecifier);

    if (secondaryPackageRequest.kind !== "resolved")
      throw new Error("The secondary issuer fixture did not resolve its runtime request");

    resolution.bindGeneratedAliasToPackageRequest(
      secondaryIssuerFilename,
      requestSpecifier,
      secondaryAliasSpecifier,
    );

    const aliasRequest = resolution.resolve(entryFilename, aliasSpecifier);

    if (aliasRequest.kind !== "resolved")
      throw new Error("The generated alias fixture did not resolve its captured source");

    const secondaryAliasRequest = resolution.resolve(entryFilename, secondaryAliasSpecifier);

    if (secondaryAliasRequest.kind !== "resolved")
      throw new Error("The secondary alias fixture did not resolve its captured source");

    const declarationFile = resolution.captureCompilerEntry(join(packageRoot, "runtime.d.ts"));
    const additionalFiles = [
      {
        filename: "node_modules/alias-reader-runtime/runtime.d.ts",
        source: declarationFile.source,
      },
    ];
    const options = requestTypingEvidenceCapture({ root, resolution, additionalFiles });
    const session = await openCheckingProject(
      [
        { filename: entryFilename, source: entrySource },
        { filename: issuerFilename, source: issuerSource },
        { filename: secondaryIssuerFilename, source: secondaryIssuerSource },
      ],
      options,
    );

    return { session };
  };

  try {
    await mkdir(packageRoot, { recursive: true });

    await writeFile(join(packageRoot, "package.json"), manifestSource, "utf8");

    await writeFile(join(packageRoot, "runtime.js"), runtimeSource, "utf8");

    await writeFile(join(packageRoot, "runtime.d.ts"), declarationSource, "utf8");

    const browser = await openTarget(
      ["browser", "import", "production", "default"],
      secondaryIssuerValueSource,
    );

    browserSession = browser.session;

    const native = await openTarget(
      ["workerd", "worker", "browser", "import", "default"],
      secondaryIssuerTypeSource,
    );

    nativeSession = native.session;

    const result = await readBrowserNativeModuleBindings({
      browserSession,
      nativeSession,
      browserRoots: [{ filename: entryFilename, source: entrySource }],
    });

    expect(result.kind).toBe("unproved");

    expect(result.browser.roots.map((item) => item.filename)).toStrictEqual([entryFilename]);

    expect(result.native.roots.map((item) => item.filename)).toStrictEqual([entryFilename]);

    expect(
      result.browser.requests.some((item) => item.request.specifier === requestSpecifier),
    ).toBe(false);

    expect(result.native.requests.some((item) => item.request.specifier === requestSpecifier)).toBe(
      false,
    );

    const browserOrigin = result.browser.resolver?.generatedAliasOrigins.records.find(
      (item) => item.aliasSpecifier === aliasSpecifier,
    );
    const nativeOrigin = result.native.resolver?.generatedAliasOrigins.records.find(
      (item) => item.aliasSpecifier === aliasSpecifier,
    );
    const browserAnchor = result.browser.generatedAliasAnchors.find(
      (item) => item.origin.aliasSpecifier === aliasSpecifier,
    );
    const nativeAnchor = result.native.generatedAliasAnchors.find(
      (item) => item.origin.aliasSpecifier === aliasSpecifier,
    );
    const browserSecondaryAnchor = result.browser.generatedAliasAnchors.find(
      (item) => item.origin.aliasSpecifier === secondaryAliasSpecifier,
    );
    const nativeSecondaryAnchor = result.native.generatedAliasAnchors.find(
      (item) => item.origin.aliasSpecifier === secondaryAliasSpecifier,
    );

    expect(result.browser.resolver?.generatedAliasOrigins.state).toBe("captured");

    expect(result.native.resolver?.generatedAliasOrigins.state).toBe("captured");

    expect(browserOrigin).toMatchObject({
      aliasSpecifier,
      issuerSourceDigest: digest(issuerSource),
      requestSpecifier,
      packageName: "alias-reader-runtime",
      packageSubpath: "./runtime",
      packageManifest: join(packageRoot, "package.json"),
      packageManifestDigest: digest(manifestSource),
      resolvedFilename: join(packageRoot, "runtime.js"),
      resolvedDigest: digest(runtimeSource),
    });

    expect(nativeOrigin).toMatchObject({
      aliasSpecifier,
      issuerSourceDigest: digest(issuerSource),
      requestSpecifier,
      packageName: "alias-reader-runtime",
      packageSubpath: "./runtime",
      packageManifest: join(packageRoot, "package.json"),
      packageManifestDigest: digest(manifestSource),
      resolvedFilename: join(packageRoot, "runtime.js"),
      resolvedDigest: digest(runtimeSource),
    });

    expect({
      packageName: browserOrigin?.packageName,
      packageSubpath: browserOrigin?.packageSubpath,
      packageManifest: browserOrigin?.packageManifest,
      packageManifestDigest: browserOrigin?.packageManifestDigest,
      resolvedFilename: browserOrigin?.resolvedFilename,
      resolvedDigest: browserOrigin?.resolvedDigest,
    }).toStrictEqual({
      packageName: nativeOrigin?.packageName,
      packageSubpath: nativeOrigin?.packageSubpath,
      packageManifest: nativeOrigin?.packageManifest,
      packageManifestDigest: nativeOrigin?.packageManifestDigest,
      resolvedFilename: nativeOrigin?.resolvedFilename,
      resolvedDigest: nativeOrigin?.resolvedDigest,
    });

    expect(browserOrigin?.effectiveConditions).not.toStrictEqual(nativeOrigin?.effectiveConditions);

    expect(
      result.issues.some(
        (item) =>
          item.code === "GENERATED_ALIAS_ORIGIN_UNAVAILABLE" &&
          item.target === "both" &&
          item.specifier === aliasSpecifier,
      ),
    ).toBe(false);

    expect(browserAnchor).toMatchObject({
      state: "observed",
      issuerOwner: "checked-module",
      origin: { aliasSpecifier, requestSpecifier },
      programSource: {
        sourceDigest: digest(issuerSource),
      },
    });

    expect(resolve(browserAnchor?.programSource?.filename ?? "")).toBe(
      resolve(root, issuerFilename),
    );

    expect(browserAnchor?.requests).toHaveLength(2);

    expect(browserAnchor?.requests[0]).toMatchObject({
      relation: "package-request",
      kind: "import",
      specifier: requestSpecifier,
      valueImport: true,
      typeOnly: false,
      edge: { outcome: "resolved", specifier: requestSpecifier },
    });

    expect(browserAnchor?.requests[1]).toMatchObject({
      relation: "package-request",
      kind: "import",
      specifier: requestSpecifier,
      typeOnly: true,
      valueImport: false,
      bindings: [{ importedName: "NativePromiseBrandType", typeOnly: true }],
    });

    expect(browserAnchor?.requests[1]?.edge).toBeUndefined();

    expect(nativeAnchor).toMatchObject({
      state: "observed",
      issuerOwner: "checked-module",
      origin: { aliasSpecifier, requestSpecifier },
      programSource: { sourceDigest: digest(issuerSource) },
    });

    expect(nativeAnchor?.requests).toHaveLength(2);

    expect(nativeAnchor?.requests[1]).toMatchObject({
      relation: "package-request",
      kind: "import",
      specifier: requestSpecifier,
      typeOnly: true,
      valueImport: false,
      bindings: [{ importedName: "NativePromiseBrandType", typeOnly: true }],
    });

    expect(nativeAnchor?.requests[1]?.edge).toBeUndefined();

    expect(browserSecondaryAnchor).toMatchObject({
      state: "observed",
      issuerOwner: "checked-module",
      origin: { aliasSpecifier: secondaryAliasSpecifier, requestSpecifier },
      programSource: { sourceDigest: digest(secondaryIssuerValueSource) },
    });

    expect(browserSecondaryAnchor?.requests).toHaveLength(1);

    expect(browserSecondaryAnchor?.requests[0]).toMatchObject({
      relation: "package-request",
      kind: "import",
      specifier: requestSpecifier,
      typeOnly: false,
      valueImport: true,
      bindings: [{ importedName: "nativePromiseBrand", typeOnly: false }],
    });

    expect(nativeSecondaryAnchor).toMatchObject({
      state: "unavailable",
      issuerOwner: "checked-module",
      origin: { aliasSpecifier: secondaryAliasSpecifier, requestSpecifier },
      programSource: { sourceDigest: digest(secondaryIssuerTypeSource) },
    });

    expect(nativeSecondaryAnchor?.requests).toHaveLength(1);

    expect(nativeSecondaryAnchor?.requests[0]).toMatchObject({
      relation: "package-request",
      kind: "import",
      specifier: requestSpecifier,
      typeOnly: false,
      valueImport: false,
      bindings: [{ importedName: "NativePromiseBrandType", typeOnly: true }],
    });

    expect(nativeSecondaryAnchor?.requests[0]?.edge).toBeUndefined();

    const browserAliasRequests = result.browser.requests.filter(
      (item) => item.request.specifier === aliasSpecifier,
    );
    const browserValueAlias = browserAliasRequests.find((item) =>
      item.request.bindings.some((binding) => !binding.typeOnly),
    );
    const browserTypeOnlyAlias = browserAliasRequests.find(
      (item) =>
        item.request.bindings.length > 0 &&
        item.request.bindings.every((binding) => binding.typeOnly),
    );
    const nativeAliasRequests = result.native.requests.filter(
      (item) => item.request.specifier === aliasSpecifier,
    );
    const nativeTypeOnlyAlias = nativeAliasRequests.find(
      (item) =>
        item.request.bindings.length > 0 &&
        item.request.bindings.every((binding) => binding.typeOnly),
    );

    expect(browserValueAlias?.generatedAliasRelation).toBe("generated-alias");

    expect(browserValueAlias?.generatedAliasOrigin).toMatchObject({
      aliasSpecifier,
      requestSpecifier,
      issuerSourceDigest: digest(issuerSource),
      resolvedFilename: join(packageRoot, "runtime.js"),
      resolvedDigest: digest(runtimeSource),
    });

    expect(browserValueAlias?.edge?.conditionPath?.[0]).toBe("generated-entry");

    expect(browserTypeOnlyAlias?.generatedAliasOrigin).toBeUndefined();

    expect(browserTypeOnlyAlias?.generatedAliasRelation).toBeUndefined();

    expect(browserTypeOnlyAlias?.edge).toBeUndefined();

    expect(nativeTypeOnlyAlias?.generatedAliasOrigin).toBeUndefined();

    expect(nativeTypeOnlyAlias?.generatedAliasRelation).toBeUndefined();

    expect(nativeTypeOnlyAlias?.edge).toBeUndefined();

    const browserSecondaryAlias = result.browser.requests.find(
      (item) => item.request.specifier === secondaryAliasSpecifier,
    );
    const nativeSecondaryAlias = result.native.requests.find(
      (item) => item.request.specifier === secondaryAliasSpecifier,
    );

    expect(browserSecondaryAlias?.generatedAliasRelation).toBe("generated-alias");

    expect(browserSecondaryAlias?.generatedAliasOrigin).toMatchObject({
      aliasSpecifier: secondaryAliasSpecifier,
      requestSpecifier,
      issuerSourceDigest: digest(secondaryIssuerValueSource),
      resolvedFilename: join(packageRoot, "runtime.js"),
      resolvedDigest: digest(runtimeSource),
    });

    expect(nativeSecondaryAlias?.generatedAliasOrigin).toBeUndefined();

    expect(nativeSecondaryAlias?.generatedAliasRelation).toBeUndefined();

    expect(nativeSecondaryAlias?.edge?.conditionPath?.[0]).toBe("generated-entry");

    expect(
      result.issues.some(
        (item) =>
          item.code === "PROGRAM_SOURCE_MISSING" &&
          item.target === "browser" &&
          resolve(item.filename ?? "") === resolve(packageRoot, "runtime.js"),
      ),
    ).toBe(true);

    expect(
      result.issues.some(
        (item) =>
          item.code === "PROGRAM_SOURCE_MISSING" &&
          item.target === "native" &&
          resolve(item.filename ?? "") === resolve(packageRoot, "runtime.js"),
      ),
    ).toBe(true);

    expect(
      result.issues.some(
        (item) =>
          item.code === "GENERATED_ALIAS_ORIGIN_UNAVAILABLE" &&
          item.specifier === secondaryAliasSpecifier,
      ),
    ).toBe(true);

    expect(
      result.issues.some(
        (item) =>
          item.code === "GENERATED_ALIAS_ANCHOR_UNAVAILABLE" &&
          item.filename !== undefined &&
          resolve(item.filename) === resolve(root, issuerFilename),
      ),
    ).toBe(false);

    expect(
      result.issues.some(
        (item) =>
          item.code === "GENERATED_ALIAS_ANCHOR_UNAVAILABLE" &&
          item.filename !== undefined &&
          resolve(item.filename) === resolve(root, secondaryIssuerFilename),
      ),
    ).toBe(true);
  } finally {
    await browserSession?.dispose();

    await nativeSession?.dispose();

    await rm(root, { recursive: true, force: true });
  }
});

test("checking and editor snapshots report compiler rejection at authored positions", async () => {
  const filename = "invalid-paragraph-tree.tsx";
  const source =
    'const label: string = "🐈";\r\nexport function App() { return <p><div>{label}</div></p>; }';
  const compiled = await compile(source, { filename });
  const expected = compiled.diagnostics.find((item) => item.code === "HES-HTML-CONTEXT");

  if (!expected) throw new Error("The compiler accepted an invalid paragraph tree");

  expect(expected?.severity).toBe("error");

  expect(compiled.code).toBe("");

  const checked = await checkProjectModules([{ filename, source }]);

  expect(checked.diagnostics).toContainEqual(expected);

  const editor = await EditorProject.create([{ filename, source }]);

  try {
    expect(editor.diagnostics.diagnostics).toContainEqual(expected);
  } finally {
    await editor.dispose();
  }
});

test("binding body reads fail emission and checking at the authored call", async () => {
  const filename = "invalid-binding-read.tsx";
  const source =
    'import { client } from "hesperia";\r\ntype Target = HTMLInputElement;\r\nexport function App() { const label = "🐈"; const input = client.bind<Target>(); input().focus(); return <input bind={input} />; }';
  const compiled = await compile(source, { filename });
  const diagnostic = compiled.diagnostics.find((item) => item.code === "HES-BIND-BODY");

  expect(diagnostic).toMatchObject({
    code: "HES-BIND-BODY",
    severity: "error",
    span: { start: source.indexOf("input()"), end: source.indexOf("input()") + 7 },
  });

  expect(compiled.code).toBe("");

  if (!diagnostic) throw new Error("The compiler accepted a binding body read");

  expect((await checkProjectModules([{ filename, source }])).diagnostics).toContainEqual(
    diagnostic,
  );
});

test("checking retains spread and nested JSX expressions with exact authored offsets", async () => {
  const source =
    'const emoji = "🐈";\r\nexport function App() {\r\n const field = <input />;\r\n return <div {...missingSpread}>{field.nonexistent()} {true ? <input value={missingValue} /> : null}</div>;\r\n}';
  const result = await checkProjectModules([{ filename: "mapped-expressions.tsx", source }]);

  for (const [code, word] of [
    ["TS2304", "missingSpread"],
    ["TS2339", "nonexistent"],
    ["TS2304", "missingValue"],
  ]) {
    expect(
      result.diagnostics.some(
        (item) => item.code === code && item.span?.start === source.indexOf(word!),
      ),
    ).toBe(true);
  }
});

test("checking retains source SVG facts with whole-path unknowns and separate branches", async () => {
  const filename = "svg-candidate-facts.tsx";
  const source = [
    'import { type Component, type Rendered } from "hesperia";',
    "type Props = { choose: boolean; pathData: string; imageHref: string; spread: { d: string } };",
    "export function App(props: Props) {",
    "  return <svg>",
    '    <path d="M0 0" />',
    '    <path d="M0 0 1 1" />',
    '    <path d="M0\f0 L1e1-.5" />',
    '    <path d="M0 0 A1 1 0 0110 10" />',
    '    <path d="M0 0 A-1 -2 0 0 1 3 4" />',
    '    <path d="M0 0 L1 1 2" />',
    '    <path d="M5. 1" />',
    "    <path d={props.pathData} />",
    '    <path d="L1 1" />',
    '    <path d="M0 0 Z" />',
    '    <path d="M0 0 L1 1" {...props.spread} />',
    '    <image href="data:image/png;base64,SGVsbG8=#preview" />',
    '    <image href="/icons/pixel.png" />',
    "    <image href={props.imageHref} />",
    '    <image href="data:,a " />',
    '    <image href="data:,a%20" />',
    '    <image href="data:image/png;name=pixel;BASE64,QQ%3D%3D#preview" />',
    '    <image href="data:,a%#preview" />',
    '    <image href="data:,a%G0" />',
    '    <image href="data:image;base64,QQ==" />',
    '    <image href="data:image/png;base64;name=pixel,QQ==" />',
    '    {props.choose ? <path d="M0 0 1 1" /> : <path d="M0 0 L1 1" />}',
    "  </svg>;",
    "}",
    "function ComponentSlot(props: Component.Props<{",
    "  children?: Rendered;",
    "  icon?: Rendered;",
    "}>) { return null; }",
    "export function ComponentOwner() {",
    '  return <ComponentSlot icon={<svg><path d="M0 0 1 1" /></svg>}>',
    '    <svg><path d="M0 0 1 1" /></svg>',
    "  </ComponentSlot>;",
    "}",
  ].join("\n");
  const session = await openCheckingProject([{ filename, source }]);

  try {
    const facts = session.analyses.get(filename)?.svgFacts;

    expect(session.result.diagnostics.filter((item) => item.code === "HES-EXPRESSION")).toEqual([]);
    expect(facts?.availability).toBe("available");

    if (!facts || facts.availability !== "available")
      throw new Error("The normal checking analysis did not retain SVG candidate facts");

    const root = facts.roots[0];
    const staticBranch = root?.branches.find((branch) => branch.branchId === "static");

    expect(staticBranch?.sourceExtent.complete).toBe(false);
    expect(staticBranch?.sourceExtent.unknowns).toContainEqual(
      expect.objectContaining({ reason: "spread-attribute" }),
    );
    expect(root?.span).toEqual({
      start: source.indexOf("<svg>"),
      end: source.indexOf("</svg>") + "</svg>".length,
    });

    for (const [site, element, attribute] of [
      [staticBranch?.pathSites[0], '<path d="M0 0" />', 'd="M0 0"'],
      [staticBranch?.pathSites[7], "<path d={props.pathData} />", "d={props.pathData}"],
      [
        staticBranch?.imageSites[0],
        '<image href="data:image/png;base64,SGVsbG8=#preview" />',
        'href="data:image/png;base64,SGVsbG8=#preview"',
      ],
    ] as const) {
      const elementStart = source.indexOf(element);
      const attributeStart = source.indexOf(attribute, elementStart);

      expect(site?.elementSpan).toEqual({
        start: elementStart,
        end: elementStart + element.length,
      });
      expect(site?.attributeSpan).toEqual({
        start: attributeStart,
        end: attributeStart + attribute.length,
      });
    }

    expect(staticBranch?.knownElementSites).toBe(22);
    expect(staticBranch?.pathSites.map((site) => [site.status, site.segmentCount])).toEqual([
      ["complete", 0],
      ["complete", 1],
      ["complete", 1],
      ["complete", 1],
      ["complete", 1],
      ["unknown", undefined],
      ["unknown", undefined],
      ["unknown", undefined],
      ["unknown", undefined],
      ["complete", 0],
      ["unknown", undefined],
    ]);
    expect(staticBranch?.pathSites[10]).toMatchObject({
      status: "unknown",
      unknownReason: "spread-attribute",
    });
    expect(staticBranch?.imageSites).toMatchObject([
      { status: "inline-data", payloadOctets: 5 },
      { status: "external" },
      { status: "unknown", unknownReason: "dynamic-image-href" },
      { status: "unknown", unknownReason: "unsupported-inline-data-url" },
      { status: "inline-data", payloadOctets: 2 },
      { status: "inline-data", payloadOctets: 1 },
      { status: "unknown", unknownReason: "unsupported-inline-data-url" },
      { status: "unknown", unknownReason: "unsupported-inline-data-url" },
      { status: "unknown", unknownReason: "unsupported-inline-data-url" },
      { status: "unknown", unknownReason: "unsupported-inline-data-url" },
    ]);

    for (const site of staticBranch?.imageSites ?? []) {
      if (site.status !== "inline-data") expect(site).not.toHaveProperty("payloadOctets");
    }

    expect(staticBranch?.runtimeExtent.status).toBe("unknown");

    const alternatives = root?.branches.filter((branch) => branch.branchId !== "static");

    expect(alternatives).toHaveLength(2);
    expect(alternatives?.map((branch) => branch.pathSites[0]?.segmentCount)).toEqual([1, 1]);
    expect(alternatives?.every((branch) => branch.knownElementSites === 1)).toBe(true);

    const componentRoots = facts.roots.slice(1);

    expect(componentRoots).toHaveLength(2);
    expect(
      componentRoots.map((componentRoot) => componentRoot.branches[0]?.pathSites[0]?.segmentCount),
    ).toEqual([1, 1]);
    expect(
      componentRoots.every((componentRoot) =>
        componentRoot.branches[0]?.runtimeExtent.unknowns.some(
          (item) => item.reason === "component-expansion",
        ),
      ),
    ).toBe(true);
    expect(source.length).toBe(1322);
    expect(session.result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "HES-SPREAD" }),
        expect.objectContaining({ code: "TS2783" }),
      ]),
    );
    const analysis = session.analyses.get(filename);

    expect(analysis && checkedAnalysisOrigin(analysis)).toBeUndefined();
    expect(componentRoots.map((componentRoot) => componentRoot.span)).toEqual([
      { start: 1229, end: 1261 },
      { start: 1268, end: 1300 },
    ]);

    for (const componentRoot of componentRoots) {
      if (!componentRoot.span) throw new Error("SVG root has no proven authored span");
      expect(source.slice(componentRoot.span.start, componentRoot.span.end)).toBe(
        '<svg><path d="M0 0 1 1" /></svg>',
      );
    }
  } finally {
    await session.dispose();
  }
});

test("checked SVG sites retain independent choices and namespace re-entry", async () => {
  const filename = "svg-branches.tsx";
  const source = `function probe(value: unknown) { return Boolean(value); }
export function choose(flag: boolean) {
  const a = flag ? () => <svg id="first" /> : () => <svg id="second" />;
  const b = flag ? () => <svg id="third" /> : () => <svg id="fourth" />;
  const c = flag && (() => <svg id="right" />);

  if (probe(() => { return <svg id="test" />; })) return a;

  switch (probe(() => { return <svg id="discriminant" />; })) {
    case true: return b;
    default: return c;
  }
}

function label(input: unknown) { return String(Boolean(input)); }
export function Deferred() {
  return <main>{label(() => { return <svg id="child"><path d="M0 0 L1 1" /></svg>; })}</main>;
}

export function Diagram() {
  return <svg on:click={() => {
    probe(() => { return <svg id="deferred"><circle /></svg>; });
  }}><foreignObject><svg><path d="M0 0 L1 1" /></svg></foreignObject></svg>;
}`;
  const attributes = "svg-data-attributes.tsx";
  const attributeSource = `import type { Component } from "hesperia";
export function DataAttributes(props: Component.Props<{ shape: string; url: string }>) {
  return <svg>
    <path on:d={() => {}} d="M0 0 H1" />
    <path on:d={() => {}} />
    <path d={"M0 0 1 1 2 2 Z"} />
    <path d={\`M0 0 H\\x31 2 3\`} />
    <path d={props.shape()} on:d={() => {}} />
    <image on:href={() => {}} href="data:,abc" />
    <image on:href={() => {}} />
    <image href={"data:image/png;base64,QQ%3D%3D#preview "} />
    <image href={\`data:,%23%3F#ignored \`} />
    <image href={props.url()} on:href={() => {}} />
    <image href="data:,%2#0" />
    <image href="data:;base64,Q%0AQ==" />
    <image href="data:;base64,QQ==A#preview" />
    <image href="data:,a?ignored#preview" />
    <image href="data:,a #preview " />
    <image href="data:,a%20🙂" />
    <image href={\`data:,\${props.url()}\`} />
    <image href={"/picture.svg"} />
    <image href={\`icons/panel.svg\`} />
    <image href={""} />
    <image xlink:href="data:,legacy" href="data:,A" />
    <image href={"data:,BC"} xlink:href="data:,legacy" />
    <image xlink:href="data:,legacy" href="" />
    <image href="data:,%G0" xlink:href="data:,legacy" />
    <image xlink:href="data:,legacy" href={props.url() + "#live"} />
    <image xlink:href="data:,fallback" />
  </svg>;
}`;
  const plain = "ordinary-module.ts";
  const session = await openCheckingProject([
    { filename, source },
    { filename: attributes, source: attributeSource },
    {
      filename: plain,
      source:
        "export function sum(values: number[]) { let n = 0; for (const item of values) n += item; return n; }",
    },
  ]);

  try {
    expect(session.result.diagnostics.filter((item) => item.severity === "error")).toStrictEqual(
      [],
    );
    expect(session.analyses.get(plain)?.svgFacts).toStrictEqual({
      availability: "available",
      roots: [],
      unknowns: [],
    });
    const facts = session.analyses.get(filename)?.svgFacts;

    if (!facts || facts.availability !== "available") throw new Error("Missing checked SVG sites");

    const data = session.analyses.get(attributes)?.svgFacts;
    const observed = data?.roots[0]?.branches[0];

    if (!observed) throw new Error("Missing SVG attribute facts");

    expect(observed.knownElementSites).toBe(27);
    expect(observed.pathSites.map((site) => [site.status, site.segmentCount])).toStrictEqual([
      ["complete", 1],
      ["absent", undefined],
      ["complete", 2],
      ["complete", 3],
      ["unknown", undefined],
    ]);
    expect(observed.imageSites.map((site) => [site.status, site.payloadOctets])).toStrictEqual([
      ["inline-data", 3],
      ["absent", undefined],
      ["inline-data", 1],
      ["inline-data", 2],
      ["unknown", undefined],
      ["unknown", undefined],
      ["inline-data", 1],
      ["unknown", undefined],
      ["unknown", undefined],
      ["inline-data", 2],
      ["inline-data", 6],
      ["unknown", undefined],
      ["external", undefined],
      ["external", undefined],
      ["absent", undefined],
      ["inline-data", 1],
      ["inline-data", 2],
      ["absent", undefined],
      ["unknown", undefined],
      ["unknown", undefined],
      ["inline-data", 8],
    ]);

    for (const [site, text] of [
      [observed.pathSites[0], 'd="M0 0 H1"'],
      [observed.pathSites[2], 'd={"M0 0 1 1 2 2 Z"}'],
      [observed.pathSites[4], "d={props.shape()}"],
      [observed.imageSites[0], 'href="data:,abc"'],
      [observed.imageSites[2], 'href={"data:image/png;base64,QQ%3D%3D#preview "}'],
      [observed.imageSites[4], "href={props.url()}"],
      [observed.imageSites[12], 'href={"/picture.svg"}'],
      [observed.imageSites[13], "href={`icons/panel.svg`}"],
      [observed.imageSites[14], 'href={""}'],
      [observed.imageSites[15], 'href="data:,A"'],
      [observed.imageSites[16], 'href={"data:,BC"}'],
      [observed.imageSites[17], 'href=""'],
      [observed.imageSites[18], 'href="data:,%G0"'],
      [observed.imageSites[19], 'href={props.url() + "#live"}'],
      [observed.imageSites[20], 'xlink:href="data:,fallback"'],
    ] as const) {
      const start = attributeSource.indexOf(text);

      expect(start).toBeGreaterThanOrEqual(0);
      expect(site?.attributeSpan).toStrictEqual({ start, end: start + text.length });
    }

    expect(observed.pathSites[1]).not.toHaveProperty("attributeSpan");
    expect(observed.imageSites[1]).not.toHaveProperty("attributeSpan");
    expect(observed.pathSites[4]?.unknownReason).toBe("dynamic-path-data");
    expect(observed.imageSites[4]?.unknownReason).toBe("dynamic-image-href");
    expect(observed.imageSites[11]?.unknownReason).toBe("dynamic-image-href");
    expect(observed.imageSites[18]?.unknownReason).toBe("unsupported-inline-data-url");
    expect(observed.imageSites[19]?.unknownReason).toBe("dynamic-image-href");

    const branches = new Set<string>();

    for (const id of ["first", "second", "third", "fourth", "right", "test", "discriminant"]) {
      const html = `<svg id="${id}" />`;
      const root = facts.roots.find(
        (root) => root.span && source.slice(root.span.start, root.span.end) === html,
      );

      expect(root?.branches).toHaveLength(1);

      const branch = root?.branches[0];

      if (!branch) throw new Error(`Missing SVG branch for ${id}`);

      if (id === "test" || id === "discriminant") expect(branch.branchId).toBe("static");
      else {
        expect(branch.branchId).not.toBe("static");
        branches.add(branch.branchId);
      }
    }

    expect(branches.size).toBe(5);
    expect(facts.roots).toHaveLength(11);
    const child = facts.roots.find(
      (root) => root.span?.start === source.indexOf('<svg id="child">'),
    );

    expect(child?.branches[0]?.pathSites[0]?.segmentCount).toBe(1);
    expect(child?.branches[0]?.runtimeExtent.unknowns).toContainEqual(
      expect.objectContaining({ reason: "dynamic-child" }),
    );
    const deferred = facts.roots.find(
      (root) => root.span?.start === source.indexOf('<svg id="deferred">'),
    );

    expect(deferred?.branches[0]?.knownElementSites).toBe(2);
    const outer = facts.roots.find((root) => root.span?.start === source.indexOf("<svg on:click"));
    const inner = facts.roots.find((root) => root.span?.start === source.indexOf("<svg><path"));

    expect(outer?.branches[0]?.sourceExtent.complete).toBe(false);
    expect(outer?.branches[0]?.knownElementSites).toBe(2);
    expect(inner?.branches[0]?.knownElementSites).toBe(2);
    expect(inner?.branches[0]?.pathSites[0]?.segmentCount).toBe(1);
  } finally {
    await session.dispose();
  }
});

test("checking preserves authored SVG ranges across duplicate roots, erased types, and UTF-16", async () => {
  const path = '<path d="M0 0" />';
  const image = '<image href="/icon.png" />';
  const duplicateRoot = `<svg>${path}${image}</svg>`;
  const typedPath = '<path d={"M0 0" as string} />';
  const typedImage = '<image href={"/icon.png" as string} />';
  const typedRoot = `<svg>${typedPath}${typedImage}</svg>`;
  const unicodeRoot = `<svg>\r\n  <text>á🐈</text>\r\n  ${path}\r\n  ${image}\r\n</svg>`;
  const cases = [
    {
      filename: "svg-duplicate-roots.tsx",
      source: `export function Duplicate() { return <>${duplicateRoot}${duplicateRoot}</>; }`,
      roots: [duplicateRoot, duplicateRoot],
      path,
      pathAttribute: 'd="M0 0"',
      image,
      imageAttribute: 'href="/icon.png"',
      elementCount: 3,
    },
    {
      filename: "svg-erased-types.tsx",
      source: `export function Typed() { return ${typedRoot}; }`,
      roots: [typedRoot],
      path: typedPath,
      pathAttribute: 'd={"M0 0" as string}',
      image: typedImage,
      imageAttribute: 'href={"/icon.png" as string}',
      elementCount: 3,
    },
    {
      filename: "svg-utf16-crlf.tsx",
      source: `// 🐈\r\nexport function Unicode() {\r\n  return ${unicodeRoot};\r\n}`,
      roots: [unicodeRoot],
      path,
      pathAttribute: 'd="M0 0"',
      image,
      imageAttribute: 'href="/icon.png"',
      elementCount: 4,
    },
  ];
  const session = await openCheckingProject(
    cases.map(({ filename, source }) => ({ filename, source })),
  );

  try {
    expect(
      session.result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    ).toStrictEqual([]);

    for (const item of cases) {
      const facts = session.analyses.get(item.filename)?.svgFacts;

      expect(facts?.availability).toBe("available");

      if (!facts || facts.availability !== "available")
        throw new Error(`SVG facts were unavailable for ${item.filename}`);

      expect(facts.roots).toHaveLength(item.roots.length);
      let nextRoot = 0;

      for (const [index, rootText] of item.roots.entries()) {
        const rootStart = item.source.indexOf(rootText, nextRoot);

        expect(rootStart).toBeGreaterThanOrEqual(nextRoot);
        const rootEnd = rootStart + rootText.length;
        const pathStart = item.source.indexOf(item.path, rootStart);
        const imageStart = item.source.indexOf(item.image, rootStart);
        const pathAttributeStart = item.source.indexOf(item.pathAttribute, pathStart);
        const imageAttributeStart = item.source.indexOf(item.imageAttribute, imageStart);

        expect(pathStart).toBeGreaterThanOrEqual(rootStart);
        expect(imageStart).toBeGreaterThanOrEqual(rootStart);
        expect(pathStart + item.path.length).toBeLessThanOrEqual(rootEnd);
        expect(imageStart + item.image.length).toBeLessThanOrEqual(rootEnd);
        expect(pathAttributeStart).toBeGreaterThanOrEqual(pathStart);
        expect(imageAttributeStart).toBeGreaterThanOrEqual(imageStart);
        expect(pathAttributeStart + item.pathAttribute.length).toBeLessThanOrEqual(
          pathStart + item.path.length,
        );
        expect(imageAttributeStart + item.imageAttribute.length).toBeLessThanOrEqual(
          imageStart + item.image.length,
        );

        const root = facts.roots[index];
        const branch = root?.branches.find((candidate) => candidate.branchId === "static");

        expect(root?.span).toStrictEqual({ start: rootStart, end: rootEnd });
        expect(branch?.knownElementSites).toBe(item.elementCount);
        expect(branch?.pathSites).toHaveLength(1);
        expect(branch?.imageSites).toHaveLength(1);
        expect(branch?.pathSites[0]?.elementSpan).toStrictEqual({
          start: pathStart,
          end: pathStart + item.path.length,
        });
        expect(branch?.pathSites[0]?.attributeSpan).toStrictEqual({
          start: pathAttributeStart,
          end: pathAttributeStart + item.pathAttribute.length,
        });
        expect(branch?.imageSites[0]?.elementSpan).toStrictEqual({
          start: imageStart,
          end: imageStart + item.image.length,
        });
        expect(branch?.imageSites[0]?.attributeSpan).toStrictEqual({
          start: imageAttributeStart,
          end: imageAttributeStart + item.imageAttribute.length,
        });
        nextRoot = rootEnd;
      }
    }
  } finally {
    await session.dispose();
  }
});

test("SVG facts retain both authored roots for a checked optional Rendered prop", async () => {
  const filename = "svg-checked-optional-prop.tsx";
  const source = `import { type Component, type Rendered } from "hesperia";
function ComponentSlot(props: Component.Props<{
  children?: Rendered;
  icon?: Rendered;
}>) { return null; }
export function ComponentOwner() {
  return <ComponentSlot icon={<svg><path d="M0 0 1 1" /></svg>}>
    <svg><path d="M0 0 1 1" /></svg>
  </ComponentSlot>;
}`;
  const session = await openCheckingProject([{ filename, source }]);

  try {
    expect(session.result.diagnostics).toEqual([]);
    const analysis = session.analyses.get(filename);

    expect(analysis && checkedAnalysisOrigin(analysis)).toBeDefined();
    const facts = analysis?.svgFacts;

    expect(facts?.availability).toBe("available");
    if (!facts || facts.availability !== "available") throw new Error("SVG facts unavailable");
    expect(facts.roots.map((root) => root.span)).toEqual([
      { start: 234, end: 266 },
      { start: 273, end: 305 },
    ]);

    for (const root of facts.roots) {
      if (!root.span) throw new Error("SVG root has no proven authored span");
      expect(source.slice(root.span.start, root.span.end)).toBe('<svg><path d="M0 0 1 1" /></svg>');
    }

    const emitted = emitCheckingSession(session);

    expect(emitted.checking.diagnostics).toEqual([]);
    expect(emitted.modules.get(filename)?.code).toBeTruthy();
  } finally {
    await session.dispose();
  }
});
test("native property types also check attributes supplied through a spread", async () => {
  const source =
    'export function App() { const props = { disabled: "no" }; return <button {...props} />; }';
  const result = await checkProjectModules([{ filename: "spread-types.tsx", source }]);

  expect(
    result.diagnostics.some(
      (item) => item.severity === "error" && item.message.includes("disabled"),
    ),
  ).toBe(true);
});

test("unsafe permission recognizes Hesperia marker imports without rejecting unrelated methods", async () => {
  const plain = await checkProjectModules([
    {
      filename: "plain-method.tsx",
      source: 'const object = { unsafeHTML() { return "plain"; } }; object.unsafeHTML();',
    },
  ]);

  expect(plain.diagnostics).toStrictEqual([]);

  const alias = await checkProjectModules([
    {
      filename: "aliased-marker.tsx",
      source:
        'import { unsafeHTML as insert } from "hesperia/client"; export function App(){ return insert(<article />, "text"); }',
    },
  ]);

  expect(alias.diagnostics.some((item) => item.code === "HES-RAW-DISABLED")).toBe(true);
});

test("editor positions round-trip inside authored JSX expressions", async () => {
  const filename = "editor-positions.tsx";
  const source =
    "export function App(){ const field = <input />; return <div title={field.value}>{field.value}</div>; }";
  const session = await openCheckingProject([{ filename, source }]);

  try {
    expect(session.result.diagnostics).toStrictEqual([]);

    const view = [...session.views.values()][0]!;
    const position = source.lastIndexOf("field.value") + "field.".length;
    const generated = view.generatedOffset(position);

    expect(view.source.slice(generated, generated + 5)).toBe("value");

    expect(view.mapOffset(generated)).toBe(position);
  } finally {
    await session.dispose();
  }
});

test("route loader analysis retains native default-member callability in its checking session", async () => {
  const root = process.cwd();
  const callableFilename = resolve(root, "src/routes/callable/+route.ts");
  const undefinedFilename = resolve(root, "src/routes/undefined/+route.ts");
  const absentFilename = resolve(root, "src/routes/absent/+route.ts");
  const missingFilename = resolve(root, "src/routes/missing/+route.ts");
  const pageSource = "export default function Page() { return null; }";
  const session = await openCheckingProject(
    [
      {
        filename: callableFilename,
        source: `import { route as defineRoute, type Route } from "hesperia/routing";
const load: Route.Load = ({ request }) => request.url;
export default defineRoute({ load });`,
      },
      {
        filename: resolve(root, "src/routes/callable/+page.tsx"),
        source: pageSource,
      },
      {
        filename: undefinedFilename,
        source:
          'import { route } from "hesperia/routing"; export default route({ load: undefined });',
      },
      {
        filename: resolve(root, "src/routes/undefined/+page.tsx"),
        source: pageSource,
      },
      {
        filename: absentFilename,
        source: 'import { route } from "hesperia/routing"; export default route({});',
      },
      {
        filename: resolve(root, "src/routes/absent/+page.tsx"),
        source: pageSource,
      },
    ],
    { root },
  );

  try {
    const project = session.project;

    if (!project) throw new Error("The route loader test requires its native checking project");

    const callable = await analyzeCheckedRouteLoad(session, callableFilename);

    expect(callable.kind).toBe("callable");

    if (callable.kind !== "callable")
      throw new Error("The aliased default loader was not callable");

    expect(callable.value.callSignatures.length).toBeGreaterThan(0);

    const queriedSourceFile = await project.program.getSourceFile(callableFilename);

    if (queriedSourceFile === undefined)
      throw new Error("The callable route source is missing from its native checking project");

    expect(callable.value.sourceFile).toBe(queriedSourceFile);

    const undefinedLoad = await analyzeCheckedRouteLoad(session, undefinedFilename);

    expect(undefinedLoad.kind).toBe("non-callable");

    if (undefinedLoad.kind !== "non-callable")
      throw new Error("An explicit undefined load value was not rejected as non-callable");

    expect(undefinedLoad.diagnostics[0]?.code).toBe("HES-ROUTE-LOAD");
    expect(undefinedLoad.diagnostics[0]?.filename).toBe(undefinedFilename);

    const absent = await analyzeCheckedRouteLoad(session, absentFilename);

    expect(absent.kind).toBe("absent");
    expect(absent.diagnostics).toStrictEqual([]);

    const missing = await analyzeCheckedRouteLoad(session, missingFilename);

    expect(missing.kind).toBe("unproved");

    if (missing.kind !== "unproved")
      throw new Error("A missing source was treated as loader absence");

    expect(missing.diagnostics[0]?.code).toBe("HES-ROUTE-LOAD-UNPROVED");
    expect(missing.diagnostics[0]?.filename).toBe(missingFilename);
  } finally {
    await session.dispose();
  }

  expect((await analyzeCheckedRouteLoad(session, callableFilename)).kind).toBe("unproved");
});
test("captures only a value default import for the selected static entries route", async () => {
  const root = process.cwd();
  const routeId = "/codex-static-entries-import-kind";
  const routeRoot = resolve(root, "src/routes/codex-static-entries-import-kind");
  const routeFilename = resolve(routeRoot, "+route.ts");
  const pageFilename = resolve(routeRoot, "+page.tsx");
  const valueImporterFilename = resolve(routeRoot, "entries-value.ts");
  const typeOnlyImporterFilename = resolve(routeRoot, "entries-type-only.ts");
  const counterKey =
    "__hesperia_static_entries_import_counter_" + Math.random().toString(36).slice(2);
  const lineBreak = String.fromCharCode(10);
  const routeSource = [
    'import { route, type Route } from "hesperia/routing";',
    "const entries: Route.StaticEntries<" + JSON.stringify(routeId) + ", {}> = async () => {",
    "  Reflect.set(globalThis, " +
      JSON.stringify(counterKey) +
      ", Number(Reflect.get(globalThis, " +
      JSON.stringify(counterKey) +
      ") ?? 0) + 1);",
    "  return [{ params: {}, search: {}, inputs: {} }];",
    "};",
    "export default route({ entries });",
  ].join(lineBreak);
  const pageSource = [
    'import type { StaticPage } from "hesperia";',
    "export default function Page(props: StaticPage.Props<" + JSON.stringify(routeId) + ", {}>) {",
    "  return String(props.inputs);",
    "}",
  ].join(lineBreak);
  const valueImporterSource = [
    'import route from "./+route.js";',
    "export const entries = route.entries;",
  ].join(lineBreak);
  const typeOnlyImporterSource = [
    'import type route from "./+route.js";',
    "export const entries = route.entries;",
  ].join(lineBreak);

  Reflect.set(globalThis, counterKey, 0);
  // A failed check cannot issue the source authority needed by the value importer.
  const open = (importer: string) =>
    openCheckingProject(
      [
        { filename: routeFilename, source: routeSource },
        { filename: pageFilename, source: pageSource },
        { filename: valueImporterFilename, source: valueImporterSource },
        { filename: typeOnlyImporterFilename, source: importer },
      ],
      {
        root,
        routeSelections: [
          {
            filename: routeFilename,
            routeId,
            pattern: routeId,
            modes: ["static"],
            matchedPageRouteIds: [routeId],
          },
        ],
      },
    );

  let session: Awaited<ReturnType<typeof openCheckingProject>> | undefined;

  try {
    session = await open(
      [
        'import type route from "./+route.js";',
        "export type Selected = typeof route;",
        "export const entries = Object.entries;",
      ].join(lineBreak),
    );
    const staticSession = checkedRouteModeSession(session, "static");

    expect(staticSession).toBeDefined();

    if (!staticSession)
      throw new Error("The selected static checking child session was not retained");

    expect(
      staticSession.result.diagnostics.filter((item) => item.severity === "error"),
    ).toStrictEqual([]);

    const binding = await captureCheckedStaticEntriesBinding(
      staticSession,
      routeFilename,
      valueImporterFilename,
    );
    const projection = checkedStaticEntriesBindingProjection(staticSession, binding);

    expect(projection).toMatchObject({
      version: 1,
      routeId,
      routeFilename,
      importerFilename: valueImporterFilename,
    });

    let typeOnlyCaptureError: unknown;

    try {
      await captureCheckedStaticEntriesBinding(
        staticSession,
        routeFilename,
        typeOnlyImporterFilename,
      );
    } catch (reason) {
      typeOnlyCaptureError = reason;
    }

    if (!(typeOnlyCaptureError instanceof TypeError))
      throw new Error("The type-only default import did not reach the binding guard");

    expect(typeOnlyCaptureError.message).toBe(
      "The entries value does not read the checked default import",
    );
    await session.dispose();
    session = undefined;

    session = await open(typeOnlyImporterSource);
    const invalidSession = checkedRouteModeSession(session, "static");

    if (!invalidSession) throw new Error("The diagnostic static child is missing");

    const typeOnlyImportDiagnostic = invalidSession.result.modules
      .find((module) => module.filename === typeOnlyImporterFilename)
      ?.diagnostics.find(
        (diagnostic) =>
          diagnostic.code.startsWith("TS") && diagnostic.message.includes("import type"),
      );

    expect(typeOnlyImportDiagnostic).toBeDefined();

    if (!typeOnlyImportDiagnostic)
      throw new Error("The type-only value use must retain its own TypeScript diagnostic");

    expect(typeOnlyImportDiagnostic.code).toBe("TS1361");
    await expect(
      captureCheckedStaticEntriesBinding(invalidSession, routeFilename, typeOnlyImporterFilename),
    ).rejects.toThrow("Static entries require their actual active static checking session");
    await expect(
      captureCheckedStaticEntriesBinding(invalidSession, routeFilename, valueImporterFilename),
    ).rejects.toThrow("Static entries require their actual active static checking session");
    expect(Reflect.get(globalThis, counterKey)).toBe(0);
  } finally {
    if (session) await session.dispose();
    Reflect.deleteProperty(globalThis, counterKey);
  }
});

test("only a top-level static result admits its checked payload as loader data", async () => {
  const root = process.cwd();
  const cases = [
    ["value", 'tags.result({ value: "item", tags: ["payload"] }, ["item"])', "callable"],
    ["terminal", "tags.result(new Response(), [])", "callable"],
    [
      "readonly",
      'tags.result<{ value: string; tags: readonly string[] }>({ value: "item", tags: ["payload"] }, ["item"])',
      "callable",
    ],
    ["plain", '({ value: "item", tags: ["payload"] })', "callable"],
    ["mutable-array", 'tags.result(["item"], [])', "callable"],
    ["readonly-array", 'tags.result<readonly string[]>(["item"], [])', "callable"],
    ["response-item", "tags.result([new Response()], [])", "unproved"],
    ["own-push", 'tags.result(Object.assign(["item"], { push: () => 1 }), [])', "unproved"],
    [
      "ordinary-item",
      'tags.result({ label: "root:hello" }, ["root-dynamic", "shared"])',
      "callable",
    ],
    ["array-symbol", 'tags.result({ tags: [Symbol("hidden")] }, [])', "unproved"],
    [
      "array-hidden-symbol",
      'tags.result({ tags: [Symbol("hidden") as unknown as string] }, [])',
      "unproved",
    ],
    ["nested", "tags.result({ bad: new Response() }, [])", "unproved"],
    ["doubled", 'tags.result(tags.result("ordinary", []), [])', "unproved"],
    ["promise", "tags.result(Promise.resolve(1), [])", "unproved"],
    ["hidden", 'tags.result(Symbol("hidden") as unknown as string, [])', "unproved"],
  ] as const;
  const files = cases.map(([id, body, expected]) => {
    const routeId = "/static-result-" + id;
    const filename = resolve(root, "src/routes" + routeId + "/+route.ts");
    const page = resolve(root, "src/routes" + routeId + "/+page.tsx");
    const source = [
      'import { route, type Route } from "hesperia/routing";',
      "const load = ({ tags }: Route.StaticLoadContext<{}>) => " + body + ";",
      "export default route({ load });",
    ].join("\n");

    return { routeId, filename, page, source, body, expected };
  });
  const session = await openCheckingProject(
    files.flatMap(({ filename, source, page, routeId }) => [
      { filename, source },
      {
        filename: page,
        source: [
          'import type { StaticPage } from "hesperia";',
          'export default function Page(props: StaticPage.Props<"' + routeId + '", {}>) {',
          "  return String(props.inputs);",
          "}",
        ].join("\n"),
      },
    ]),
    {
      root,
      routeSelections: files.map(({ filename, routeId }) => ({
        filename,
        routeId,
        pattern: routeId,
        modes: ["static"],
        matchedPageRouteIds: [routeId],
      })),
    },
  );

  try {
    const project = checkedRouteModeResult(session, "static");
    const errors: string[] = [];

    if (!project) throw new Error("Missing selected static checking project");

    for (const { filename, routeId, body, expected } of files) {
      const result = await analyzeCheckedRouteLoadForMode(session, filename, "static");
      const module = project.modules.find((item) => resolve(root, item.filename) === filename);

      if (!module) throw new Error("Missing authored route in static mode: " + filename);

      const diagnostics = module.diagnostics.filter((item) => item.severity === "error");

      if (result.kind !== expected || (expected === "callable" && diagnostics.length > 0))
        errors.push(
          JSON.stringify({
            routeId,
            filename,
            body,
            expected,
            actual: result.kind,
            project: diagnostics.map(({ code, message }) => ({ code, message })),
            loader:
              result.kind === "unproved" ? result.diagnostics.map((item) => item.message) : [],
          }),
        );
    }

    expect(errors).toStrictEqual([]);
  } finally {
    await session.dispose();
  }
});

test("checks request and static route modes in distinct native sessions without running entries", async () => {
  const root = process.cwd();
  const routeRoot = resolve(root, "src/routes/codex-static-mode-regression");
  const counterKey = "__hesperia_static_entries_counter_" + Math.random().toString(36).slice(2);
  const lineBreak = String.fromCharCode(10);
  const pageSource = [
    'import type { StaticPage } from "hesperia";',
    'type Inputs = { readonly locale: "en" | "pt" };',
    'export default function Page(props: StaticPage.Props<"/codex-static-mode-regression/languages/[language]", Inputs>) {',
    "  return props.inputs.locale;",
    "}",
  ].join(lineBreak);
  const staticOnlyPageSource = [
    'import type { StaticPage } from "hesperia";',
    'export default function Page(props: StaticPage.Props<"/codex-static-mode-regression/static-only", {}>) {',
    "  return String(props.inputs);",
    "}",
  ].join(lineBreak);
  const dualRouteFilename = resolve(routeRoot, "languages", "[language]", "+route.ts");
  const dualPageFilename = resolve(routeRoot, "languages", "[language]", "+page.tsx");
  const staticOnlyRouteFilename = resolve(routeRoot, "static-only", "+route.ts");
  const staticOnlyPageFilename = resolve(routeRoot, "static-only", "+page.tsx");
  const emptyRouteFilename = resolve(routeRoot, "empty", "+route.ts");
  const emptyPageFilename = resolve(routeRoot, "empty", "+page.tsx");
  const typedEmptyRouteFilename = resolve(routeRoot, "typed-empty", "+route.ts");
  const typedEmptyPageFilename = resolve(routeRoot, "typed-empty", "+page.tsx");
  const zeroRouteFilename = resolve(root, "src/routes/+route.ts");
  const zeroPageFilename = resolve(root, "src/routes/+page.tsx");
  const dualRouteId = "/codex-static-mode-regression/languages/[language]";
  const staticOnlyRouteId = "/codex-static-mode-regression/static-only";
  const emptyRouteId = "/codex-static-mode-regression/empty";
  const typedEmptyRouteId = "/codex-static-mode-regression/typed-empty";
  const zeroRouteId = "/";
  const dualRouteSource = [
    'import { route, type Route } from "hesperia/routing";',
    'type Inputs = { readonly locale: "en" | "pt" };',
    "const entries = async () => {",
    '  Reflect.set(globalThis, "' +
      counterKey +
      '", Number(Reflect.get(globalThis, "' +
      counterKey +
      '") ?? 0) + 1);',
    '  return [{ params: { language: "en" }, search: { query: "intro" }, inputs: { locale: "en" } }] as const;',
    "};",
    "const load = async (context: Route.LoadContext | Route.StaticLoadContext<Inputs>) => {",
    "  if (context.request) return context.request.url;",
    "  return context.inputs.locale;",
    "};",
    "export default route({ entries, load });",
  ].join(lineBreak);
  const staticOnlyRouteSource = [
    'import { route, type Route } from "hesperia/routing";',
    "const entries = async () => [{ params: {}, search: {}, inputs: {} }] as const;",
    "const load = async (context: Route.StaticLoadContext<{}>) => String(context.inputs);",
    "export default route({ entries, load });",
  ].join(lineBreak);
  const emptyRouteSource = [
    'import { route } from "hesperia/routing";',
    "const entries = async () => {",
    '  Reflect.set(globalThis, "' +
      counterKey +
      '", Number(Reflect.get(globalThis, "' +
      counterKey +
      '") ?? 0) + 1);',
    "  return [];",
    "};",
    "export default route({ entries });",
  ].join(lineBreak);
  const typedEmptyRouteSource = [
    'import { route, type Route } from "hesperia/routing";',
    'const entries: Route.StaticEntries<"' +
      typedEmptyRouteId +
      '", { readonly label: string }> = async () => {',
    '  Reflect.set(globalThis, "' +
      counterKey +
      '", Number(Reflect.get(globalThis, "' +
      counterKey +
      '") ?? 0) + 1);',
    "  return [];",
    "};",
    "export default route({ entries });",
  ].join(lineBreak);
  const emptyPageSource = [
    'import type { StaticPage } from "hesperia";',
    'export default function Page(props: StaticPage.Props<"' + emptyRouteId + '", {}>) {',
    "  return String(props.params);",
    "}",
  ].join(lineBreak);
  const typedEmptyPageSource = [
    'import type { StaticPage } from "hesperia";',
    'export default function Page(props: StaticPage.Props<"' +
      typedEmptyRouteId +
      '", { readonly label: string }>) {',
    "  return props.inputs.label;",
    "}",
  ].join(lineBreak);
  const zeroRouteSource = [
    'import { route } from "hesperia/routing";',
    "export default route({});",
  ].join(lineBreak);
  const zeroPageSource = [
    'import type { StaticPage } from "hesperia";',
    'export default function Page(props: StaticPage.Props<"/", {}>) {',
    "  return String(props.inputs);",
    "}",
  ].join(lineBreak);

  Reflect.set(globalThis, counterKey, 0);
  const session = await openCheckingProject(
    [
      { filename: dualRouteFilename, source: dualRouteSource },
      { filename: dualPageFilename, source: pageSource },
      { filename: staticOnlyRouteFilename, source: staticOnlyRouteSource },
      { filename: staticOnlyPageFilename, source: staticOnlyPageSource },
      { filename: emptyRouteFilename, source: emptyRouteSource },
      { filename: emptyPageFilename, source: emptyPageSource },
      { filename: typedEmptyRouteFilename, source: typedEmptyRouteSource },
      { filename: typedEmptyPageFilename, source: typedEmptyPageSource },
      { filename: zeroRouteFilename, source: zeroRouteSource },
      { filename: zeroPageFilename, source: zeroPageSource },
    ],
    {
      root,
      routeSelections: [
        {
          filename: dualRouteFilename,
          routeId: dualRouteId,
          pattern: dualRouteId,
          modes: ["request", "static"],
          matchedPageRouteIds: [dualRouteId],
        },
        {
          filename: staticOnlyRouteFilename,
          routeId: staticOnlyRouteId,
          pattern: staticOnlyRouteId,
          modes: ["static"],
          matchedPageRouteIds: [staticOnlyRouteId],
        },
        {
          filename: emptyRouteFilename,
          routeId: emptyRouteId,
          pattern: emptyRouteId,
          modes: ["static"],
          matchedPageRouteIds: [emptyRouteId],
        },
        {
          filename: typedEmptyRouteFilename,
          routeId: typedEmptyRouteId,
          pattern: typedEmptyRouteId,
          modes: ["static"],
          matchedPageRouteIds: [typedEmptyRouteId],
        },
        {
          filename: zeroRouteFilename,
          routeId: zeroRouteId,
          pattern: zeroRouteId,
          modes: ["static"],
          matchedPageRouteIds: [
            zeroRouteId,
            dualRouteId,
            staticOnlyRouteId,
            emptyRouteId,
            typedEmptyRouteId,
          ],
        },
      ],
    },
  );

  try {
    const requestResult = await analyzeCheckedRouteLoadForMode(
      session,
      dualRouteFilename,
      "request",
    );
    const staticLoadResult = await analyzeCheckedRouteLoadForMode(
      session,
      dualRouteFilename,
      "static",
    );

    expect(requestResult.kind).toBe("callable");
    expect(staticLoadResult.kind).toBe("callable");

    if (requestResult.kind !== "callable" || staticLoadResult.kind !== "callable")
      throw new Error("Both selected route modes must retain their native load call signatures");

    expect(requestResult.value.sourceFile).not.toBe(staticLoadResult.value.sourceFile);
    expect(requestResult.value.sourceFile.fileName).toBe(
      staticLoadResult.value.sourceFile.fileName,
    );

    const requestEntries = await analyzeCheckedRouteEntries(session, dualRouteFilename, "request");
    const staticEntries = await analyzeCheckedRouteEntries(session, dualRouteFilename, "static");

    expect(requestEntries.kind).toBe("declared");
    expect(staticEntries.kind).toBe("declared");

    if (requestEntries.kind !== "declared" || staticEntries.kind !== "declared")
      throw new Error("Both selected modes must retain the own native entries callback");

    for (const entries of [requestEntries, staticEntries]) {
      expect(entries.value.rowState).toBe("typed");
      expect(entries.value.dimensions.search).toMatchObject({
        kind: "closed",
        fields: [expect.objectContaining({ name: "query", required: true })],
      });
      expect(entries.value.dimensions.inputs).toMatchObject({
        kind: "closed",
        fields: [expect.objectContaining({ name: "locale", required: true })],
      });
    }

    const staticOnly = await analyzeCheckedRouteLoadForMode(
      session,
      staticOnlyRouteFilename,
      "static",
    );
    const falseRequestPass = await analyzeCheckedRouteLoadForMode(
      session,
      staticOnlyRouteFilename,
      "request",
    );

    expect(staticOnly.kind).toBe("callable");
    expect(falseRequestPass.kind).toBe("unproved");
    expect(Reflect.get(globalThis, counterKey)).toBe(0);

    const staticResult = checkedRouteModeResult(session, "static");

    expect(staticResult?.diagnostics.filter((item) => item.severity === "error")).toStrictEqual([]);

    const staticSession = checkedRouteModeSession(session, "static");

    expect(staticSession).toBeDefined();
    if (!staticSession) throw new Error("The selected static child session must remain available");

    const zeroDimensions = await analyzeCheckedStaticPageDimensions(session, zeroPageFilename);

    expect(zeroDimensions.kind).toBe("proved");

    if (zeroDimensions.kind !== "proved")
      throw new Error("The selected root StaticPage must have native static dimensions");

    expect(zeroDimensions.native.session).toBe(staticSession);
    const selectedStaticProject = staticSession.project;

    if (!selectedStaticProject)
      throw new Error("The selected static checking session has no native project");

    expect(zeroDimensions.native.project).toBe(selectedStaticProject);
    expect(resolve(zeroDimensions.native.pageSource.fileName)).toBe(resolve(zeroPageFilename));
    expect(zeroDimensions.native.pageProps.inputsType).toBeDefined();
    expect(zeroDimensions.routeId).toBe("/");
    expect(zeroDimensions.pattern).toBe("/");
    expect(zeroDimensions.parameters).toStrictEqual([]);
    expect(zeroDimensions.entryState).toBe("absent");
    expect(zeroDimensions.params).toStrictEqual({ kind: "closed", fields: [] });
    expect(zeroDimensions.search).toStrictEqual({ kind: "closed", fields: [] });
    expect(zeroDimensions.inputs).toStrictEqual({ kind: "closed", fields: [] });
    expect(Object.keys(zeroDimensions)).not.toContain("native");

    const zeroEntries = await analyzeCheckedRouteEntries(
      staticSession,
      zeroRouteFilename,
      "static",
    );

    expect(zeroEntries.kind).toBe("absent");

    const bareEmptyEntries = await analyzeCheckedRouteEntries(
      staticSession,
      emptyRouteFilename,
      "static",
    );

    expect(bareEmptyEntries.kind).toBe("declared");

    if (bareEmptyEntries.kind !== "declared")
      throw new Error("A bare async empty callback must retain its same-session declaration");

    expect(bareEmptyEntries.value.rowState).toBe("empty");
    expect(bareEmptyEntries.value.dimensions.search).toMatchObject({
      kind: "open",
      reason: "unresolved",
    });
    expect(bareEmptyEntries.value.dimensions.inputs).toMatchObject({
      kind: "open",
      reason: "unresolved",
    });

    const bareEmptyPage = await analyzeCheckedStaticPageDimensions(session, emptyPageFilename);

    expect(bareEmptyPage.kind).toBe("proved");

    if (bareEmptyPage.kind !== "proved")
      throw new Error("The empty route page must retain its own StaticPage input evidence");

    expect(bareEmptyPage.native.session).toBe(staticSession);
    expect(bareEmptyPage.inputs).toStrictEqual({ kind: "closed", fields: [] });

    const typedEmptyEntries = await analyzeCheckedRouteEntries(
      staticSession,
      typedEmptyRouteFilename,
      "static",
    );

    expect(typedEmptyEntries.kind).toBe("declared");

    if (typedEmptyEntries.kind !== "declared")
      throw new Error("A typed empty callback must retain its same-session declaration");

    expect(typedEmptyEntries.value.rowState).toBe("empty");
    expect(typedEmptyEntries.value.dimensions.search).toMatchObject({
      kind: "open",
      reason: "index-signature",
    });
    expect(typedEmptyEntries.value.dimensions.inputs).toMatchObject({
      kind: "closed",
      fields: [expect.objectContaining({ name: "label", required: true })],
    });

    expect(Reflect.get(globalThis, counterKey)).toBe(0);
  } finally {
    Reflect.deleteProperty(globalThis, counterKey);
    await session.dispose();
  }
});

test("configured checking reports loader and page types in their selected route modes", async () => {
  const root = process.cwd();
  const sharedId = "/codex-selected-route-checking";
  const requestId = sharedId + "/request";
  const inheritedId = requestId + "/child";
  const staticId = sharedId + "/static/[slug]";
  const sharedRoute = "src/routes" + sharedId + "/+route.ts";
  const requestRoute = "src/routes" + requestId + "/+route.ts";
  const staticRoute = "src/routes" + staticId + "/+route.ts";
  const requestPage = "src/routes" + requestId + "/+page.tsx";
  const inheritedPage = "src/routes" + inheritedId + "/+page.tsx";
  const staticPage = "src/routes" + staticId + "/+page.tsx";

  const result = await checkProjectModules(
    [
      {
        filename: sharedRoute,
        source: 'import { route } from "hesperia/routing"; export default route({});',
      },
      {
        filename: requestRoute,
        source: [
          'import { route } from "hesperia/routing";',
          'export default route<"' + requestId + '">({',
          "  async load(context) {",
          "    const request: Request = context.request;",
          "    const search: string = context.querySearch;",
          "    void context.tags;",
          "    return { label: request.url + search };",
          "  },",
          "});",
        ].join("\n"),
      },
      {
        filename: requestPage,
        source: [
          'import type { Page } from "hesperia";',
          'export default function PageView(props: Page.Props<"' +
            requestId +
            '", { tab?: string }>) {',
          '  const label: string = props.routeData["' + requestId + '"]().label;',
          "  const rejected: number = label;",
          "  void rejected;",
          '  return <span>{label}:{props.queryParams().get("tab")}</span>;',
          "}",
        ].join("\n"),
      },
      {
        filename: inheritedPage,
        source: [
          'import type { Page } from "hesperia";',
          'export default function ChildPage(props: Page.Props<"' + inheritedId + '">) {',
          '  const label: string = props.routeData["' + requestId + '"]().label;',
          "  const rejected: number = label;",
          "  void rejected;",
          "  return <span>{label}</span>;",
          "}",
        ].join("\n"),
      },
      {
        filename: staticRoute,
        source: [
          'import { route } from "hesperia/routing";',
          'export default route<"' + staticId + '">({',
          '  entries: async () => [{ params: { slug: "item" }, search: {}, inputs: { locale: "en" } }] as const,',
          "  async load(context) {",
          "    const noRequest: undefined = context.request;",
          "    void context.querySearch;",
          '    context.tags.set(["early"]);',
          "    await Promise.resolve();",
          '    if (context.params.slug === "stop") return context.tags.result(new Response("stop"), []);',
          '    return context.tags.result({ label: context.inputs.locale }, ["final"]);',
          "  },",
          "});",
        ].join("\n"),
      },
      {
        filename: staticPage,
        source: [
          'import type { StaticPage } from "hesperia";',
          'export default function PageView(props: StaticPage.Props<"' +
            staticId +
            '", { locale: string }>) {',
          '  const label: string = props.routeData["' + staticId + '"]().label;',
          "  const rejected: number = label;",
          "  void rejected;",
          "  return <span>{label}:{props.inputs.locale}</span>;",
          "}",
        ].join("\n"),
      },
    ],
    {
      root,
      routeSelections: [
        {
          filename: sharedRoute,
          routeId: sharedId,
          pattern: sharedId,
          modes: ["request", "static"],
          matchedPageRouteIds: [staticId],
          matchedRequestPageRouteIds: [requestId, inheritedId],
        },
        {
          filename: requestRoute,
          routeId: requestId,
          pattern: requestId,
          modes: ["request"],
          matchedRequestPageRouteIds: [requestId, inheritedId],
        },
        {
          filename: staticRoute,
          routeId: staticId,
          pattern: staticId,
          modes: ["static"],
          matchedPageRouteIds: [staticId],
        },
      ],
    },
  );
  const errors = result.modules.flatMap(({ filename, diagnostics }) =>
    diagnostics
      .filter((diagnostic) => diagnostic.severity === "error")
      .map(({ code, message }) => ({ filename, code, message })),
  );

  if (errors.length !== 5)
    throw new Error("Unexpected configured route diagnostics\n" + JSON.stringify(errors, null, 2));

  expect(errors).toEqual(
    expect.arrayContaining([
      {
        filename: requestRoute,
        code: "TS2339",
        message: "Property 'tags' does not exist on type 'LoadContext'.",
      },
      {
        filename: staticRoute,
        code: "TS2339",
        message: expect.stringContaining("Property 'querySearch' does not exist on type"),
      },
      {
        filename: requestPage,
        code: "TS2322",
        message: "Type 'string' is not assignable to type 'number'.",
      },
      {
        filename: inheritedPage,
        code: "TS2322",
        message: "Type 'string' is not assignable to type 'number'.",
      },
      {
        filename: staticPage,
        code: "TS2322",
        message: "Type 'string' is not assignable to type 'number'.",
      },
    ]),
  );
});

test("native route inputs bind own declarations, schemas, importers, and session lifetime", async () => {
  const root = process.cwd();
  const routeRoot = resolve(root, "src/routes/codex-native-route-inputs");
  const declaredRouteId = "/codex-native-route-inputs/declared";
  const absentRouteId = "/codex-native-route-inputs/absent";
  const undefinedRouteId = "/codex-native-route-inputs/undefined";
  const otherRouteId = "/codex-native-route-inputs/other";
  const declaredRouteFilename = resolve(routeRoot, "declared", "+route.ts");
  const declaredPageFilename = resolve(routeRoot, "declared", "+page.tsx");
  const absentRouteFilename = resolve(routeRoot, "absent", "+route.ts");
  const undefinedRouteFilename = resolve(routeRoot, "undefined", "+route.ts");
  const otherRouteFilename = resolve(routeRoot, "other", "+route.ts");
  const validationCallsKey =
    "__hesperia_native_route_inputs_validation_" + Math.random().toString(36).slice(2);
  const routeInputsMemberText = "inputs: inputsValue";
  const undefinedInputsMemberText = "inputs: undefined";
  const otherInputsMemberText = "inputs: otherInputs";
  const declaredRouteSource = `import { route, type Route } from "hesperia/routing";
import type { StandardSchemaV1 } from "@standard-schema/spec";
const schema: Route.InputsSchema<{ readonly locale: string }> = {
  "~standard": {
    version: 1,
    vendor: "native-inputs-test",
    validate(value: unknown, options?: StandardSchemaV1.Options) {
      void options;
      Reflect.set(globalThis, ${JSON.stringify(validationCallsKey)}, Number(Reflect.get(globalThis, ${JSON.stringify(validationCallsKey)}) ?? 0) + 1);
      return { value: { locale: String(value) } };
    },
  },
};
const localeSource = { query: "lang" };
const inputsValue = { locale: localeSource, $schema: schema };
const entries: Route.StaticEntries<${JSON.stringify(declaredRouteId)}, { readonly locale: string }> = async () => [
  { params: {}, search: {}, inputs: { locale: "en" } },
];
export default route({ inputs: inputsValue, entries });`;
  const declaredPageSource = `import type { StaticPage } from "hesperia";
export default function Page(props: StaticPage.Props<${JSON.stringify(declaredRouteId)}, { readonly locale: string }>) {
  return props.inputs.locale;
}`;
  const absentRouteSource = 'import { route } from "hesperia/routing"; export default route({});';
  const undefinedRouteSource =
    'import { route } from "hesperia/routing"; export default route({ inputs: undefined });';
  const otherRouteSource = [
    'import { route } from "hesperia/routing";',
    'const otherInputs = { region: { header: "x-region" } };',
    "export default route({ inputs: otherInputs });",
  ].join("\n");
  const sourceDigest = (source: string) =>
    "sha256-" + createHash("sha256").update(source).digest("hex");
  const pathKey = (filename: string) => resolve(filename).replaceAll("\\", "/").toLowerCase();
  const declarationSpan = (source: string, declaration: string) => {
    const start = source.lastIndexOf(declaration);

    if (start < 0) throw new Error("The fixture is missing its route inputs declaration");

    return { start, end: start + declaration.length };
  };
  const createArtifact = (
    routeId: string,
    sourceFilename: string,
    source: string,
    declaration: string,
  ) => {
    const artifact = createRouteInputsArtifacts(root, [
      {
        routeId,
        sourceFilename,
        sourceDigest: sourceDigest(source),
        declarationSpan: declarationSpan(source, declaration),
      },
    ])[0];

    if (!artifact) throw new Error("The route inputs fixture needs one generated importer");

    return artifact;
  };
  const declaredArtifact = createArtifact(
    declaredRouteId,
    declaredRouteFilename,
    declaredRouteSource,
    routeInputsMemberText,
  );
  const undefinedArtifact = createArtifact(
    undefinedRouteId,
    undefinedRouteFilename,
    undefinedRouteSource,
    undefinedInputsMemberText,
  );
  const mutatedImporterPath = createArtifact(
    declaredRouteId + "/mutated",
    declaredRouteFilename,
    declaredRouteSource,
    routeInputsMemberText,
  );
  const wrongTargetImporter = createArtifact(
    otherRouteId + "/wrong-target",
    otherRouteFilename,
    otherRouteSource,
    otherInputsMemberText,
  );
  const mutatedImporter = {
    filename: mutatedImporterPath.module.filename,
    source: wrongTargetImporter.module.source,
  };

  Reflect.set(globalThis, validationCallsKey, 0);

  let session: Awaited<ReturnType<typeof openCheckingProject>> | undefined;

  try {
    session = await openCheckingProject(
      [
        { filename: declaredRouteFilename, source: declaredRouteSource },
        { filename: declaredPageFilename, source: declaredPageSource },
        { filename: absentRouteFilename, source: absentRouteSource },
        { filename: undefinedRouteFilename, source: undefinedRouteSource },
        { filename: otherRouteFilename, source: otherRouteSource },
        declaredArtifact.module,
        undefinedArtifact.module,
        mutatedImporter,
      ],
      {
        root,
        routeSelections: [
          {
            filename: declaredRouteFilename,
            routeId: declaredRouteId,
            pattern: declaredRouteId,
            modes: ["request", "static"],
            matchedPageRouteIds: [declaredRouteId],
          },
          {
            filename: absentRouteFilename,
            routeId: absentRouteId,
            pattern: absentRouteId,
            modes: ["request"],
          },
          {
            filename: undefinedRouteFilename,
            routeId: undefinedRouteId,
            pattern: undefinedRouteId,
            modes: ["request"],
          },
          {
            filename: otherRouteFilename,
            routeId: otherRouteId,
            pattern: otherRouteId,
            modes: ["request"],
          },
        ],
      },
    );

    const declared = await analyzeCheckedRouteInputs(
      session,
      declaredRouteFilename,
      "request",
      declaredArtifact.module.filename,
    );

    expect(declared.kind).toBe("declared");

    if (declared.kind !== "declared")
      throw new Error("The route's own inputs declaration and importer must be checked");

    expect(declared.value.valueKind).toBe("object");
    expect(
      declared.value.fields.map(({ name, sourceKind, sourceName }) => [
        name,
        sourceKind,
        sourceName,
      ]),
    ).toStrictEqual([["locale", "query", "lang"]]);
    expect(declared.value.declarationOrigin.span).toStrictEqual(
      declarationSpan(declaredRouteSource, routeInputsMemberText),
    );

    const schema = declared.value.schema;

    if (!schema) throw new Error("The declared Standard Schema must retain native references");

    expect(schema.schemaMember.name).toBe("$schema");
    expect(schema.standardMember.name).toBe("~standard");
    expect(schema.validateMember.name).toBe("validate");
    expect(schema.validateSignature).toBeDefined();
    expect(schema.validateSignatureDeclaration).toBeDefined();
    expect(pathKey(schema.validateSignatureOrigin.filename)).toBe(pathKey(declaredRouteFilename));
    expect(schema.validateSignatureOrigin.span.start).toBe(
      declaredRouteSource.indexOf("validate(value"),
    );
    expect(
      declaredRouteSource.slice(
        schema.validateSignatureOrigin.span.start,
        schema.validateSignatureOrigin.span.end,
      ),
    ).toContain("validate(value");

    const artifactBinding = declared.value.artifact;

    if (!artifactBinding) throw new Error("The generated routeInputs export must be joined");

    expect(pathKey(artifactBinding.sourceFile.fileName)).toBe(
      pathKey(declaredArtifact.module.filename),
    );
    expect(artifactBinding.routeInputsExport.name).toBe("routeInputs");
    expect(artifactBinding.routeInputsMember.name).toBe("inputs");

    const staticSession = checkedRouteModeSession(session, "static");

    expect(staticSession).toBeDefined();

    if (!staticSession)
      throw new Error("The selected static inputs view must retain its native session");

    const staticDeclared = await analyzeCheckedRouteInputs(
      session,
      declaredRouteFilename,
      "static",
      declaredArtifact.module.filename,
    );

    expect(staticDeclared.kind).toBe("declared");

    if (staticDeclared.kind !== "declared")
      throw new Error("Static mode must retain the same own inputs declaration and importer");

    expect(staticDeclared.value.mode).toBe("static");
    expect(
      staticDeclared.value.fields.map(({ name, sourceKind, sourceName }) => [
        name,
        sourceKind,
        sourceName,
      ]),
    ).toStrictEqual([["locale", "query", "lang"]]);
    expect(staticDeclared.value.artifact?.routeInputsExport.name).toBe("routeInputs");

    const absent = await analyzeCheckedRouteInputs(session, absentRouteFilename, "request");

    expect(absent.kind).toBe("absent");

    const explicitUndefined = await analyzeCheckedRouteInputs(
      session,
      undefinedRouteFilename,
      "request",
      undefinedArtifact.module.filename,
    );

    expect(explicitUndefined.kind).toBe("declared");

    if (explicitUndefined.kind !== "declared")
      throw new Error("An own inputs member with undefined remains a declaration");

    expect(explicitUndefined.value.valueKind).toBe("undefined");
    expect(explicitUndefined.value.fields).toStrictEqual([]);
    expect(explicitUndefined.value.schema).toBeUndefined();
    expect(explicitUndefined.value.artifact).toBeDefined();

    const wrongJoin = await analyzeCheckedRouteInputs(
      session,
      declaredRouteFilename,
      "request",
      mutatedImporter.filename,
    );

    expect(wrongJoin.kind).toBe("unproved");

    if (wrongJoin.kind !== "unproved")
      throw new Error("An importer bound to another route must not qualify this declaration");

    expect(wrongJoin.reason).toContain("authored route");
    expect(Reflect.get(globalThis, validationCallsKey)).toBe(0);

    const disposedSession = session;

    await disposedSession.dispose();
    session = undefined;

    const disposed = await analyzeCheckedRouteInputs(
      disposedSession,
      declaredRouteFilename,
      "static",
      declaredArtifact.module.filename,
    );

    expect(disposed.kind).toBe("unproved");
  } finally {
    if (session) await session.dispose();
    Reflect.deleteProperty(globalThis, validationCallsKey);
  }
});

test("checker preserves authored route patterns and enforces the scanner pattern", async () => {
  const root = process.cwd();
  const routeRoot = resolve(root, "src/routes/codex-route-pattern-regression");
  const matchingFilename = resolve(routeRoot, "matching", "[id]", "+route.ts");
  const mismatchingFilename = resolve(routeRoot, "mismatching", "[id]", "+route.ts");
  const anyFilename = resolve(routeRoot, "any", "[id]", "+route.ts");
  const neverFilename = resolve(routeRoot, "never", "[id]", "+route.ts");
  const matchingPattern = "/codex-route-pattern-regression/matching/[id]";
  const mismatchingPattern = "/codex-route-pattern-regression/mismatching/[id]";
  const authoredMismatchingPattern = "/codex-route-pattern-regression/mismatching/[slug]";
  const anyPattern = "/codex-route-pattern-regression/any/[id]";
  const neverPattern = "/codex-route-pattern-regression/never/[id]";
  const lineBreak = String.fromCharCode(10);
  const matchingSource = [
    'import { route } from "hesperia/routing";',
    'export default route<"' + matchingPattern + '">({});',
  ].join(lineBreak);
  const mismatchingSource = [
    'import { route } from "hesperia/routing";',
    'export default route<"' + authoredMismatchingPattern + '">({});',
  ].join(lineBreak);
  const anySource = [
    'import { route } from "hesperia/routing";',
    "export default route<any>({});",
  ].join(lineBreak);
  const neverSource = [
    'import { route } from "hesperia/routing";',
    "export default route<never>({});",
  ].join(lineBreak);
  const session = await openCheckingProject(
    [
      { filename: matchingFilename, source: matchingSource },
      { filename: mismatchingFilename, source: mismatchingSource },
      { filename: anyFilename, source: anySource },
      { filename: neverFilename, source: neverSource },
    ],
    {
      root,
      routeSelections: [
        {
          filename: matchingFilename,
          routeId: matchingPattern,
          pattern: matchingPattern,
          modes: ["request"],
        },
        {
          filename: mismatchingFilename,
          routeId: mismatchingPattern,
          pattern: mismatchingPattern,
          modes: ["request"],
        },
        {
          filename: anyFilename,
          routeId: anyPattern,
          pattern: anyPattern,
          modes: ["request"],
        },
        {
          filename: neverFilename,
          routeId: neverPattern,
          pattern: neverPattern,
          modes: ["request"],
        },
      ],
    },
  );

  try {
    const result = checkedRouteModeResult(session, "request");
    const matchingModule = result?.modules.find(
      (module) => resolve(root, module.filename) === matchingFilename,
    );
    const mismatchingModule = result?.modules.find(
      (module) => resolve(root, module.filename) === mismatchingFilename,
    );
    const anyModule = result?.modules.find(
      (module) => resolve(root, module.filename) === anyFilename,
    );
    const neverModule = result?.modules.find(
      (module) => resolve(root, module.filename) === neverFilename,
    );

    expect(matchingModule).toBeDefined();
    expect(mismatchingModule).toBeDefined();
    expect(anyModule).toBeDefined();
    expect(neverModule).toBeDefined();
    expect(matchingModule?.diagnostics.filter((item) => item.severity === "error")).toStrictEqual(
      [],
    );
    expect(
      [mismatchingModule, anyModule, neverModule].every((module) =>
        module?.diagnostics.some((item) => item.severity === "error"),
      ),
    ).toBe(true);
  } finally {
    await session.dispose();
  }
});

test("mutable default page aliases do not prove static loader inputs", async () => {
  const root = process.cwd();
  const routeRoot = resolve(root, "src/routes/codex-page-binding-regression");
  const stablePattern = "/codex-page-binding-regression/stable/[id]";
  const listedPattern = "/codex-page-binding-regression/listed/[id]";
  const mutablePattern = "/codex-page-binding-regression/mutable/[id]";
  const stableRouteFilename = resolve(routeRoot, "stable", "[id]", "+route.ts");
  const stablePageFilename = resolve(routeRoot, "stable", "[id]", "+page.tsx");
  const listedRouteFilename = resolve(routeRoot, "listed", "[id]", "+route.ts");
  const listedPageFilename = resolve(routeRoot, "listed", "[id]", "+page.tsx");
  const mutableRouteFilename = resolve(routeRoot, "mutable", "[id]", "+route.ts");
  const mutablePageFilename = resolve(routeRoot, "mutable", "[id]", "+page.tsx");
  const lineBreak = String.fromCharCode(10);
  const routeSource = [
    "import { route, type Route } from " + JSON.stringify("hesperia/routing") + ";",
    "type Inputs = { readonly locale: " + JSON.stringify("en") + " };",
    "const entries = async () => [{ params: { id: " +
      JSON.stringify("one") +
      " }, search: {}, inputs: { locale: " +
      JSON.stringify("en") +
      " } }] as const;",
    "const load: Route.StaticLoad<Inputs> = async (context) => context.inputs.locale;",
    "export default route({ entries, load });",
  ].join(lineBreak);
  const stablePageSource = (pattern: string, defaultExport: string) =>
    [
      "import type { StaticPage } from " + JSON.stringify("hesperia") + ";",
      "type Pattern = " + JSON.stringify(pattern) + ";",
      "type Inputs = { readonly locale: " + JSON.stringify("en") + " };",
      "function StablePage(props: StaticPage.Props<Pattern, Inputs>) { return props.inputs.locale; }",
      "const Page = StablePage;",
      defaultExport,
    ].join(lineBreak);
  const mutablePageSource = [
    "import type { StaticPage } from " + JSON.stringify("hesperia") + ";",
    "type Pattern = " + JSON.stringify(mutablePattern) + ";",
    "type Inputs = { readonly locale: " + JSON.stringify("en") + " };",
    "function MutablePage(props: StaticPage.Props<Pattern, Inputs>) { return props.inputs.locale; }",
    "const Replacement = (props: any) => props.inputs.tenant;",
    "MutablePage = Replacement as any;",
    "const Page = MutablePage;",
    "export default Page;",
  ].join(lineBreak);
  const session = await openCheckingProject(
    [
      { filename: stableRouteFilename, source: routeSource },
      {
        filename: stablePageFilename,
        source: stablePageSource(stablePattern, "export default Page;"),
      },
      { filename: listedRouteFilename, source: routeSource },
      {
        filename: listedPageFilename,
        source: stablePageSource(listedPattern, "export { Page as default };"),
      },
      { filename: mutableRouteFilename, source: routeSource },
      { filename: mutablePageFilename, source: mutablePageSource },
    ],
    {
      root,
      routeSelections: [
        {
          filename: stableRouteFilename,
          routeId: stablePattern,
          pattern: stablePattern,
          modes: ["static"],
          matchedPageRouteIds: [stablePattern],
        },
        {
          filename: listedRouteFilename,
          routeId: listedPattern,
          pattern: listedPattern,
          modes: ["static"],
          matchedPageRouteIds: [listedPattern],
        },
        {
          filename: mutableRouteFilename,
          routeId: mutablePattern,
          pattern: mutablePattern,
          modes: ["static"],
          matchedPageRouteIds: [mutablePattern],
        },
      ],
    },
  );

  try {
    const result = checkedRouteModeResult(session, "static");
    const stableModule = result?.modules.find(
      (module) => resolve(root, module.filename) === stableRouteFilename,
    );
    const mutableModule = result?.modules.find(
      (module) => resolve(root, module.filename) === mutableRouteFilename,
    );

    expect(stableModule).toBeDefined();
    expect(mutableModule).toBeDefined();
    expect(stableModule?.diagnostics.filter((item) => item.severity === "error")).toStrictEqual([]);
    expect(mutableModule?.diagnostics.some((item) => item.severity === "error")).toBe(true);

    const stable = await analyzeCheckedStaticPageDimensions(session, stablePageFilename);

    expect(stable).toMatchObject({ kind: "proved", routeId: stablePattern, parameters: ["id"] });

    const listed = await analyzeCheckedStaticPageDimensions(session, listedPageFilename);

    expect(listed).toMatchObject({ kind: "proved", routeId: listedPattern, parameters: ["id"] });
  } finally {
    await session.dispose();
  }

  const disposed = await analyzeCheckedStaticPageDimensions(session, stablePageFilename);

  expect(disposed.kind).toBe("unproved");
});
test("checking respects project aliases, ambient declarations and strictness options", async () => {
  const result = await checkProjectModules(
    [
      {
        filename: "src/app.tsx",
        source:
          'import { value } from "@app/value"; import type { Component } from "runtime-alias"; const optional: string = null; export const app = <input value={value + appSuffix} />;',
      },
      { filename: "src/value.ts", source: 'export const value: string = "hello";' },
    ],
    {
      additionalFiles: [
        {
          filename: "tsconfig.json",
          source: JSON.stringify({
            compilerOptions: {
              strict: true,
              strictNullChecks: false,
              module: "ESNext",
              moduleResolution: "Bundler",
              paths: { "@app/*": ["./src/*"] },
              types: [],
              lib: ["DOM", "ESNext"],
            },
          }),
        },
        { filename: "globals.d.ts", source: "declare const appSuffix: string;" },
      ],
      resolutionOverrides: { browser: { "runtime-alias": "hesperia" } },
    },
  );

  expect(result.diagnostics).toStrictEqual([]);
});

test("project compilation checks declarations without emitting them", async () => {
  const filename = "declaration-only-fixture.ts";
  const result = await compileProjectModules([
    {
      filename,
      source:
        'import type { Marker } from "./declaration-only-fixture-model.mjs"; export const value: Marker = declarationOnlyFixtureGlobal;',
    },
    {
      filename: "declaration-only-fixture-global.d.ts",
      source: 'declare const declarationOnlyFixtureGlobal: "checked";',
    },
    {
      filename: "declaration-only-fixture-model.d.mts",
      source: 'export type Marker = "checked";',
    },
  ]);

  expect(result.checking.diagnostics).toStrictEqual([]);

  expect([...result.modules.keys()]).toStrictEqual([filename]);

  expect(result.modules.get(filename)?.code).toContain("declarationOnlyFixtureGlobal");
});

test("project configuration errors cannot disappear from checking results", async () => {
  const result = await checkProjectModules(
    [{ filename: "valid.ts", source: "export const valid = true;" }],
    {
      additionalFiles: [
        { filename: "tsconfig.json", source: '{ "compilerOptions": { "strict": "incorrect" } }' },
      ],
    },
  );

  expect(
    result.diagnostics.some((item) => item.severity === "error" && item.message.includes("strict")),
  ).toBe(true);

  expect(
    result.modules.some(
      (item) =>
        resolve(item.filename) === resolve("tsconfig.json") &&
        item.diagnostics.some((diagnostic) => diagnostic.message.includes("strict")),
    ),
  ).toBe(true);
});

test("supplementary files do not overwrite an authored checking view", async () => {
  const result = await checkProjectModules(
    [{ filename: "view-wins.tsx", source: "export const field = <input />; field.focus();" }],
    {
      additionalFiles: [{ filename: "view-wins.tsx", source: "this is not valid TSX" }],
    },
  );

  expect(result.diagnostics).toStrictEqual([]);
});

test("reserved list keys do not become ordinary component props", async () => {
  const prefix =
    'import { type Component } from "hesperia"; function Child(props: Component.Props<{ title: string }>){ return <span>{props.title()}</span>; }';

  expect(
    (
      await checkProjectModules([
        {
          filename: "keyed-child.tsx",
          source: prefix + 'export function App(){ return <Child key="row" title="hello" />; }',
        },
      ])
    ).diagnostics,
  ).toStrictEqual([]);

  const missing = await checkProjectModules([
    {
      filename: "missing-keyed-prop.tsx",
      source: prefix + 'export function App(){ return <Child key="row" />; }',
    },
  ]);

  expect(
    missing.diagnostics.some((item) => item.severity === "error" && item.message.includes("title")),
  ).toBe(true);

  const invalid = await checkProjectModules([
    {
      filename: "invalid-keyed-child.tsx",
      source: prefix + 'export function App(){ return <Child key={{}} title="hello" />; }',
    },
  ]);

  expect(invalid.diagnostics.some((item) => item.severity === "error")).toBe(true);
});

test("the async boundary accepts its native fallback and requires that fallback", async () => {
  const valid = await checkProjectModules([
    {
      filename: "async-boundary-types.tsx",
      source:
        'import {AsyncBoundary} from "hesperia"; export function App(){return <AsyncBoundary fallback={<span>waiting</span>}><input /></AsyncBoundary>;}',
    },
  ]);

  expect(valid.diagnostics).toStrictEqual([]);

  const missing = await checkProjectModules([
    {
      filename: "async-boundary-missing.tsx",
      source:
        'import {AsyncBoundary} from "hesperia"; export function App(){return <AsyncBoundary><input /></AsyncBoundary>;}',
    },
  ]);

  expect(missing.diagnostics.some((item) => item.severity === "error")).toBe(true);
});
