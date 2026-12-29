import { expect, spyOn, test } from "bun:test";
import * as filesystem from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { brotliCompressSync } from "node:zlib";
import { tmpdir } from "node:os";
import {
  createTargetedHost,
  readBuild,
  readServerBuild,
  readTargetedBuild,
  type ProductionTargetV1,
} from "../../packages/hosting/src/index.ts";
import {
  classifyBrowserStaticPath,
  readCompletedBuildDirectory,
  readDevelopmentBuildRecord,
  readManagedBuildRecord,
  resolveDevelopmentNativeTargetPolicy,
  resolveNativeTargetPolicy,
  resolveCapturedDeployment,
  resolveProductionTarget,
  snapshotBrowserStaticRouting,
  snapshotTargetedControl,
} from "../../packages/hosting/src/internal/index.ts";
import {
  readDevelopmentNativeClosureTargets,
  readDevelopmentNativeResolverGraphV2,
  readDevelopmentOrdinaryResolverGraphV2,
  readNativeClosureTargets,
} from "../../packages/hosting/src/native-closure-record-data.ts";
import { readCanonicalClosureEvidence } from "../../packages/hosting/src/native-closure-projection.ts";
import { readRetainedManagedBuild } from "../../packages/hosting/src/read-build.ts";

function isInProcessTargetedCapture(
  capture: Awaited<ReturnType<typeof readTargetedBuild>>,
): capture is Exclude<
  Awaited<ReturnType<typeof readTargetedBuild>>,
  { readonly control: { readonly version: 1 } }
> {
  return capture.control.version === 3;
}

async function fixture() {
  const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-read-build-"));

  const write = async (revision: string, mode = "production") => {
    const directory = `.captures/${revision === "old" ? "11111111-1111-1111-1111-111111111111" : "22222222-2222-2222-2222-222222222222"}/assets`;
    const assets = ["/assets/@team/main+a.js", "/assets/lazy.js"].map((path) => ({
      path,
      sha256: new Bun.CryptoHasher("sha256").update(revision).digest("hex"),
      contentType: "text/javascript",
    }));

    await filesystem.mkdir(join(output, directory, "@team"), { recursive: true });

    for (const asset of assets)
      await filesystem.writeFile(
        join(output, directory, asset.path.slice("/assets/".length)),
        revision,
      );

    await filesystem.writeFile(
      join(output, "hesperia-build.json"),
      JSON.stringify({
        version: 1,
        hosting: {
          version: 1,
          mode,
          standaloneMountURL: "/@team",
          startupAsset: assets[0]!.path,
          assets,
        },
        assetDirectory: directory,
      }),
    );

    return join(output, directory);
  };

  return { output, write };
}

async function writePublicBuild(
  output: string,
  content: string | Uint8Array = "captured public bytes",
  mode: "development" | "production" = "production",
) {
  const captureId = "33333333-3333-3333-3333-333333333333";
  const assetDirectory = `.captures/${captureId}/assets`;
  const publicDirectory = `.captures/${captureId}/public`;
  const assetPath = "/assets/@team/main.js";
  const assetBytes = "export function start() {}";
  const relativePath = "pages/café #%.txt";
  const urlPath = "/pages/caf%C3%A9%20%23%25.txt";
  const publicFilePath = join(output, publicDirectory, relativePath);
  const assets = [
    {
      path: assetPath,
      sha256: new Bun.CryptoHasher("sha256").update(assetBytes).digest("hex"),
      contentType: "text/javascript",
    },
  ];
  const publicFiles = [
    {
      relativePath,
      urlPath,
      sha256: new Bun.CryptoHasher("sha256").update(content).digest("hex"),
      contentType: "text/plain; charset=utf-8",
    },
  ];

  await filesystem.mkdir(join(output, assetDirectory, "@team"), { recursive: true });
  await filesystem.mkdir(join(output, publicDirectory, "pages"), { recursive: true });
  await filesystem.writeFile(join(output, assetDirectory, "@team", "main.js"), assetBytes);
  await filesystem.writeFile(publicFilePath, content);
  await filesystem.writeFile(
    join(output, "hesperia-build.json"),
    JSON.stringify({
      version: 1,
      hosting: {
        version: 2,
        mode,
        standaloneMountURL: "/@team",
        startupAsset: assetPath,
        assets,
        publicFiles,
      },
      assetDirectory,
      publicDirectory,
    }),
  );

  return { assetDirectory, publicDirectory, publicFilePath, relativePath, urlPath };
}

test("readBuild validates a copied deployment without an application source tree", async () => {
  const { output, write } = await fixture();

  try {
    const assets = await write("old");
    const captured = await readBuild(output);

    await expect(readTargetedBuild(output)).rejects.toThrow(
      "outer version 3 or 4 targeted capture",
    );

    expect("control" in (await readCompletedBuildDirectory(output))).toBe(false);

    expect(captured.hosting.standaloneMountURL).toBe("/@team");

    expect(await captured.files.get("/assets/@team/main+a.js")!.text()).toBe("old");

    await filesystem.writeFile(join(assets, "lazy.js"), "modified");

    await expect(readBuild(output)).rejects.toThrow("digest mismatch");

    await filesystem.rm(join(assets, "lazy.js"));

    await expect(readBuild(output)).rejects.toThrow("asset is missing");

    await write("new", "development");

    await expect(readBuild(output)).rejects.toThrow(
      "Cannot serve a development build as production",
    );
  } finally {
    await filesystem.rm(output, { recursive: true, force: true });
  }
});

test.each([1, 2] as const)(
  "supplied development hosting V%s retains its legacy mode and bytes without a current pointer",
  async (version) => {
    const { output, write } = await fixture();
    const publicBytes = new Uint8Array([0, 255, 128, 13, 10]);

    try {
      const publicBuild =
        version === 2 ? await writePublicBuild(output, publicBytes, "development") : undefined;

      if (version === 1) await write("development bytes", "development");

      const recordPath = join(output, "hesperia-build.json");
      const legacy = JSON.parse(await filesystem.readFile(recordPath, "utf8"));
      const record = {
        ...legacy,
        target: "browser",
        resolution: {
          mode: "development",
          activeConditions: ["browser", "development"],
          overrides: { "fixture-lib": "./src/replacement.ts" },
          runtimeKeyRegistry: {
            source: "registry.ts",
            revision: "fixture",
            digest: digest("registry"),
          },
          capturedSources: [{ filename: "src/app.tsx", digest: "sha256-" + digest("source") }],
          capturedManifests: [],
          edges: [],
          generatedSources: [],
        },
        checkingInputs: [],
        configuration: {
          mountURL: "/@team",
          resolutionOverrides: { browser: { "fixture-lib": "./src/replacement.ts" } },
        },
        modules: [],
        routeGuards: {},
        routeTable: legacy.hosting.startupAsset,
      };
      const source = JSON.stringify(record, null, 2) + "\n";

      await filesystem.writeFile(recordPath, source);

      await expect(readBuild(output)).rejects.toThrow(
        "Cannot serve a development build as production",
      );
      await expect(readCompletedBuildDirectory(output)).rejects.toThrow(
        "Cannot serve a development build as production",
      );
      await filesystem.rm(recordPath);

      const captured = await readDevelopmentBuildRecord(output, source);
      const startup = captured.files.get(record.hosting.startupAsset)!;
      const originalStartup = new Uint8Array(await startup.arrayBuffer());
      const startupPath = join(
        output,
        record.assetDirectory,
        record.hosting.startupAsset.slice("/assets/".length),
      );

      expect(captured.hosting).toStrictEqual(record.hosting);
      expect(captured.hosting.mode).toBe("development");
      expect(await startup.text()).toBe(
        version === 1 ? "development bytes" : "export function start() {}",
      );

      await filesystem.writeFile(startupPath, "changed managed bytes");

      await expect(readDevelopmentBuildRecord(output, source)).rejects.toThrow(
        "asset digest mismatch",
      );
      expect(new Uint8Array(await startup.arrayBuffer())).toEqual(originalStartup);

      if (publicBuild) {
        if (!("publicFiles" in captured)) throw new Error("Expected development public bytes");

        const publicFile = captured.publicFiles.get(publicBuild.urlPath)!;

        expect(new Uint8Array(await publicFile.arrayBuffer())).toEqual(publicBytes);
        expect(publicFile.type).toBe("text/plain; charset=utf-8");

        await filesystem.writeFile(startupPath, originalStartup);
        await filesystem.writeFile(publicBuild.publicFilePath, "changed public bytes");

        await expect(readDevelopmentBuildRecord(output, source)).rejects.toThrow(
          "public file digest mismatch",
        );
        expect(new Uint8Array(await publicFile.arrayBuffer())).toEqual(publicBytes);
      } else expect("publicFiles" in captured).toBe(false);
    } finally {
      await filesystem.rm(output, { recursive: true, force: true });
    }
  },
);

test("supplied development records reject other branches and unsafe capture metadata", async () => {
  const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-development-record-"));

  try {
    await writePublicBuild(output, "development public bytes", "development");

    const recordPath = join(output, "hesperia-build.json");
    const record = JSON.parse(await filesystem.readFile(recordPath, "utf8"));
    const malformed = [
      {
        record: { ...record, hosting: { ...record.hosting, mode: "production" } },
        message: "Cannot read a production build as development",
      },
      { record: { ...record, version: 2 }, message: "outer version 1" },
      { record: { ...record, version: 3 }, message: "outer version 1" },
      { record: { ...record, kind: "browser" }, message: "without targeted fields" },
      { record: { ...record, productionTarget: {} }, message: "without targeted fields" },
      {
        record: { ...record, hosting: { ...record.hosting, version: 3 } },
        message: "unsupported hosting record version",
      },
      {
        record: {
          ...record,
          publicDirectory: ".captures/44444444-4444-4444-4444-444444444444/public",
        },
        message: "share the asset capture",
      },
      {
        record: { ...record, assetDirectory: "../outside/assets" },
        message: "share the asset capture",
      },
      {
        record: {
          ...record,
          hosting: {
            ...record.hosting,
            assets: [{ ...record.hosting.assets[0], path: "/assets/../outside.js" }],
          },
        },
        message: "asset path is not a safe canonical path",
      },
      {
        record: {
          ...record,
          hosting: {
            ...record.hosting,
            publicFiles: [{ ...record.hosting.publicFiles[0], urlPath: "/different.txt" }],
          },
        },
        message: "URL path does not match its storage path",
      },
    ];

    await filesystem.rm(recordPath);

    for (const item of malformed)
      await expect(readDevelopmentBuildRecord(output, JSON.stringify(item.record))).rejects.toThrow(
        item.message,
      );
  } finally {
    await filesystem.rm(output, { recursive: true, force: true });
  }
});

test("supplied development records require a real build root", async () => {
  const root = await filesystem.mkdtemp(join(tmpdir(), "hesperia-development-root-"));
  const output = join(root, "build");
  const linked = join(root, "linked");
  let linkedCreated = false;

  try {
    await writePublicBuild(output, "development public bytes", "development");

    const source = await filesystem.readFile(join(output, "hesperia-build.json"), "utf8");

    await filesystem.symlink(output, linked, process.platform === "win32" ? "junction" : "dir");

    linkedCreated = true;

    await expect(readDevelopmentBuildRecord(linked, source)).rejects.toThrow("real directory");
  } finally {
    if (linkedCreated) await filesystem.unlink(linked);

    await filesystem.rm(root, { recursive: true, force: true });
  }
});

const declarations = [
  { version: 1, runtime: "browser", profile: "static" },
  { version: 1, runtime: "node", profile: "fetch" },
  { version: 1, runtime: "workerd", profile: "module-worker" },
  { version: 1, runtime: "bun", profile: "elysia" },
  { version: 1, runtime: "bun", profile: "hono" },
  { version: 1, runtime: "bun", profile: "h3" },
] as const satisfies readonly ProductionTargetV1[];

const declarationCases: ProductionTargetV1[] = [...declarations];

type ResolverGraphVersions = readonly [number, number, number, number, number];

function resolverCohortTargets(versions: ResolverGraphVersions) {
  return {
    server: {
      version: 2,
      kind: "hesperia-final-target-closure",
      buildIdentity: "cohort-preflight",
      target: "server",
      evidenceRef: "closure-evidence.json",
      projectRoot: null,
      checked: {
        sources: null,
        resolverInvocations: null,
        resolverGraph: { version: versions[0] },
        nativeRequestGraph: { graph: { version: versions[1] } },
      },
      delivered: { invocation: null, resolverGraph: { version: versions[2] } },
    },
    resume: {
      version: 2,
      kind: "hesperia-final-target-closure",
      buildIdentity: "cohort-preflight",
      target: "resume",
      evidenceRef: "closure-evidence.json",
      projectRoot: null,
      checked: {
        sources: null,
        resolverInvocations: null,
        resolverGraph: { version: versions[3] },
        nativeRequestGraph: null,
      },
      delivered: { invocation: null, resolverGraph: { version: versions[4] } },
    },
  };
}

function closedV1GraphInput(root: string, policy: ReturnType<typeof resolveNativeTargetPolicy>) {
  const graph = {
    version: 1,
    kind: "module-resolution-graph",
    rootMapping: { constructorRoot: root, logicalRoot: "." },
    mode: "production",
    effectiveConditions: ["browser", "default", "import", "production"],
    overrides: {},
    sources: [],
    manifests: [],
    edges: [],
    futureField: true,
  };
  const invocation = {
    operation: "construct",
    constructorRoot: root,
    mode: "production",
    conditionsArgument: [...policy.conditions],
    effectiveConditions: [...policy.conditions].sort(),
    overrides: {},
    sourcePaths: [],
    generatedImports: [],
  };

  return {
    server: {
      version: 2,
      kind: "hesperia-final-target-closure",
      buildIdentity: "closed-v1-fields",
      target: "server",
      evidenceRef: "closure-evidence.json",
      projectRoot: { constructorPath: root, logicalPath: "." },
      checked: {
        sources: { version: 1, rootModules: [], inputs: [] },
        resolverInvocations: [invocation],
        resolverGraph: graph,
        nativeRequestGraph: { graph: { version: 1 } },
      },
      delivered: { invocation: null, resolverGraph: { version: 1 } },
    },
    resume: resolverCohortTargets([1, 1, 1, 1, 1]).resume,
  };
}

function nativePolicyRecord(policy: ReturnType<typeof resolveNativeTargetPolicy>) {
  return {
    version: policy.version,
    binding: {
      version: policy.binding.version,
      declaration: {
        version: policy.binding.declaration.version,
        runtime: policy.binding.declaration.runtime,
        profile: policy.binding.declaration.profile,
      },
      descriptorIdentity: policy.binding.descriptorIdentity,
      descriptorRevision: policy.binding.descriptorRevision,
    },
    moduleABI: policy.moduleABI,
    runtimeVersion: policy.runtimeVersion,
    conditions: [...policy.conditions],
    externalModules: [...policy.externalModules],
    provenance: policy.provenance,
  };
}

// This raw pair exercises decoder format only; it is not compiler or capture evidence.
function decoderOnlyNativeClosureTargets(
  manifestSource: string,
  declaration: ProductionTargetV1 = declarations[1]!,
  input?: {
    readonly source: string;
    readonly mode: "development" | "production";
    readonly graphVersion: 1 | 2;
  },
) {
  const root = resolve(tmpdir(), "hesperia-native-closure-codec").replaceAll("\\", "/");
  const issuer = join(root, "entry.ts");
  const manifestPath = join(root, "package.json");
  const buildIdentity = "decoder-only-closure";
  const specifier = "#fixture";
  const source = input?.source ?? `import ${JSON.stringify(specifier)};\n`;
  const mode = input?.mode ?? "production";
  const graphVersion = input?.graphVersion ?? 2;
  const sourceDigest = `sha256-${digest(source)}`;
  const manifestDigest = `sha256-${digest(manifestSource)}`;
  const policy =
    mode === "development" && declaration.runtime !== "workerd"
      ? resolveDevelopmentNativeTargetPolicy(declaration)
      : resolveNativeTargetPolicy(declaration);
  const projectedPolicy = nativePolicyRecord(policy);
  const nativeConditions = [...policy.conditions].sort();
  const browserConditions = ["browser", "import", mode, "default"].sort();
  const sourceRecord = { filename: issuer, source, digest: sourceDigest };
  const manifestRecord = {
    filename: manifestPath,
    source: manifestSource,
    digest: manifestDigest,
    exportsPresent: false,
    importsPresent: false,
  };
  const failureEdge = {
    observed: {
      from: issuer,
      specifier,
      outcome: "failed",
      failureCode: "INVALID_PACKAGE",
      packageImportScope: {
        kind: "walked",
        issuer: { requested: issuer, canonical: issuer },
        absent: [],
        terminal: {
          kind: "manifest",
          path: { requested: manifestPath, canonical: manifestPath },
          digest: manifestDigest,
        },
        selection: { kind: "none" },
      },
    },
    result: {
      kind: "failure",
      code: "INVALID_PACKAGE",
      from: issuer,
      specifier,
      message: "The retained package manifest is invalid",
    },
  };
  const ordinaryGraph = (conditions: readonly string[]) => ({
    version: graphVersion,
    kind: "module-resolution-graph",
    rootMapping: { constructorRoot: root, logicalRoot: "." },
    mode,
    effectiveConditions: [...conditions],
    overrides: {},
    sources: [sourceRecord],
    manifests: input === undefined ? [manifestRecord] : [],
    edges: input === undefined ? [failureEdge] : [],
  });
  const nativeGraph = () => ({
    version: graphVersion,
    target: "server",
    mode,
    policy: projectedPolicy,
    conditions: [...policy.conditions],
    overrides: {},
    sources: [sourceRecord],
    manifests: input === undefined ? [manifestRecord] : [],
    edges: input === undefined ? [failureEdge] : [],
  });
  const checkedSources = {
    version: 1,
    rootModules: [{ filename: "entry.ts", digest: sourceDigest }],
    inputs: [{ filename: "entry.ts", digest: sourceDigest, source }],
  };
  const constructInvocation = (target: "server" | "resume") => ({
    operation: "construct",
    constructorRoot: root,
    mode,
    conditionsArgument: graphVersion === 2 && target === "server" ? [...policy.conditions] : null,
    effectiveConditions:
      graphVersion === 1
        ? ["browser", "import", mode, "default"]
        : target === "server"
          ? nativeConditions
          : browserConditions,
    overrides: {},
    sourcePaths: [issuer],
    generatedImports: [],
  });
  const targets = {
    server: {
      version: 2,
      kind: "hesperia-final-target-closure",
      buildIdentity,
      target: "server",
      evidenceRef: "closure-evidence.json",
      projectRoot: { constructorPath: root, logicalPath: "." },
      checked: {
        sources: checkedSources,
        resolverInvocations: [constructInvocation("server")],
        resolverGraph: ordinaryGraph(graphVersion === 1 ? browserConditions : nativeConditions),
        nativeRequestGraph: {
          invocation: {
            constructorRoot: root,
            mode,
            policy: projectedPolicy,
            sourcePaths: [issuer],
            constructorGeneratedImports: null,
            forkGeneratedImports: [],
            requestRoots: [issuer],
            bootstrapRoots: [issuer],
          },
          graph: nativeGraph(),
        },
      },
      delivered: {
        invocation: {
          constructorRoot: root,
          sourcePaths: [issuer],
          generatedImports: [],
          entrypoints: [issuer],
        },
        resolverGraph: nativeGraph(),
      },
    },
    resume: {
      version: 2,
      kind: "hesperia-final-target-closure",
      buildIdentity,
      target: "resume",
      evidenceRef: "closure-evidence.json",
      projectRoot: { constructorPath: root, logicalPath: "." },
      checked: {
        sources: checkedSources,
        resolverInvocations: [constructInvocation("resume")],
        resolverGraph: ordinaryGraph(browserConditions),
        nativeRequestGraph: null,
      },
      delivered: {
        invocation: {
          constructorRoot: root,
          sourcePaths: [issuer],
          generatedImports: [],
          entrypoints: [issuer],
          conditions: browserConditions,
        },
        resolverGraph: ordinaryGraph(browserConditions),
      },
    },
  };

  return {
    targets,
    root,
    issuer,
    manifestPath,
    manifestSource,
    manifestDigest,
    buildIdentity,
    policy,
  };
}

test("native closure decoding rechecks the UTF-8 spelling of repeated sources", () => {
  // Place the surrogate pair across the first chunk boundary and the escape in a full chunk.
  const source = "//" + "a".repeat(4093) + "🌐" + "b".repeat(6000) + "\u000b" + "c".repeat(5000);
  const fixture = decoderOnlyNativeClosureTargets("{}\n", declarations[1], {
    source,
    mode: "production",
    graphVersion: 2,
  });
  const { targets, buildIdentity, policy } = fixture;
  const json = JSON.stringify(targets);
  const error = "Noncanonical closure evidence";
  const encoder = new TextEncoder();
  const bytes = encoder.encode("!\ufeff" + json + "\n!").subarray(1, -1);
  const decoded = readCanonicalClosureEvidence(bytes, error);
  const result = readNativeClosureTargets(decoded, buildIdentity, policy);

  expect(result.server.checked.resolverGraph.sources[0]?.source).toBe(source);
  expect(result.resume.delivered.resolverGraph.sources[0]?.source).toBe(source);

  // The last copy still decodes to the same text, but its escape is no longer canonical.
  const escape = json.lastIndexOf("\\u000b");

  expect(escape).toBeGreaterThan(json.indexOf("\\u000b"));

  const changed = json.slice(0, escape) + "\\u000B" + json.slice(escape + 6);

  expect(JSON.parse(changed)).toStrictEqual(decoded);

  const alternate = encoder.encode("\ufeff" + changed + "\n");

  expect(alternate.length).toBe(bytes.length);

  bytes.set(alternate);

  expect(() => readCanonicalClosureEvidence(bytes, error)).toThrow(error);
});

test("readNativeClosureTargets rejects a mixed five-graph V1/V2 cohort before decoding graph bodies", () => {
  const policy = resolveNativeTargetPolicy(declarations[1]);
  const slots = [0, 1, 2, 3, 4] as const;

  for (const slot of slots) {
    const versions: [number, number, number, number, number] = [2, 2, 2, 2, 2];

    versions[slot] = 1;

    expect(() =>
      readNativeClosureTargets(resolverCohortTargets(versions), "cohort-preflight", policy),
    ).toThrow("All five resolver graphs must use one V1 or V2 cohort");
  }
});

test("readNativeClosureTargets keeps V1 resolver graph fields closed", () => {
  const root = resolve(tmpdir(), "hesperia-native-v1-closed-fields").replaceAll("\\", "/");
  const policy = resolveNativeTargetPolicy(declarations[1]);

  expect(() =>
    readNativeClosureTargets(closedV1GraphInput(root, policy), "closed-v1-fields", policy),
  ).toThrow("server.checked.resolverGraph has unexpected, missing or misordered own fields");
});

test("readNativeClosureTargets keeps Bun/H3 declaration and descriptor correlated", () => {
  const fixture = decoderOnlyNativeClosureTargets("{\n", declarations[5]!);
  const captured = readNativeClosureTargets(fixture.targets, fixture.buildIdentity, fixture.policy);

  expect(captured.server.checked.nativeRequestGraph.graph.policy.binding).toMatchObject({
    declaration: { version: 1, runtime: "bun", profile: "h3" },
    descriptorIdentity: "hesperia.target/bun-h3/1",
    descriptorRevision: 1,
  });

  const crossed = decoderOnlyNativeClosureTargets("{\n", declarations[5]!);

  crossed.targets.server.checked.nativeRequestGraph.graph.policy.binding.descriptorIdentity =
    "hesperia.target/bun-hono/1";

  expect(() =>
    readNativeClosureTargets(crossed.targets, crossed.buildIdentity, crossed.policy),
  ).toThrow("declaration and descriptor do not match");
});

test("readNativeClosureTargets retains malformed V2 package metadata and refuses scope or record drift", () => {
  for (const manifestSource of ["{\n", "null\n"]) {
    const fixture = decoderOnlyNativeClosureTargets(manifestSource);
    const captured = readNativeClosureTargets(
      fixture.targets,
      fixture.buildIdentity,
      fixture.policy,
    );
    const manifest = captured.server.checked.resolverGraph.manifests[0]!;
    const edge = captured.server.checked.resolverGraph.edges[0]!;

    expect(manifest).toStrictEqual({
      filename: fixture.manifestPath,
      source: manifestSource,
      digest: fixture.manifestDigest,
      exportsPresent: false,
      importsPresent: false,
    });
    expect(Object.hasOwn(manifest, "packageName")).toBe(false);
    expect(edge.observed).toMatchObject({
      from: fixture.issuer,
      specifier: "#fixture",
      outcome: "failed",
      failureCode: "INVALID_PACKAGE",
      packageImportScope: {
        kind: "walked",
        terminal: {
          kind: "manifest",
          path: { requested: fixture.manifestPath, canonical: fixture.manifestPath },
          digest: fixture.manifestDigest,
        },
        selection: { kind: "none" },
      },
    });
    expect(edge.result).toMatchObject({
      kind: "failure",
      code: "INVALID_PACKAGE",
      from: fixture.issuer,
      specifier: "#fixture",
    });

    const changedFlags = decoderOnlyNativeClosureTargets(manifestSource);

    changedFlags.targets.server.checked.resolverGraph.manifests[0]!.importsPresent = true;
    expect(() =>
      readNativeClosureTargets(
        changedFlags.targets,
        changedFlags.buildIdentity,
        changedFlags.policy,
      ),
    ).toThrow("package metadata differs from its retained JSON bytes");

    const changedScope = decoderOnlyNativeClosureTargets(manifestSource);

    changedScope.targets.server.checked.resolverGraph.edges[0]!.observed.packageImportScope.terminal.digest = `sha256-${"0".repeat(64)}`;
    expect(() =>
      readNativeClosureTargets(
        changedScope.targets,
        changedScope.buildIdentity,
        changedScope.policy,
      ),
    ).toThrow(
      "server.checked.resolverGraph.edges[0].packageImportScope.terminal does not match retained manifest bytes",
    );
  }
});

// Reflect.apply exercises the JavaScript boundary with an unsupported policy.
test.each([
  [
    "target-pair reader",
    (fixture: ReturnType<typeof decoderOnlyNativeClosureTargets>) =>
      Reflect.apply(readDevelopmentNativeClosureTargets, undefined, [
        fixture.targets,
        fixture.buildIdentity,
        fixture.policy,
      ]),
  ],
  [
    "ordinary resume-graph reader",
    (fixture: ReturnType<typeof decoderOnlyNativeClosureTargets>) =>
      Reflect.apply(readDevelopmentOrdinaryResolverGraphV2, undefined, [
        fixture.targets.resume.checked.resolverGraph,
        "resume",
        fixture.targets.resume.projectRoot,
        fixture.policy,
        [],
      ]),
  ],
  [
    "native server-graph reader",
    (fixture: ReturnType<typeof decoderOnlyNativeClosureTargets>) =>
      Reflect.apply(readDevelopmentNativeResolverGraphV2, undefined, [
        fixture.targets.server.checked.nativeRequestGraph.graph,
        fixture.targets.server.projectRoot,
        fixture.policy,
        [],
      ]),
  ],
] as const)(
  "development %s accepts Node and Bun records and rejects Workerd",
  async (_name, read) => {
    const source = await filesystem.readFile(
      resolve(import.meta.dir, "../tooling/fixtures/applications/route-build/src/switch-helper.ts"),
      "utf8",
    );
    const input = { source, mode: "development", graphVersion: 2 } as const;

    for (const declaration of [declarations[1], declarations[5]]) {
      const fixture = decoderOnlyNativeClosureTargets("{}\n", declaration, input);

      expect(() => read(fixture)).not.toThrow();
    }

    const workerd = decoderOnlyNativeClosureTargets("{}\n", declarations[2], input);

    expect(() => read(workerd)).toThrow(TypeError);
  },
);

test("native closure decoding accepts Workerd V2 and reserves legacy V1 for Node and Bun", async () => {
  const source = await filesystem.readFile(
    resolve(import.meta.dir, "../tooling/fixtures/applications/route-build/src/switch-helper.ts"),
    "utf8",
  );
  const fixtureFor = (declaration: ProductionTargetV1, graphVersion: 1 | 2) =>
    decoderOnlyNativeClosureTargets("{}\n", declaration, {
      source,
      mode: "production",
      graphVersion,
    });

  for (const declaration of [declarations[1], declarations[5]]) {
    const fixture = fixtureFor(declaration, 1);

    expect(() =>
      readNativeClosureTargets(fixture.targets, fixture.buildIdentity, fixture.policy),
    ).not.toThrow();
  }

  const current = fixtureFor(declarations[2], 2);

  expect(() =>
    readNativeClosureTargets(current.targets, current.buildIdentity, current.policy),
  ).not.toThrow();

  const legacy = fixtureFor(declarations[2], 1);

  expect(() =>
    readNativeClosureTargets(legacy.targets, legacy.buildIdentity, legacy.policy),
  ).toThrow(TypeError);
});

const managedDeployment = {
  version: 1,
  mountPathname: "/release",
  generatedAssets: {
    root: { kind: "url", href: "https://assets.example.test/generated/" },
    moduleCredentials: "use-credentials",
    credentials: "include",
  },
} as const;

const managedReaderCases = [
  { outerVersion: 3, hostingVersion: 1 },
  { outerVersion: 3, hostingVersion: 2 },
  { outerVersion: 3, hostingVersion: 3 },
  { outerVersion: 4, hostingVersion: 1 },
  { outerVersion: 4, hostingVersion: 2 },
  { outerVersion: 4, hostingVersion: 3 },
] as const;

async function targetedFixture(
  output: string,
  declaration: ProductionTargetV1 = declarations[0],
  publicMode: "absent" | "empty" | "binary" = "absent",
  revision = "old",
  server = false,
  outerVersion: 3 | 4 = 3,
) {
  const captureId =
    revision === "old"
      ? "55555555-5555-5555-5555-555555555555"
      : "66666666-6666-6666-6666-666666666666";
  const assetDirectory = `.captures/${captureId}/assets`;
  const publicDirectory = `.captures/${captureId}/public`;
  const serverDirectory = `.captures/${captureId}/server`;
  const startup = `globalThis.q2ReaderEntryEvaluated = true; throw new Error("must not evaluate ${revision}");`;
  const binary = new Uint8Array([0, 255, 13, 10, 128, revision.length]);
  const assetsRoot = join(output, assetDirectory);
  const assets = [
    { path: "/assets/startup.mjs", sha256: digest(startup), contentType: "text/javascript" },
    { path: "/assets/data.bin", sha256: digest(binary), contentType: "application/octet-stream" },
  ];
  const publicFiles =
    publicMode === "binary"
      ? [
          {
            relativePath: "raw/café #%.bin",
            urlPath: "/raw/caf%C3%A9%20%23%25.bin",
            sha256: digest(binary),
            contentType: "application/octet-stream",
          },
        ]
      : [];
  const buildIdentity = `retained-${revision}`;
  const workerdServer = server && declaration.runtime === "workerd";
  const serverEntryBytes = workerdServer
    ? 'globalThis.q2ReaderEntryEvaluated = true; import "./shared.mjs"; export const entry = true;\n'
    : startup;
  const sharedBytes =
    'import "./data.json" with { type: "json" }; import "node:util/types"; export const shared = true;\n';
  const dataBytes = '{"value":1}\n';
  const closureEvidenceBytes = '{"artifacts":["entry.mjs","shared.mjs"]}\n';
  const productionTarget = resolveProductionTarget(declaration).binding;
  // This synthetic output record exercises the source-free Hosting reader, not producer provenance.
  const workerdOutput = workerdServer
    ? {
        version: 1,
        buildIdentity,
        productionTarget,
        cohort: {
          platformVersion: "1.20261024.1",
          compatibilityDate: "2026-10-24",
          compatibilityFlags: ["no_nodejs_compat_v2", "nodejs_als"],
          conditions: ["workerd", "worker", "browser", "import", "default"],
          nativeExternals: ["node:async_hooks", "node:util/types"],
        },
        entry: { artifactPath: "entry.mjs", exportName: "entry" },
        artifacts: [
          {
            artifactPath: "closure-evidence.json",
            kind: "json",
            moduleName: "__hesperia_application__/closure-evidence.json",
            imports: [],
          },
          {
            artifactPath: "data.json",
            kind: "json",
            moduleName: "__hesperia_application__/data.json",
            imports: [],
          },
          {
            artifactPath: "entry.mjs",
            kind: "esModule",
            moduleName: "__hesperia_application__/entry.mjs",
            imports: [
              {
                kind: "module",
                specifier: "./shared.mjs",
                artifactPath: "shared.mjs",
              },
            ],
          },
          {
            artifactPath: "shared.mjs",
            kind: "esModule",
            moduleName: "__hesperia_application__/shared.mjs",
            imports: [
              {
                kind: "module",
                specifier: "./data.json",
                artifactPath: "data.json",
              },
              { kind: "external", specifier: "node:util/types" },
            ],
          },
          {
            artifactPath: "workerd-output.json",
            kind: "json",
            moduleName: "__hesperia_application__/workerd-output.json",
            imports: [],
          },
        ],
      }
    : undefined;
  const workerdOutputSource = workerdOutput
    ? `${JSON.stringify(workerdOutput, null, 2)}\n`
    : undefined;
  const serverArtifacts = server
    ? [
        { path: "entry.mjs", sha256: digest(serverEntryBytes) },
        ...(workerdOutputSource
          ? [
              { path: "data.json", sha256: digest(dataBytes) },
              { path: "shared.mjs", sha256: digest(sharedBytes) },
              { path: "closure-evidence.json", sha256: digest(closureEvidenceBytes) },
              { path: "workerd-output.json", sha256: digest(workerdOutputSource) },
            ]
          : []),
      ]
    : undefined;
  const base = {
    mode: "production" as const,
    standaloneMountURL: "/dashboard",
    startupAsset: assets[0]!.path,
    assets,
  };
  const hosting = server
    ? {
        version: 3 as const,
        ...base,
        publicFiles,
        serverPages: [
          {
            version: 1,
            routeId: "home",
            buildIdentity,
            format: "document",
            serverEntry: { path: "entry.mjs", exportName: "entry" },
            projection: {
              producer: "ssr",
              activation: "none",
              delivery: "complete",
              hydrationMismatch: "fatal",
            },
          },
        ],
        serverArtifacts,
      }
    : publicMode === "absent"
      ? { version: 1 as const, ...base }
      : { version: 2 as const, ...base, publicFiles };
  const control = server
    ? snapshotTargetedControl({
        version: 3,
        kind: "server",
        productionTarget,
        hosting,
      })
    : snapshotTargetedControl({
        version: 3,
        kind: "browser",
        productionTarget,
        hosting,
        target: "browser",
        resolution: {
          mode: "production",
          activeConditions: ["browser", "production"],
          overrides: { browser: {} },
          runtimeKeyRegistry: {
            source: "fixture-registry.ts",
            revision: "fixture",
            digest: digest("fixture"),
          },
          capturedSources: [
            { filename: "C:/external/fixture.ts", digest: "sha256-" + digest(startup) },
          ],
          capturedManifests: [],
          edges: [],
          generatedSources: [
            {
              filename: "generated/startup.js",
              semantic: "startup",
              semanticHash: digest(startup),
            },
          ],
        },
        checkingInputs: [],
        configuration: { target: declaration, plugins: ["fixture"] },
        modules: [{ filename: "app.tsx", digest: "sha256-" + digest(startup) }],
        routeGuards: {},
        routeTable: "/assets/startup.mjs",
      });
  const record: Record<string, unknown> =
    outerVersion === 4
      ? {
          version: 4,
          control,
          deployment: managedDeployment,
          assetDirectory,
          ...(publicMode !== "absent" ? { publicDirectory } : {}),
          ...(server ? { serverDirectory } : {}),
        }
      : {
          ...control,
          assetDirectory,
          ...(publicMode !== "absent" ? { publicDirectory } : {}),
          ...(server ? { serverDirectory } : {}),
        };

  await filesystem.mkdir(assetsRoot, { recursive: true });
  await filesystem.writeFile(join(assetsRoot, "startup.mjs"), startup);
  await filesystem.writeFile(join(assetsRoot, "data.bin"), binary);

  if (publicMode !== "absent")
    await filesystem.mkdir(join(output, publicDirectory, "raw"), { recursive: true });

  if (publicMode === "binary")
    await filesystem.writeFile(join(output, publicDirectory, "raw/café #%.bin"), binary);

  if (server) {
    await filesystem.mkdir(join(output, serverDirectory), { recursive: true });
    await filesystem.writeFile(join(output, serverDirectory, "entry.mjs"), serverEntryBytes);

    if (workerdOutputSource) {
      await filesystem.writeFile(join(output, serverDirectory, "data.json"), dataBytes);
      await filesystem.writeFile(join(output, serverDirectory, "shared.mjs"), sharedBytes);
      await filesystem.writeFile(
        join(output, serverDirectory, "closure-evidence.json"),
        closureEvidenceBytes,
      );
      await filesystem.writeFile(
        join(output, serverDirectory, "workerd-output.json"),
        workerdOutputSource,
      );
    }
  }

  const recordPath = join(output, "hesperia-build.json");
  const source = JSON.stringify(record, null, 2) + "\n";

  await filesystem.writeFile(recordPath, source);

  return {
    control,
    record,
    source,
    recordPath,
    assetsRoot,
    publicDirectory,
    serverDirectory,
    startup,
    binary,
    captureId,
    workerdOutputSource,
  };
}

interface MutableWorkerdImport {
  kind: string;
  specifier: string;
  artifactPath?: string;
}

interface MutableWorkerdArtifact {
  artifactPath: string;
  kind: string;
  moduleName: string;
  imports: MutableWorkerdImport[];
}

interface MutableWorkerdOutputRecord {
  version: number;
  buildIdentity: string;
  productionTarget: unknown;
  cohort: {
    platformVersion: string;
    compatibilityDate: string;
    compatibilityFlags: string[];
    conditions: string[];
    nativeExternals: string[];
  };
  entry: { artifactPath: string; exportName: string };
  artifacts: MutableWorkerdArtifact[];
}

interface MutableCompletedHosting {
  serverArtifacts: { path: string; sha256: string }[];
}

interface MutableCompletedRecord {
  version: number;
  hosting?: MutableCompletedHosting;
  control?: { hosting: MutableCompletedHosting };
}

async function rewriteWorkerdOutput(
  output: string,
  written: Awaited<ReturnType<typeof targetedFixture>>,
  mutate: (record: MutableWorkerdOutputRecord) => void,
  compact = false,
): Promise<void> {
  const outputPath = join(output, written.serverDirectory, "workerd-output.json");
  const record = JSON.parse(
    await filesystem.readFile(outputPath, "utf8"),
  ) as MutableWorkerdOutputRecord;

  mutate(record);

  const source = compact ? JSON.stringify(record) : `${JSON.stringify(record, null, 2)}\n`;

  await writeServerArtifactAndReseal(output, written, "workerd-output.json", source);
}

async function writeServerArtifactAndReseal(
  output: string,
  written: Awaited<ReturnType<typeof targetedFixture>>,
  artifactPath: string,
  source: string | Uint8Array,
): Promise<void> {
  await filesystem.writeFile(join(output, written.serverDirectory, artifactPath), source);

  const completed = JSON.parse(
    await filesystem.readFile(written.recordPath, "utf8"),
  ) as MutableCompletedRecord;
  const hosting = completed.version === 4 ? completed.control?.hosting : completed.hosting;
  const artifact = hosting?.serverArtifacts.find((item) => item.path === artifactPath);

  if (!artifact) throw new Error(`Expected the outer server inventory to contain ${artifactPath}`);

  artifact.sha256 = digest(source);

  await filesystem.writeFile(written.recordPath, `${JSON.stringify(completed, null, 2)}\n`);
}

function digest(value: string | Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(value).digest("hex");
}

function hasProductionMode<Hosting extends { readonly mode: "development" | "production" }>(
  hosting: Hosting,
): hosting is Hosting & { readonly mode: "production" } {
  return hosting.mode === "production";
}

interface StaticTargetedFixturePage {
  readonly routeId: string;
  readonly variantId: string;
  readonly logicalPathname: string;
  readonly html: string;
}

async function staticTargetedFixture(
  output: string,
  pages: readonly StaticTargetedFixturePage[] = [
    {
      routeId: "route-about",
      variantId: "about-page",
      logicalPathname: "/about",
      html: "<!doctype html><html><body>Static result</body></html>",
    },
  ],
) {
  const captureId = "77777777-7777-4777-8777-777777777777";
  const assetDirectory = ".captures/" + captureId + "/assets";
  const publicDirectory = ".captures/" + captureId + "/public";
  const serverDirectory = ".captures/" + captureId + "/server";
  const staticDirectory = ".captures/" + captureId + "/static";
  const html = pages[0]?.html ?? "";
  const managed = "export const app = 1;\n";
  const authored = "help text\n";
  const serverSource = "export const server = true;\n";
  const serverEvidence = '{"target":"server"}\n';
  const resumeEvidence = '{"target":"resume"}\n';

  await Promise.all(
    [assetDirectory, publicDirectory, serverDirectory, staticDirectory].map((directory) =>
      filesystem.mkdir(join(output, directory), { recursive: true }),
    ),
  );
  await filesystem.writeFile(join(output, assetDirectory, "app.js"), managed);
  await filesystem.mkdir(join(output, publicDirectory, "docs"), { recursive: true });
  await filesystem.writeFile(join(output, publicDirectory, "docs", "help.txt"), authored);
  await filesystem.mkdir(join(output, serverDirectory, "qualification"), { recursive: true });
  await filesystem.writeFile(join(output, serverDirectory, "entry.mjs"), serverSource);
  await filesystem.writeFile(
    join(output, serverDirectory, "qualification", "server.json"),
    serverEvidence,
  );
  await filesystem.writeFile(
    join(output, serverDirectory, "qualification", "resume.json"),
    resumeEvidence,
  );

  if (pages.length > 0)
    await filesystem.mkdir(join(output, staticDirectory, "pages"), { recursive: true });

  for (const page of pages)
    await filesystem.writeFile(
      join(output, staticDirectory, "pages", page.variantId + ".html"),
      page.html,
    );

  const hosting = {
    version: 1,
    buildIdentity: "static-readback-fixture",
    mode: "production",
    standaloneMountURL: "/",
    managedFiles: [
      {
        path: "/assets/app.js",
        sha256: digest(managed),
        contentType: "text/javascript",
      },
    ],
    publicFiles: [
      {
        relativePath: "docs/help.txt",
        urlPath: "/docs/help.txt",
        sha256: digest(authored),
        contentType: "text/plain",
      },
    ],
    staticPages: pages.map((page) => ({
      routeId: page.routeId,
      variantId: page.variantId,
      logicalPathname: page.logicalPathname,
      path: "pages/" + page.variantId + ".html",
      sha256: digest(page.html),
    })),
    serverArtifacts: [
      { path: "entry.mjs", sha256: digest(serverSource) },
      {
        path: "qualification/server.json",
        sha256: digest(serverEvidence),
      },
      {
        path: "qualification/resume.json",
        sha256: digest(resumeEvidence),
      },
    ],
    privateQualification: {
      serverClosure: {
        target: "server",
        evidenceRef: "qualification/server.json",
        resolverGraphDigest: "sha256-" + "a".repeat(64),
      },
      resumeClosure: {
        target: "resume",
        evidenceRef: "qualification/resume.json",
        resolverGraphDigest: "sha256-" + "b".repeat(64),
      },
    } as const,
  };
  const control = {
    version: 1,
    kind: "static",
    productionTarget: resolveProductionTarget(declarations[4]!).binding,
    hosting,
  };
  const record = {
    version: 3,
    buildKind: "production-static-v1",
    control,
    assetDirectory,
    publicDirectory,
    serverDirectory,
    staticDirectory,
  };
  const recordPath = join(output, "hesperia-build.json");

  await filesystem.writeFile(recordPath, JSON.stringify(record, null, 2) + "\n");

  return { record, recordPath, staticDirectory, html, serverEvidence, resumeEvidence };
}

test("readTargetedBuild verifies and returns the separate four-map static capture", async () => {
  const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-targeted-static-read-"));

  try {
    const written = await staticTargetedFixture(output);
    const captured = await readTargetedBuild(output);

    if (captured.control.kind !== "static")
      throw new Error("Expected the production static control");

    const inventory = captured.inventory;

    if (!("staticFiles" in inventory)) throw new Error("Expected the static four-map inventory");

    expect(captured.control.hosting).toBe(inventory.hosting);
    expect([...inventory.files.keys()]).toStrictEqual(["/assets/app.js"]);
    expect([...inventory.publicFiles.keys()]).toStrictEqual(["/docs/help.txt"]);
    expect([...inventory.serverFiles.keys()]).toStrictEqual([
      "entry.mjs",
      "qualification/server.json",
      "qualification/resume.json",
    ]);
    expect([...inventory.staticFiles.keys()]).toStrictEqual(["pages/about-page.html"]);
    expect(await inventory.staticFiles.get("pages/about-page.html")!.text()).toBe(written.html);
    expect(inventory.staticFiles.get("pages/about-page.html")!.type).toBe(
      "text/html; charset=utf-8",
    );
    expect(Object.hasOwn(inventory.hosting.staticPages[0]!, "tags")).toBe(false);
    expect(Object.hasOwn(inventory.hosting, "startupAsset")).toBe(false);
    expect(Object.hasOwn(inventory.hosting, "resumeAsset")).toBe(false);
  } finally {
    await filesystem.rm(output, { recursive: true, force: true });
  }
});

test("static readback retains terminal bytes, header tuples, and null versus empty bodies", async () => {
  const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-terminal-static-read-"));

  try {
    const written = await staticTargetedFixture(output, [
      { routeId: "/response", variantId: "binary", logicalPathname: "/binary", html: "" },
      { routeId: "/response", variantId: "null", logicalPathname: "/null", html: "" },
      { routeId: "/response", variantId: "empty", logicalPathname: "/empty", html: "" },
    ]);
    const bytes = new Uint8Array([0, 255, 65]);
    const headers: [string, string][] = [
      ["content-type", "application/octet-stream"],
      ["set-cookie", "first=1; Path=/"],
      ["set-cookie", "second=2; Path=/"],
    ];
    const pages = written.record.control.hosting.staticPages.map((page) => ({
      ...page,
      sha256: digest(page.variantId === "binary" ? bytes : new Uint8Array()),
      tags: page.variantId === "binary" ? [" catalog ", "catalog"] : [],
      terminalResponse: {
        producingRouteId: "/response",
        status: page.variantId === "null" ? 204 : 200,
        statusText: page.variantId === "null" ? "No Content" : "OK",
        headers,
        body: page.variantId === "null" ? "null" : "present",
      },
    }));
    const record = {
      ...written.record,
      control: {
        ...written.record.control,
        hosting: { ...written.record.control.hosting, staticPages: pages },
      },
    };

    await filesystem.writeFile(join(output, written.staticDirectory, "pages/binary.html"), bytes);
    await filesystem.writeFile(written.recordPath, JSON.stringify(record, null, 2) + "\n");
    const captured = await readTargetedBuild(output);

    if (!("staticFiles" in captured.inventory)) throw new Error("Expected the static inventory");

    expect(
      new Uint8Array(await captured.inventory.staticFiles.get("pages/binary.html")!.arrayBuffer()),
    ).toEqual(bytes);
    expect(captured.inventory.staticFiles.get("pages/binary.html")!.type).toBe("");
    expect(
      captured.inventory.hosting.staticPages.map((page) => page.terminalResponse?.body),
    ).toEqual(["present", "null", "present"]);
    expect(captured.inventory.hosting.staticPages[0]!.terminalResponse?.headers).toEqual(headers);
    expect(captured.inventory.hosting.staticPages[0]!.tags).toEqual([" catalog ", "catalog"]);
    expect(captured.inventory.hosting.staticPages[1]!.tags).toEqual([]);

    const duplicateTagPages = pages.map((page) =>
      page.variantId === "binary" ? { ...page, tags: ["catalog", "catalog"] } : page,
    );

    await filesystem.writeFile(
      written.recordPath,
      JSON.stringify(
        {
          ...record,
          control: {
            ...record.control,
            hosting: { ...record.control.hosting, staticPages: duplicateTagPages },
          },
        },
        null,
        2,
      ) + "\n",
    );
    await expect(readTargetedBuild(output)).rejects.toThrow(".tags must not contain duplicates");

    const invalidPages = pages.map((page) =>
      page.variantId === "binary"
        ? { ...page, terminalResponse: { ...page.terminalResponse, body: "null" } }
        : page,
    );

    await filesystem.writeFile(
      written.recordPath,
      JSON.stringify(
        {
          ...record,
          control: {
            ...record.control,
            hosting: { ...record.control.hosting, staticPages: invalidPages },
          },
        },
        null,
        2,
      ) + "\n",
    );
    await expect(readTargetedBuild(output)).rejects.toThrow(
      "null-body terminal response has captured body bytes",
    );
  } finally {
    await filesystem.rm(output, { recursive: true, force: true });
  }
});

const staticReadbackPopulationCases = [
  {
    name: "multiple pages",
    pages: [
      {
        routeId: "/articles/[slug]",
        variantId: "article-a",
        logicalPathname: "/articles/a",
        html: "<!doctype html><html><body>Article A</body></html>",
      },
      {
        routeId: "/articles/[slug]",
        variantId: "article-b",
        logicalPathname: "/articles/b",
        html: "<!doctype html><html><body>Article B</body></html>",
      },
    ],
  },
  {
    name: "known-empty population",
    pages: [],
  },
];

test.each(staticReadbackPopulationCases)(
  "readTargetedBuild retains $name and its private qualification",
  async ({ pages }) => {
    const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-targeted-static-population-"));

    try {
      const written = await staticTargetedFixture(output, pages);
      const captured = await readTargetedBuild(output);

      if (captured.control.kind !== "static")
        throw new Error("Expected the production static control");

      const inventory = captured.inventory;

      if (!("staticFiles" in inventory) || !("serverFiles" in inventory))
        throw new Error("Expected complete static and private server inventories");

      expect(
        inventory.hosting.staticPages.map((page) => [
          page.routeId,
          page.variantId,
          page.logicalPathname,
          page.path,
        ]),
      ).toStrictEqual(
        pages.map((page) => [
          page.routeId,
          page.variantId,
          page.logicalPathname,
          "pages/" + page.variantId + ".html",
        ]),
      );

      const expectedPaths = pages.map((page) => "pages/" + page.variantId + ".html").sort();

      expect([...inventory.staticFiles.keys()].sort()).toStrictEqual(expectedPaths);

      for (const page of pages) {
        const path = "pages/" + page.variantId + ".html";
        const html = inventory.staticFiles.get(path);

        if (!html) throw new Error("The public reader omitted a selected static page");

        expect(await html.text()).toBe(page.html);
      }

      const qualification = inventory.hosting.privateQualification;
      const serverEvidence = inventory.serverFiles.get(qualification.serverClosure.evidenceRef);
      const resumeEvidence = inventory.serverFiles.get(qualification.resumeClosure.evidenceRef);

      if (!serverEvidence || !resumeEvidence)
        throw new Error("The public reader omitted retained empty/full qualification");

      expect(qualification).toStrictEqual(written.record.control.hosting.privateQualification);
      expect(await serverEvidence.text()).toBe(written.serverEvidence);
      expect(await resumeEvidence.text()).toBe(written.resumeEvidence);
      expect(inventory.hosting.staticPages).toHaveLength(pages.length);
      expect(inventory.staticFiles.size).toBe(pages.length);
    } finally {
      await filesystem.rm(output, { recursive: true, force: true });
    }
  },
);

test("readTargetedBuild rejects changed and unrecorded generated static files", async () => {
  const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-targeted-static-bytes-"));

  try {
    const written = await staticTargetedFixture(output);
    const page = join(output, written.staticDirectory, "pages", "about-page.html");

    await filesystem.writeFile(page, "changed generated bytes");
    await expect(readTargetedBuild(output)).rejects.toThrow("static page digest mismatch");

    await filesystem.writeFile(page, written.html);
    await filesystem.writeFile(
      join(output, written.staticDirectory, "pages", "unrecorded.html"),
      "unrecorded",
    );
    await expect(readTargetedBuild(output)).rejects.toThrow("unrecorded file");
  } finally {
    await filesystem.rm(output, { recursive: true, force: true });
  }
});

test("readTargetedBuild validates canonical static paths and rejects layout conflicts", async () => {
  const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-targeted-static-shape-"));

  try {
    const written = await staticTargetedFixture(output);
    const page = written.record.control.hosting.staticPages[0]!;
    const canonicalPath = "/plus%2Bsign/%252F/caf%C3%A9%20%3F%23/!~*'()-._";

    page.logicalPathname = "/";
    await filesystem.writeFile(written.recordPath, JSON.stringify(written.record, null, 2) + "\n");
    const rootCapture = await readTargetedBuild(output);

    if (rootCapture.control.kind !== "static")
      throw new Error("Expected the production static control");

    const rootInventory = rootCapture.inventory;

    if (!("staticFiles" in rootInventory))
      throw new Error("Expected the static four-map inventory");

    expect(rootInventory.hosting.staticPages[0]!.logicalPathname).toBe("/");

    page.logicalPathname = canonicalPath;
    await filesystem.writeFile(written.recordPath, JSON.stringify(written.record, null, 2) + "\n");
    const encodedCapture = await readTargetedBuild(output);

    if (encodedCapture.control.kind !== "static")
      throw new Error("Expected the production static control");

    const encodedInventory = encodedCapture.inventory;

    if (!("staticFiles" in encodedInventory))
      throw new Error("Expected the static four-map inventory");

    expect(encodedInventory.hosting.staticPages[0]!.logicalPathname).toBe(canonicalPath);

    const invalidPaths = [
      { path: "/plus+sign", message: "must already be canonical" },
      { path: "/slash%2Fsegment", message: "unsafe path segment" },
      { path: "/trailing/", message: "must be a canonical application pathname" },
      { path: "/lower%2bescape", message: "must already be canonical" },
      { path: "/café", message: "must already be canonical" },
    ];

    for (const invalid of invalidPaths) {
      page.logicalPathname = invalid.path;
      await filesystem.writeFile(
        written.recordPath,
        JSON.stringify(written.record, null, 2) + "\n",
      );
      await expect(readTargetedBuild(output)).rejects.toThrow(invalid.message);
    }

    page.logicalPathname = "/about";
    page.path = "pages/not-the-variant.html";
    await filesystem.writeFile(written.recordPath, JSON.stringify(written.record, null, 2) + "\n");
    await expect(readTargetedBuild(output)).rejects.toThrow("fixed variant layout");

    page.path = "pages/about-page.html";
    page.logicalPathname = "/docs/help.txt";
    await filesystem.writeFile(written.recordPath, JSON.stringify(written.record, null, 2) + "\n");
    await expect(readTargetedBuild(output)).rejects.toThrow("authored public file");

    page.logicalPathname = "/about";
    written.record.staticDirectory = ".captures/88888888-8888-4888-8888-888888888888/static";
    await filesystem.writeFile(written.recordPath, JSON.stringify(written.record, null, 2) + "\n");
    await expect(readTargetedBuild(output)).rejects.toThrow("share one canonical capture");
  } finally {
    await filesystem.rm(output, { recursive: true, force: true });
  }
});

test.each(declarationCases)(
  "completed V3 reading retains explicit $runtime/$profile target declarations",
  async (declaration) => {
    const root = await filesystem.mkdtemp(join(tmpdir(), "hesperia-targeted-read-"));
    const original = join(root, "original");
    const relocated = join(root, "relocated");
    const publicMode =
      declaration.runtime === "browser"
        ? "absent"
        : declaration.runtime === "node"
          ? "empty"
          : "binary";

    try {
      const written = await targetedFixture(original, declaration, publicMode);

      await filesystem.rename(original, relocated);

      const captured =
        declaration.runtime === "workerd"
          ? await readCompletedBuildDirectory(relocated)
          : await readTargetedBuild(relocated);

      if (!("control" in captured)) throw new Error("Expected the targeted wrapper");

      expect(Object.hasOwn(captured, "version")).toBe(false);
      expect(Object.hasOwn(captured, "deployment")).toBe(false);
      expect(captured.control.productionTarget.declaration).toStrictEqual(declaration);

      if (!hasProductionMode(captured.inventory.hosting))
        throw new Error("Expected production hosting inventory");

      expect(captured.control.hosting).toBe(captured.inventory.hosting);
      expect(Object.isFrozen(captured.control)).toBe(true);
      expect(await captured.inventory.files.get("/assets/startup.mjs")!.text()).toBe(
        written.startup,
      );
      expect(
        new Uint8Array(await captured.inventory.files.get("/assets/data.bin")!.arrayBuffer()),
      ).toEqual(written.binary);
      expect("set" in captured.inventory.files).toBe(false);
      expect(Object.hasOwn(globalThis, "q2ReaderEntryEvaluated")).toBe(false);

      if (captured.control.kind !== "browser")
        throw new Error("Expected retained browser provenance");

      expect(captured.control.resolution.capturedSources[0]!.filename).toBe(
        "C:/external/fixture.ts",
      );
      expect(captured.control.resolution.generatedSources[0]).not.toHaveProperty("digest");

      if (declaration.runtime === "workerd")
        await expect(readTargetedBuild(relocated)).rejects.toThrow("workerd captures");

      if (publicMode === "absent") expect("publicFiles" in captured.inventory).toBe(false);
      else {
        if (!("publicFiles" in captured.inventory))
          throw new Error("Expected the actual public map");

        expect(captured.inventory.publicFiles.size).toBe(publicMode === "empty" ? 0 : 1);

        if (publicMode === "binary")
          expect(
            new Uint8Array(
              await captured.inventory.publicFiles
                .get("/raw/caf%C3%A9%20%23%25.bin")!
                .arrayBuffer(),
            ),
          ).toEqual(written.binary);
      }

      await expect(readBuild(relocated)).rejects.toThrow("outer version 1");
    } finally {
      await filesystem.rm(root, { recursive: true, force: true });
    }
  },
);

test.each([3, 4] as const)(
  "completed outer V%s validates a source-free Workerd module inventory without evaluating it",
  async (outerVersion) => {
    const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-workerd-output-read-"));

    try {
      const written = await targetedFixture(
        output,
        declarations[2],
        "empty",
        "old",
        true,
        outerVersion,
      );
      const captured = await readCompletedBuildDirectory(output);

      if (
        !("control" in captured) ||
        captured.control.kind !== "server" ||
        !("serverFiles" in captured.inventory)
      )
        throw new Error("Expected a completed Workerd server inventory");

      if (written.workerdOutputSource === undefined)
        throw new Error("Expected the Workerd fixture to write its output record");

      const source = await captured.inventory.serverFiles.get("workerd-output.json")!.text();
      const record = JSON.parse(source) as MutableWorkerdOutputRecord;
      const entryImport = record.artifacts.find(
        (artifact) => artifact.artifactPath === "entry.mjs",
      )!.imports[0]!;
      const sharedImports = record.artifacts.find(
        (artifact) => artifact.artifactPath === "shared.mjs",
      )!.imports;
      const closureEvidence = record.artifacts.find(
        (artifact) => artifact.artifactPath === "closure-evidence.json",
      );

      expect(source).toBe(written.workerdOutputSource);
      expect(entryImport).toEqual({
        kind: "module",
        specifier: "./shared.mjs",
        artifactPath: "shared.mjs",
      });
      expect(sharedImports).toContainEqual({
        kind: "module",
        specifier: "./data.json",
        artifactPath: "data.json",
      });
      expect(sharedImports).toContainEqual({ kind: "external", specifier: "node:util/types" });
      expect(record.artifacts.find((artifact) => artifact.artifactPath === "data.json")?.kind).toBe(
        "json",
      );
      expect(await captured.inventory.serverFiles.get("data.json")!.text()).toBe('{"value":1}\n');
      expect(closureEvidence?.kind).toBe("json");
      expect(await captured.inventory.serverFiles.get("closure-evidence.json")!.text()).toBe(
        '{"artifacts":["entry.mjs","shared.mjs"]}\n',
      );
      expect(Object.hasOwn(globalThis, "q2ReaderEntryEvaluated")).toBe(false);
    } finally {
      await filesystem.rm(output, { recursive: true, force: true });
    }
  },
);

test("private closure storage reopens plain and Brotli evidence and rejects ambiguous or damaged bytes", async () => {
  const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-private-evidence-"));

  try {
    const written = await targetedFixture(output, declarations[2], "empty", "old", true, 4);
    const directory = join(output, written.serverDirectory);
    const plain = join(directory, "closure-evidence.json");
    const compressed = join(directory, "closure-evidence.v1.json.br");
    const bytes = await filesystem.readFile(plain);
    const packed = brotliCompressSync(bytes);
    const read = async () => {
      const captured = await readTargetedBuild(output);

      if (!("serverFiles" in captured.inventory))
        throw new Error("The build has no private server files");

      return captured.inventory.serverFiles.get("closure-evidence.json")!.text();
    };

    expect(await read()).toBe(bytes.toString("utf8"));
    await filesystem.writeFile(compressed, packed);
    await expect(read()).rejects.toThrow("both plain and compressed");
    await filesystem.unlink(plain);
    expect(await read()).toBe(bytes.toString("utf8"));

    await filesystem.writeFile(compressed, Buffer.concat([packed, packed]));
    await expect(read()).rejects.toThrow("exactly one Brotli stream");
    await filesystem.writeFile(compressed, packed.subarray(0, packed.length - 1));
    await expect(read()).rejects.toThrow();
    await filesystem.writeFile(compressed, brotliCompressSync("changed"));
    await expect(read()).rejects.toThrow("server artifact digest mismatch");
  } finally {
    await filesystem.rm(output, { recursive: true, force: true });
  }
});

test("a declared server file keeps the Brotli storage name in a legacy capture", async () => {
  const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-declared-evidence-"));

  try {
    const written = await targetedFixture(output, declarations[4], "empty", "old", true, 4);
    const directory = join(output, written.serverDirectory);
    const paths = ["closure-evidence.json", "closure-evidence.v1.json.br"];
    const control = written.control;

    if (control.kind !== "server") throw new Error("Expected a server control");

    const extra = paths.map((path) => ({ path, sha256: digest(path) }));

    for (const path of paths) await filesystem.writeFile(join(directory, path), path);

    const record = {
      ...written.record,
      control: {
        ...control,
        hosting: {
          ...control.hosting,
          serverArtifacts: [...control.hosting.serverArtifacts, ...extra],
        },
      },
    };

    await filesystem.writeFile(written.recordPath, JSON.stringify(record, null, 2) + "\n");
    const capture = await readTargetedBuild(output);

    if (!("serverFiles" in capture.inventory)) throw new Error("Expected server files");

    for (const path of paths)
      expect(await capture.inventory.serverFiles.get(path)!.text()).toBe(path);
  } finally {
    await filesystem.rm(output, { recursive: true, force: true });
  }
});

const workerdOutputMutations: {
  readonly name: string;
  readonly message: string;
  readonly mutate: (record: MutableWorkerdOutputRecord) => void;
  readonly compact?: boolean;
}[] = [
  {
    name: "missing captured artifact",
    message: "Workerd output artifacts do not match the complete server file inventory",
    mutate(record) {
      record.artifacts = record.artifacts.filter(
        (artifact) => artifact.artifactPath !== "closure-evidence.json",
      );
    },
  },
  {
    name: "extra artifact",
    message: "Workerd output artifacts do not match the complete server file inventory",
    mutate(record) {
      record.artifacts.push({
        artifactPath: "extra.mjs",
        kind: "esModule",
        moduleName: "__hesperia_application__/extra.mjs",
        imports: [],
      });
      record.artifacts.sort((left, right) => {
        if (left.artifactPath < right.artifactPath) return -1;

        if (left.artifactPath > right.artifactPath) return 1;

        return 0;
      });
    },
  },
  {
    name: "unsupported artifact kind",
    message: "Workerd output artifacts[0].kind must be esModule, json, or anchor",
    mutate(record) {
      record.artifacts.find((artifact) => artifact.artifactPath === "closure-evidence.json")!.kind =
        "text";
    },
  },
  {
    name: "unclosed literal module reference",
    message: "not closed over the captured artifact inventory: ./shared.mjs",
    mutate(record) {
      record.artifacts.find(
        (artifact) => artifact.artifactPath === "entry.mjs",
      )!.imports[0]!.artifactPath = "missing.mjs";
    },
  },
  {
    name: "unsupported external reference",
    message: "names an unsupported Workerd external",
    mutate(record) {
      record.artifacts
        .find((artifact) => artifact.artifactPath === "shared.mjs")!
        .imports.find((item) => item.kind === "external")!.specifier = "node:fs";
    },
  },
  {
    name: "wrong captured target",
    message: "Workerd output requires the exact module-worker binding",
    mutate(record) {
      record.productionTarget = resolveProductionTarget(declarations[1]).binding;
    },
  },
  {
    name: "entry differs from captured page",
    message: "entry does not match every captured server page",
    mutate(record) {
      record.entry.exportName = "other";
    },
  },
  {
    name: "different pinned cohort",
    message: "Workerd output cohort does not match the supported platform profile",
    mutate(record) {
      record.cohort.platformVersion = "1.0.0";
    },
  },
  {
    name: "JSON artifact declares imports",
    message: "Workerd output artifacts[1] JSON and anchor artifacts cannot declare imports",
    mutate(record) {
      record.artifacts
        .find((artifact) => artifact.artifactPath === "data.json")!
        .imports.push({
          kind: "external",
          specifier: "node:util/types",
        });
    },
  },
  {
    name: "noncanonical record encoding",
    message: "canonical UTF-8 JSON encoding",
    mutate() {},
    compact: true,
  },
];

test.each(workerdOutputMutations)(
  "completed Workerd reader rejects $name after the outer artifact digest is resealed",
  async ({ mutate, message, compact }) => {
    const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-workerd-output-invalid-"));

    try {
      const written = await targetedFixture(output, declarations[2], "empty", "old", true);

      await rewriteWorkerdOutput(output, written, mutate, compact);

      await expect(readCompletedBuildDirectory(output)).rejects.toThrow(message);
    } finally {
      await filesystem.rm(output, { recursive: true, force: true });
    }
  },
);

test("completed Workerd reader checks the bytes of JSON-kind module artifacts", async () => {
  const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-workerd-json-module-"));

  try {
    const written = await targetedFixture(output, declarations[2], "empty", "old", true);

    await writeServerArtifactAndReseal(output, written, "data.json", "not JSON\n");

    await expect(readCompletedBuildDirectory(output)).rejects.toThrow(
      "Workerd JSON module is not valid UTF-8 JSON: data.json",
    );
  } finally {
    await filesystem.rm(output, { recursive: true, force: true });
  }
});

test("completed Workerd reader requires the reserved record in its outer server inventory", async () => {
  const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-workerd-output-required-"));

  try {
    const written = await targetedFixture(output, declarations[2], "empty", "old", true);

    if (written.workerdOutputSource === undefined)
      throw new Error("Expected the Workerd fixture to write its output record");

    expect(
      await filesystem.readFile(
        join(output, written.serverDirectory, "workerd-output.json"),
        "utf8",
      ),
    ).toBe(written.workerdOutputSource);

    const completed = JSON.parse(
      await filesystem.readFile(written.recordPath, "utf8"),
    ) as MutableCompletedRecord;

    if (!completed.hosting) throw new Error("Expected an outer V3 server hosting record");

    completed.hosting.serverArtifacts = completed.hosting.serverArtifacts.filter(
      (artifact) => artifact.path !== "workerd-output.json",
    );
    await filesystem.writeFile(written.recordPath, JSON.stringify(completed, null, 2) + "\n");

    await expect(readCompletedBuildDirectory(output)).rejects.toThrow(
      "Workerd server artifact is missing: workerd-output.json",
    );
  } finally {
    await filesystem.rm(output, { recursive: true, force: true });
  }
});

async function readInProcessBrowserBuild(root: string) {
  const capture = await readTargetedBuild(root);

  if (
    !isInProcessTargetedCapture(capture) ||
    capture.control.kind !== "browser" ||
    "serverFiles" in capture.inventory
  )
    throw new Error("Expected an in-process browser capture");

  return capture;
}

async function writeTargetedRouting(
  written: Awaited<ReturnType<typeof targetedFixture>>,
  policy: unknown,
): Promise<void> {
  const routing = JSON.stringify(policy, null, 2) + "\n";
  const record = JSON.parse(written.source);

  record.hosting.assets.push({
    path: "/assets/static-routing.json",
    sha256: digest(routing),
    contentType: "application/json",
  });

  await filesystem.writeFile(join(written.assetsRoot, "static-routing.json"), routing);
  await filesystem.writeFile(written.recordPath, JSON.stringify(record, null, 2) + "\n");
}

function browserRouting(publicFiles: string[] = []) {
  return {
    version: 1,
    kind: "browser-static-routing",
    mountURL: "/dashboard",
    pages: [{ id: "", pattern: "/", segments: [] }],
    publicFiles,
    outcomes: { page: 200, missingPage: 404, missingManaged: 404 },
  };
}

async function withBrowserResponses(
  resource: Awaited<ReturnType<typeof createTargetedHost>>,
  run: (handle: (request: Request) => Response | undefined, mountPath: string) => Promise<void>,
): Promise<void> {
  const failures: unknown[] = [];
  const responses: Response[] = [];

  try {
    if (resource.kind !== "browser") throw new Error("Expected the browser host");

    await run((request) => {
      const response = resource.host.handle(request);

      if (response?.body) responses.push(response);

      return response;
    }, resource.host.mount.pathname);
  } catch (error) {
    failures.push(error);
  } finally {
    for (const response of responses) {
      if (response.bodyUsed) continue;

      try {
        await response.body?.cancel();
      } catch (error) {
        if (!failures.includes(error)) failures.push(error);
      }
    }

    try {
      await resource.close();
    } catch (error) {
      failures.push(error);
    }
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1)
    throw new AggregateError(failures, "Browser host assertions and cleanup failed", {
      cause: failures[0],
    });
}

test("captured literal pages preserve matcher identity, decoding and precedence", () => {
  const docs = [
    { kind: "static", value: "docs" },
    { kind: "static", value: "item" },
  ];
  const pages = [
    { id: "later", pattern: "/docs/item", segments: docs },
    { id: "first", pattern: "/docs/item", segments: docs },
    { id: "", pattern: "/", segments: [] },
  ];
  const policy = snapshotBrowserStaticRouting({ ...browserRouting(), pages });
  const classify = (path: string, routing = policy) =>
    classifyBrowserStaticPath(routing, new URL(`https://example.test/dashboard${path}`));
  const page = { kind: "page", routeId: "first", status: 200 } as const;
  const missing = { kind: "missing-page", status: 404 } as const;

  expect(classify("/")).toStrictEqual({ kind: "page", routeId: "", status: 200 });
  expect(classify("/docs/item?view=full")).toStrictEqual(page);
  expect(classify("/docs/item/")).toStrictEqual(page);
  expect(classify("/docs/%69tem")).toStrictEqual(page);
  expect(classify("/docs/Item")).toStrictEqual(missing);
  expect(classify("/docs/item//")).toStrictEqual(missing);
  expect(classify("/docs%2Fitem")).toStrictEqual(missing);
  expect(classify("/docs/%")).toStrictEqual(missing);

  const mixed = snapshotBrowserStaticRouting({
    ...browserRouting(),
    pages: [
      ...pages,
      {
        id: "optional",
        pattern: "/docs/item/:part?",
        segments: [...docs, { kind: "optional", value: "part" }],
      },
    ],
  });

  expect(classify("/docs/item", mixed)).toStrictEqual({ ...page, routeId: "optional" });

  const slash = snapshotBrowserStaticRouting({
    ...browserRouting(),
    pages: [
      { id: "slash", pattern: "/docs%2Fitem", segments: [{ kind: "static", value: "docs/item" }] },
    ],
  });

  expect(classify("/docs/item", slash)).toStrictEqual(missing);
  expect(classify("/docs%2Fitem", slash)).toStrictEqual({ ...page, routeId: "slash" });
});

test("a targeted browser capture serves its recorded route and drains on close", async () => {
  const root = await filesystem.mkdtemp(join(tmpdir(), "hesperia-targeted-host-"));

  try {
    const written = await targetedFixture(root, declarations[0], "binary");

    await writeTargetedRouting(written, browserRouting(["/raw/caf%C3%A9%20%23%25.bin"]));

    const resource = await createTargetedHost(await readInProcessBrowserBuild(root));

    await withBrowserResponses(resource, async (handle) => {
      const publicResponse = handle(
        new Request("http://localhost/dashboard/raw/caf%C3%A9%20%23%25.bin"),
      );

      expect(publicResponse?.status).toBe(200);
      expect(new Uint8Array(await publicResponse!.arrayBuffer())).toEqual(written.binary);

      const missing = handle(
        new Request("http://localhost/dashboard/missing", { headers: { accept: "text/html" } }),
      );

      expect(missing?.status).toBe(404);
      await missing!.body!.cancel();
      expect(handle(new Request("http://localhost/outside"))).toBeUndefined();
      expect(handle(new Request("http://localhost/dashboard", { method: "POST" }))).toBeUndefined();

      const missingAsset = handle(
        new Request("http://localhost/dashboard/_hesperia/assets/missing.js"),
      );

      expect(missingAsset?.status).toBe(404);

      const response = handle(
        new Request("http://localhost/dashboard", { headers: { accept: "text/html" } }),
      );

      expect(response?.status).toBe(200);
      expect(response?.body).not.toBeNull();

      let closed = false;
      const closing = resource.close();

      void closing.then(
        () => {
          closed = true;
        },
        () => {
          closed = true;
        },
      );

      expect(() => handle(new Request("http://localhost/dashboard"))).toThrow("closed");

      await Promise.resolve();
      expect(closed).toBe(false);
      await response!.body!.cancel();
      await closing;
      expect(closed).toBe(true);
    });
  } finally {
    await filesystem.rm(root, { recursive: true, force: true });
  }
});

test("V4 deployment readback preserves old bindings and validates recorded origins", async () => {
  const root = await filesystem.mkdtemp(join(tmpdir(), "hesperia-targeted-origin-record-"));

  try {
    const written = await targetedFixture(root);

    await writeTargetedRouting(written, browserRouting());
    const captured = await readInProcessBrowserBuild(root);
    const oldDeployment = resolveCapturedDeployment(captured.inventory);
    const assetDirectory = written.record.assetDirectory;
    const writeRecord = async (deployment: typeof oldDeployment, deploymentOrigin?: unknown) => {
      await filesystem.writeFile(
        written.recordPath,
        JSON.stringify(
          {
            version: 4,
            control: captured.control,
            deployment,
            ...(deploymentOrigin === undefined ? {} : { deploymentOrigin }),
            assetDirectory,
          },
          null,
          2,
        ) + "\n",
      );
    };

    await writeRecord(oldDeployment);
    const old = await readInProcessBrowserBuild(root);

    if (!("deployment" in old)) throw new Error("Expected V4 deployment");

    expect(old.deployment).toEqual(oldDeployment);
    expect(old.deployment.version).toBe(1);

    const selected = resolveCapturedDeployment(captured.inventory, {
      generatedAssets: { baseURL: "https://static.example.test/deploy/" },
      applicationOrigin: "https://example.test",
    });

    const deploymentOrigin = { mount: "configuration", generatedAssetRoot: "explicit" };

    await writeRecord(selected, deploymentOrigin);
    const restored = await readInProcessBrowserBuild(root);

    if (!("deployment" in restored)) throw new Error("Expected V4 deployment");

    expect(restored.deployment).toEqual(selected);
    expect(restored.deployment.version).toBe(2);
    const moved = resolveCapturedDeployment(
      restored.inventory,
      { mountURL: "/preview" },
      restored.deployment,
    );

    expect(moved.version).toBe(2);
    if (moved.version !== 2) throw new Error("Expected selected origin");
    expect(moved.applicationOrigin).toBe("https://example.test");
    expect(moved.generatedAssets).toEqual(restored.deployment.generatedAssets);

    await writeRecord(selected, { ...deploymentOrigin, generatedAssetRoot: "default" });
    await expect(readTargetedBuild(root)).rejects.toThrow(
      "default generated asset root does not match deployment mount",
    );

    await writeRecord(moved, deploymentOrigin);
    await expect(readTargetedBuild(root)).rejects.toThrow(
      "configuration mount origin does not match captured control",
    );

    const explicitMountWithDefaultRoot = { mount: "explicit", generatedAssetRoot: "default" };

    await writeRecord(moved, explicitMountWithDefaultRoot);
    await expect(readTargetedBuild(root)).rejects.toThrow(
      "default generated asset root does not match deployment mount",
    );

    const movedDefault = resolveCapturedDeployment(captured.inventory, {
      mountURL: "/preview",
      generatedAssets: { moduleCredentials: "use-credentials" },
    });

    await writeRecord(movedDefault, explicitMountWithDefaultRoot);
    const restoredDefault = await readInProcessBrowserBuild(root);

    if (!("deployment" in restoredDefault)) throw new Error("Expected V4 deployment");

    expect(restoredDefault.deployment).toEqual(movedDefault);
  } finally {
    await filesystem.rm(root, { recursive: true, force: true });
  }
});

test("a targeted host rejects a generated startup on its checked page destination", async () => {
  const root = await filesystem.mkdtemp(join(tmpdir(), "hesperia-targeted-route-collision-"));

  try {
    const written = await targetedFixture(root);
    const routing = {
      ...browserRouting(),
      pages: [
        {
          id: "assets/startup.js",
          pattern: "/assets/startup.js",
          segments: [
            { kind: "static", value: "assets" },
            { kind: "static", value: "startup.js" },
          ],
        },
      ],
    };

    await writeTargetedRouting(written, routing);
    const captured = await readInProcessBrowserBuild(root);

    await expect(
      createTargetedHost(captured, {
        generatedAssets: { baseURL: "/dashboard/assets/" },
      }),
    ).rejects.toThrow("collides");

    const resource = await createTargetedHost(captured, {
      generatedAssets: { baseURL: "https://static.example.test/dashboard/assets/" },
      applicationOrigin: "http://localhost",
    });

    await withBrowserResponses(resource, async (handle) => {
      const page = handle(
        new Request("http://localhost/dashboard/assets/startup.js", {
          headers: { accept: "text/html" },
        }),
      );
      const generated = handle(
        new Request("https://static.example.test/dashboard/assets/startup.js"),
      );

      expect(page?.status).toBe(200);
      expect(await page?.text()).toContain(
        "https://static.example.test/dashboard/assets/startup.js",
      );
      expect(generated?.status).toBe(200);
      await generated?.text();
    });
  } finally {
    await filesystem.rm(root, { recursive: true, force: true });
  }
});

test.each(["/dashboard/", "http://localhost/dashboard/"])(
  "a targeted host serves a recorded page under an unowned generated path (%s)",
  async (baseURL) => {
    const root = await filesystem.mkdtemp(join(tmpdir(), "hesperia-targeted-prefix-"));

    try {
      const written = await targetedFixture(root);
      const routing = {
        ...browserRouting(),
        pages: [
          {
            id: "assets/page",
            pattern: "/assets/page",
            segments: [
              { kind: "static", value: "assets" },
              { kind: "static", value: "page" },
            ],
          },
        ],
      };

      await writeTargetedRouting(written, routing);

      const resource = await createTargetedHost(await readInProcessBrowserBuild(root), {
        generatedAssets: { baseURL },
      });

      await withBrowserResponses(resource, async (handle) => {
        const page = handle(
          new Request("http://localhost/dashboard/assets/page", {
            headers: { accept: "text/html" },
          }),
        );

        expect(page?.status).toBe(200);
        expect(await page?.text()).toContain(`${baseURL}startup.js`);
        expect(handle(new Request("http://localhost/dashboard/assets/missing.js"))?.status).toBe(
          404,
        );
        expect(handle(new Request("http://localhost/dashboard/assets/%2Fsecret.js"))?.status).toBe(
          404,
        );
        expect(
          handle(new Request("http://localhost/dashboard/assets/startup.mjs", { method: "POST" }))
            ?.status,
        ).toBe(405);
        expect(
          handle(new Request("http://localhost/dashboard/_hesperia/assets/missing.js"))?.status,
        ).toBe(404);
      });
    } finally {
      await filesystem.rm(root, { recursive: true, force: true });
    }
  },
);

test("a targeted browser host snapshots and serves an explicit preview mount", async () => {
  const root = await filesystem.mkdtemp(join(tmpdir(), "hesperia-targeted-preview-"));

  try {
    const written = await targetedFixture(root, declarations[0], "binary");

    await writeTargetedRouting(written, browserRouting(["/raw/caf%C3%A9%20%23%25.bin"]));

    const captured = await readInProcessBrowserBuild(root);
    const selection = { mountURL: "/preview/café/" };
    const pending = createTargetedHost(captured, selection);

    selection.mountURL = "/changed";

    const resource = await pending;

    await withBrowserResponses(resource, async (handle, mountPath) => {
      expect(mountPath).toBe("/preview/caf%C3%A9");

      const page = handle(
        new Request("http://localhost/preview/caf%C3%A9", { headers: { accept: "text/html" } }),
      );

      expect(page?.status).toBe(200);
      await page!.text();

      const publicFile = handle(
        new Request("http://localhost/preview/caf%C3%A9/raw/caf%C3%A9%20%23%25.bin"),
      );

      expect(publicFile?.status).toBe(200);
      expect(new Uint8Array(await publicFile!.arrayBuffer())).toEqual(written.binary);
      expect(handle(new Request("http://localhost/dashboard"))).toBeUndefined();
      expect(handle(new Request("http://localhost/changed"))).toBeUndefined();
    });
  } finally {
    await filesystem.rm(root, { recursive: true, force: true });
  }
});

test("a targeted browser host rejects invalid mount selections without invoking accessors", async () => {
  const root = await filesystem.mkdtemp(join(tmpdir(), "hesperia-targeted-selection-"));

  try {
    const written = await targetedFixture(root);

    await writeTargetedRouting(written, browserRouting());

    const captured = await readInProcessBrowserBuild(root);
    let accessed = false;
    const accessor = {
      get mountURL() {
        accessed = true;

        return "/preview";
      },
    };
    const unexpected = { mountURL: "/preview", other: true };

    await expect(createTargetedHost(captured, accessor)).rejects.toBeInstanceOf(TypeError);
    expect(accessed).toBe(false);
    await expect(createTargetedHost(captured, unexpected)).rejects.toBeInstanceOf(TypeError);
  } finally {
    await filesystem.rm(root, { recursive: true, force: true });
  }
});

test.each([
  { policy: { ...browserRouting(), mountURL: "/other" }, error: "mount does not match" },
  { policy: { ...browserRouting(), mountURL: "/dashboard/" }, error: "must already be canonical" },
  {
    policy: { ...browserRouting(), publicFiles: ["/unexpected"] },
    error: "public URLs do not match",
  },
  {
    policy: { ...browserRouting(), publicFiles: ["/same", "/same"] },
    error: "routing public URLs must be unique",
  },
  { policy: { ...browserRouting(), pages: [] }, error: "requires at least one captured page" },
  {
    policy: { ...browserRouting(), pages: [browserRouting().pages[0], browserRouting().pages[0]] },
    error: "routing page identities must be unique",
  },
  {
    policy: {
      ...browserRouting(),
      pages: [{ id: "broken", pattern: "/broken", segments: [{ kind: "unknown", value: "x" }] }],
    },
    error: "unsupported routing segment kind",
  },
  {
    policy: { ...browserRouting(), outcomes: { page: 201, missingPage: 404, missingManaged: 404 } },
    error: "unsupported browser/static HTTP outcomes",
  },
  { policy: { ...browserRouting(), extra: true }, error: "unexpected or missing fields" },
])("targeted host rejects a mismatched or malformed routing capture", async ({ policy, error }) => {
  const root = await filesystem.mkdtemp(join(tmpdir(), "hesperia-targeted-invalid-"));

  try {
    const written = await targetedFixture(root);

    await writeTargetedRouting(written, policy);
    await expect(createTargetedHost(await readInProcessBrowserBuild(root))).rejects.toThrow(error);
  } finally {
    await filesystem.rm(root, { recursive: true, force: true });
  }
});

test("targeted host refuses a capture without its routing policy", async () => {
  const root = await filesystem.mkdtemp(join(tmpdir(), "hesperia-targeted-no-routing-"));

  try {
    await targetedFixture(root);
    await expect(createTargetedHost(await readInProcessBrowserBuild(root))).rejects.toThrow(
      "missing its static routing asset",
    );
  } finally {
    await filesystem.rm(root, { recursive: true, force: true });
  }
});

test("readTargetedBuild retains coherent server pages and rejects crossed references", async () => {
  const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-targeted-server-pages-"));

  try {
    const written = await targetedFixture(output, declarations[1], "empty", "old", true);
    const record = JSON.parse(written.source);
    const first = record.hosting.serverPages[0];
    const resume = "export const resumed = true;\n";

    record.hosting.assets.push({
      path: "/assets/resume.mjs",
      sha256: digest(resume),
      contentType: "text/javascript",
    });
    record.hosting.serverPages.push({
      ...first,
      routeId: "details",
      serverEntry: { ...first.serverEntry },
      projection: { ...first.projection, activation: "hydrate" },
      resumeAsset: "/assets/resume.mjs",
    });

    await filesystem.writeFile(join(written.assetsRoot, "resume.mjs"), resume);
    await filesystem.writeFile(written.recordPath, JSON.stringify(record, null, 2) + "\n");

    const captured = await readTargetedBuild(output);

    if (captured.control.kind !== "server" || !("serverFiles" in captured.inventory))
      throw new Error("Expected the targeted server wrapper");

    expect(captured.control.hosting.serverPages).toEqual(record.hosting.serverPages);
    expect(await captured.inventory.files.get("/assets/resume.mjs")!.text()).toBe(resume);
    expect(await captured.inventory.serverFiles.get("entry.mjs")!.text()).toBe(written.startup);
    expect(Object.hasOwn(globalThis, "q2ReaderEntryEvaluated")).toBe(false);

    const crossedEntry = structuredClone(record);

    crossedEntry.hosting.serverPages[1].serverEntry.exportName = "otherEntry";
    const missingResume = structuredClone(record);

    missingResume.hosting.serverPages[1].resumeAsset = "/assets/missing-resume.mjs";

    for (const [invalid, message] of [
      [crossedEntry, "server pages must share one build identity and dispatcher entry"],
      [missingResume, "resumeAsset is missing from the managed inventory"],
    ] as const) {
      await filesystem.writeFile(written.recordPath, JSON.stringify(invalid, null, 2) + "\n");

      await expect(readTargetedBuild(output)).rejects.toThrow(message);
    }
  } finally {
    await filesystem.rm(output, { recursive: true, force: true });
  }
});

test("readTargetedBuild rejects a server capture admitted by readServerBuild", async () => {
  const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-targeted-read-server-v2-"));

  try {
    const written = await targetedFixture(output, declarations[1], "empty", "old", true);
    const targeted = await readTargetedBuild(output);

    if (
      !isInProcessTargetedCapture(targeted) ||
      targeted.control.kind !== "server" ||
      !("serverFiles" in targeted.inventory)
    )
      throw new Error("Expected the targeted server wrapper");

    const serverHosting = targeted.inventory.hosting;

    if (!hasProductionMode(serverHosting)) throw new Error("Expected production hosting inventory");

    expect(targeted.control.hosting).toBe(serverHosting);
    expect(await targeted.inventory.serverFiles.get("entry.mjs")!.text()).toBe(written.startup);

    const restored = JSON.stringify({ modules: ["first", "second"] }) + "\n";

    await filesystem.writeFile(
      join(output, written.serverDirectory, "closure-evidence.v1.json.br"),
      brotliCompressSync(restored),
    );

    const serverRecord = {
      version: 2,
      hosting: {
        ...serverHosting,
        serverArtifacts: [
          ...serverHosting.serverArtifacts,
          { path: "closure-evidence.json", sha256: digest(restored) },
        ],
      },
      assetDirectory: written.record.assetDirectory,
      publicDirectory: written.record.publicDirectory,
      serverDirectory: written.record.serverDirectory,
    };

    await filesystem.writeFile(written.recordPath, JSON.stringify(serverRecord));

    const captured = await readServerBuild(output);

    expect(captured.hosting.version).toBe(3);
    expect(await captured.serverFiles.get("entry.mjs")!.text()).toBe(written.startup);
    expect(await captured.serverFiles.get("closure-evidence.json")!.text()).toBe(restored);
    await expect(readTargetedBuild(output)).rejects.toThrow(
      "outer version 3 or 4 targeted capture",
    );
  } finally {
    await filesystem.rm(output, { recursive: true, force: true });
  }
});

test.each([...managedReaderCases])(
  "supplied outer V$outerVersion hosting V$hostingVersion record reads managed bytes before any archive exists",
  async ({ outerVersion, hostingVersion }) => {
    const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-managed-record-"));

    try {
      const written = await targetedFixture(
        output,
        hostingVersion === 3 ? declarations[1] : declarations[0],
        hostingVersion === 1 ? "absent" : "binary",
        "old",
        hostingVersion === 3,
        outerVersion,
      );

      await filesystem.rm(written.recordPath);

      if (hostingVersion !== 1)
        await filesystem.rm(join(output, written.publicDirectory), { recursive: true });

      if (hostingVersion === 3)
        await filesystem.rm(join(output, written.serverDirectory), { recursive: true });

      const { captureId, inventory } = await readManagedBuildRecord(output, written.source);

      expect(captureId).toBe("55555555-5555-5555-5555-555555555555");
      expect(inventory.hosting.version).toBe(1);
      expect(inventory.hosting.standaloneMountURL).toBe("/dashboard");
      expect([...inventory.files.keys()]).toStrictEqual([
        "/assets/startup.mjs",
        "/assets/data.bin",
      ]);
      expect(new Uint8Array(await inventory.files.get("/assets/data.bin")!.arrayBuffer())).toEqual(
        written.binary,
      );
      expect("control" in inventory).toBe(false);
      expect("publicFiles" in inventory).toBe(false);
      expect("serverFiles" in inventory).toBe(false);
      expect(Object.hasOwn(globalThis, "q2ReaderEntryEvaluated")).toBe(false);
      expect(Object.hasOwn(inventory, "deployment")).toBe(false);

      await filesystem.writeFile(join(written.assetsRoot, "data.bin"), "changed managed bytes");

      await expect(readManagedBuildRecord(output, written.source)).rejects.toThrow(
        "digest mismatch",
      );
      expect(new Uint8Array(await inventory.files.get("/assets/data.bin")!.arrayBuffer())).toEqual(
        written.binary,
      );
    } finally {
      await filesystem.rm(output, { recursive: true, force: true });
    }
  },
);

test("supplied managed records require a canonical capture ID before reading assets", async () => {
  const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-managed-record-id-"));

  try {
    const written = await targetedFixture(output);
    const record = { ...written.record, assetDirectory: `.captures/${"a".repeat(36)}/assets` };

    await expect(
      readManagedBuildRecord(output, JSON.stringify(record, null, 2) + "\n"),
    ).rejects.toThrow("canonical UUID");
  } finally {
    await filesystem.rm(output, { recursive: true, force: true });
  }
});

test("supplied and retained managed readers reject malformed outer-V4 deployment records", async () => {
  const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-managed-v4-malformed-"));

  try {
    const written = await targetedFixture(output, declarations[1]!, "binary", "old", true, 4);
    const archivePath = join(output, ".captures", written.captureId, "hesperia-build.json");

    await filesystem.copyFile(written.recordPath, archivePath);
    await filesystem.rm(written.recordPath);

    const malformed = [
      {
        record: {
          ...written.record,
          deployment: { ...managedDeployment, unexpected: true },
        },
        message: "unknown or missing fields",
      },
      {
        record: {
          ...written.record,
          deployment: { ...managedDeployment, mountPathname: "/release/" },
        },
        message: "mountPathname must already be canonical",
      },
      {
        record: {
          ...written.record,
          deployment: {
            ...managedDeployment,
            generatedAssets: {
              ...managedDeployment.generatedAssets,
              root: { kind: "url", href: "ftp://assets.example.test/generated/" },
            },
          },
        },
        message: "resolved runtime binding",
      },
      {
        record: {
          ...written.record,
          deployment: {
            ...managedDeployment,
            generatedAssets: {
              ...managedDeployment.generatedAssets,
              credentials: "same-origin",
            },
          },
        },
        message: "resolved runtime binding",
      },
      {
        record: {
          ...written.record,
          publicDirectory: ".captures/88888888-8888-4888-8888-888888888888/public",
        },
        message: "share one capture",
      },
      {
        record: {
          ...written.record,
          serverDirectory: ".captures/88888888-8888-4888-8888-888888888888/server",
        },
        message: "share one capture",
      },
    ] as const;

    for (const item of malformed) {
      const source = JSON.stringify(item.record, null, 2) + "\n";

      await expect(readManagedBuildRecord(output, source)).rejects.toThrow(item.message);

      await filesystem.writeFile(archivePath, source);

      await expect(readRetainedManagedBuild(output, written.captureId)).rejects.toThrow(
        item.message,
      );
    }

    const reorderedRecord = {
      version: written.record.version,
      deployment: written.record.deployment,
      control: written.record.control,
      assetDirectory: written.record.assetDirectory,
      publicDirectory: written.record.publicDirectory,
      serverDirectory: written.record.serverDirectory,
    };
    const reorderedSource = JSON.stringify(reorderedRecord, null, 2) + "\n";

    await expect(readManagedBuildRecord(output, reorderedSource)).rejects.toThrow("canonical JSON");

    await filesystem.writeFile(archivePath, reorderedSource);

    await expect(readRetainedManagedBuild(output, written.captureId)).rejects.toThrow(
      "canonical JSON",
    );

    const otherCaptureId = "99999999-9999-4999-8999-999999999999";
    const wrongCapture = {
      ...written.record,
      assetDirectory: `.captures/${otherCaptureId}/assets`,
      publicDirectory: `.captures/${otherCaptureId}/public`,
      serverDirectory: `.captures/${otherCaptureId}/server`,
    };

    await filesystem.writeFile(archivePath, JSON.stringify(wrongCapture, null, 2) + "\n");

    await expect(readRetainedManagedBuild(output, written.captureId)).rejects.toThrow(
      "name its own capture",
    );

    await filesystem.writeFile(archivePath, written.source);
    await filesystem.writeFile(join(written.assetsRoot, "data.bin"), "damaged retained bytes");

    await expect(readRetainedManagedBuild(output, written.captureId)).rejects.toThrow(
      "digest mismatch",
    );
  } finally {
    await filesystem.rm(output, { recursive: true, force: true });
  }
});

test.each([...managedReaderCases])(
  "retained outer V$outerVersion hosting V$hostingVersion reads archived managed bytes after publication and relocation",
  async ({ outerVersion, hostingVersion }) => {
    const root = await filesystem.mkdtemp(join(tmpdir(), "hesperia-retained-managed-"));
    const output = join(root, "build");
    const relocated = join(root, "relocated");

    try {
      const old = await targetedFixture(
        output,
        hostingVersion === 3 ? declarations[1] : declarations[0],
        hostingVersion === 1 ? "absent" : "binary",
        "old",
        hostingVersion === 3,
        outerVersion,
      );

      await readCompletedBuildDirectory(output);
      await filesystem.copyFile(
        old.recordPath,
        join(output, ".captures", old.captureId, "hesperia-build.json"),
      );
      await targetedFixture(output, declarations[0], "absent", "new");

      if (hostingVersion !== 1)
        await filesystem.rm(join(output, old.publicDirectory), { recursive: true });

      if (hostingVersion === 3)
        await filesystem.rm(join(output, old.serverDirectory), { recursive: true });

      await filesystem.rename(output, relocated);
      await filesystem.writeFile(join(relocated, "hesperia-build.json"), "invalid current pointer");

      const retained = await readRetainedManagedBuild(relocated, old.captureId);

      expect(retained.hosting.version).toBe(1);
      expect(retained.hosting.standaloneMountURL).toBe("/dashboard");
      expect([...retained.files.keys()]).toStrictEqual(["/assets/startup.mjs", "/assets/data.bin"]);
      expect(await retained.files.get("/assets/startup.mjs")!.text()).toBe(old.startup);
      expect(retained.files.get("/assets/data.bin")!.type).toBe("application/octet-stream");
      expect(new Uint8Array(await retained.files.get("/assets/data.bin")!.arrayBuffer())).toEqual(
        old.binary,
      );
      expect("control" in retained).toBe(false);
      expect("publicFiles" in retained).toBe(false);
      expect("serverFiles" in retained).toBe(false);
      expect(Object.hasOwn(globalThis, "q2ReaderEntryEvaluated")).toBe(false);
      expect(Object.hasOwn(retained, "deployment")).toBe(false);
    } finally {
      await filesystem.rm(root, { recursive: true, force: true });
    }
  },
);

test("retained managed reads reject invalid archives and damaged bytes", async () => {
  const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-retained-invalid-"));

  try {
    const old = await targetedFixture(output);
    const archivePath = join(output, ".captures", old.captureId, "hesperia-build.json");

    await filesystem.copyFile(old.recordPath, archivePath);

    const current = await targetedFixture(output, declarations[0], "absent", "new");

    await filesystem.rm(current.assetsRoot, { recursive: true });

    for (const captureId of ["../outside", "a".repeat(36), "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA"])
      await expect(readRetainedManagedBuild(output, captureId)).rejects.toThrow("canonical UUID");

    const malformed = [
      { record: { ...old.record, version: 1 }, message: "outer version 3" },
      { record: { ...old.record, extra: true }, message: "unexpected fields" },
      {
        record: { ...old.record, assetDirectory: current.record.assetDirectory },
        message: "name its own capture",
      },
      {
        record: {
          ...old.record,
          productionTarget: {
            ...old.control.productionTarget,
            descriptorIdentity: "hesperia.target/node-fetch/1",
          },
        },
        message: "descriptor does not match",
      },
    ];

    for (const { record, message } of malformed) {
      await filesystem.writeFile(archivePath, JSON.stringify(record, null, 2) + "\n");

      await expect(readRetainedManagedBuild(output, old.captureId)).rejects.toThrow(message);
    }

    for (const source of [
      old.source.trimEnd(),
      old.source.replace('"version": 3,', '"version": 3,\n  "version": 3,'),
    ]) {
      await filesystem.writeFile(archivePath, source);

      await expect(readRetainedManagedBuild(output, old.captureId)).rejects.toThrow(
        "canonical JSON",
      );
    }

    await filesystem.writeFile(archivePath, old.source);
    await filesystem.writeFile(join(old.assetsRoot, "data.bin"), "damaged retained bytes");

    await expect(readRetainedManagedBuild(output, old.captureId)).rejects.toThrow(
      "digest mismatch",
    );

    await filesystem.rm(join(old.assetsRoot, "data.bin"));

    await expect(readRetainedManagedBuild(output, old.captureId)).rejects.toThrow(
      "asset is missing",
    );

    await filesystem.rm(archivePath);

    await expect(readRetainedManagedBuild(output, old.captureId)).rejects.toThrow("No completed");

    await filesystem.mkdir(archivePath);

    await expect(readRetainedManagedBuild(output, old.captureId)).rejects.toThrow("regular file");
  } finally {
    await filesystem.rm(output, { recursive: true, force: true });
  }
});

test.each([
  { outerVersion: 3, linkedDirectory: "capture" },
  { outerVersion: 3, linkedDirectory: "assets" },
  { outerVersion: 4, linkedDirectory: "capture" },
  { outerVersion: 4, linkedDirectory: "assets" },
] as const)(
  "retained outer V$outerVersion managed reads reject a linked $linkedDirectory directory",
  async ({ outerVersion, linkedDirectory }) => {
    const root = await filesystem.mkdtemp(join(tmpdir(), "hesperia-retained-link-"));
    const output = join(root, "build");
    const outside = join(root, "outside");
    let linkedPath: string | undefined;

    try {
      const written = await targetedFixture(
        output,
        declarations[0],
        "absent",
        "old",
        false,
        outerVersion,
      );
      const captureRoot = join(output, ".captures", written.captureId);

      await filesystem.copyFile(written.recordPath, join(captureRoot, "hesperia-build.json"));

      const directory = linkedDirectory === "capture" ? captureRoot : written.assetsRoot;

      await filesystem.rename(directory, outside);
      await filesystem.symlink(
        outside,
        directory,
        process.platform === "win32" ? "junction" : "dir",
      );

      linkedPath = directory;

      await expect(readRetainedManagedBuild(output, written.captureId)).rejects.toThrow(
        "real directory",
      );
    } finally {
      if (linkedPath) await filesystem.unlink(linkedPath);

      await filesystem.rm(root, { recursive: true, force: true });
    }
  },
);

test("readTargetedBuild rejects malformed selected records without dropping their target or directories", async () => {
  const root = await filesystem.mkdtemp(join(tmpdir(), "hesperia-targeted-record-"));

  try {
    const written = await targetedFixture(root);
    const malformed = [
      { ...written.record, version: 1 },
      { ...written.record, version: 4 },
      { ...written.record, kind: "unknown" },
      { ...written.record, extra: true },
      { ...written.record, publicDirectory: `.captures/${written.captureId}/public` },
      { ...written.record, serverDirectory: `.captures/${written.captureId}/server` },
      { ...written.record, assetDirectory: "../outside/assets" },
      {
        ...written.record,
        productionTarget: {
          ...written.control.productionTarget,
          descriptorIdentity: "hesperia.target/node-fetch/1",
        },
      },
    ];

    for (const record of malformed) {
      await filesystem.writeFile(written.recordPath, JSON.stringify(record, null, 2) + "\n");

      await expect(readTargetedBuild(root)).rejects.toBeInstanceOf(TypeError);
    }

    for (const source of [
      written.source.trimEnd(),
      written.source.replace('"version": 3,', '"version": 3,\n  "version": 3,'),
    ]) {
      await filesystem.writeFile(written.recordPath, source);

      await expect(readTargetedBuild(root)).rejects.toThrow("canonical JSON");
    }
  } finally {
    await filesystem.rm(root, { recursive: true, force: true });
  }
});

test("readTargetedBuild verifies disk bytes and rejects public directory links", async () => {
  const root = await filesystem.mkdtemp(join(tmpdir(), "hesperia-targeted-bytes-"));
  const output = join(root, "build");
  const outside = join(root, "outside");
  let linkedPath: string | undefined;

  try {
    const written = await targetedFixture(output, declarations[2]!, "binary");

    await filesystem.writeFile(
      written.recordPath,
      JSON.stringify(
        {
          ...written.record,
          publicDirectory: ".captures/99999999-9999-9999-9999-999999999999/public",
        },
        null,
        2,
      ) + "\n",
    );
    await expect(readTargetedBuild(output)).rejects.toThrow("share one capture");
    await filesystem.writeFile(written.recordPath, written.source);

    await filesystem.writeFile(join(written.assetsRoot, "data.bin"), "corrupt");
    await expect(readTargetedBuild(output)).rejects.toThrow("digest mismatch");
    await filesystem.writeFile(join(written.assetsRoot, "data.bin"), written.binary);

    const publicRoot = join(output, written.publicDirectory);
    const publicPath = join(publicRoot, "raw/café #%.bin");

    await filesystem.writeFile(publicPath, "corrupt public bytes");
    await expect(readTargetedBuild(output)).rejects.toThrow("public file digest mismatch");
    await filesystem.writeFile(publicPath, written.binary);
    await filesystem.rename(publicRoot, outside);
    await filesystem.symlink(
      outside,
      publicRoot,
      process.platform === "win32" ? "junction" : "dir",
    );
    linkedPath = publicRoot;

    await expect(readTargetedBuild(output)).rejects.toThrow("real directory");
  } finally {
    if (linkedPath) await filesystem.unlink(linkedPath);

    await filesystem.rm(root, { recursive: true, force: true });
  }
});

test("readTargetedBuild retries publication as one target, control and byte cohort", async () => {
  const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-targeted-retry-"));
  const old = await targetedFixture(output);
  const next = await targetedFixture(output, declarations[1]!, "empty", "new");

  await filesystem.writeFile(old.recordPath, old.source);

  const original = filesystem.readFile;
  let retired = false;
  const interception = spyOn(filesystem, "readFile").mockImplementation((async (
    ...arguments_: Parameters<typeof filesystem.readFile>
  ) => {
    const bytes = await original(...arguments_);

    if (!retired && String(arguments_[0]) === join(old.assetsRoot, "startup.mjs")) {
      retired = true;

      await filesystem.writeFile(old.recordPath, next.source);
      await filesystem.rm(join(output, ".captures", old.captureId), {
        recursive: true,
        force: true,
      });
    }

    return bytes;
  }) as typeof filesystem.readFile);

  try {
    const captured = await readTargetedBuild(output);

    if (!("control" in captured)) throw new Error("Expected the replacement targeted wrapper");

    expect(retired).toBe(true);
    expect(captured.control.productionTarget.declaration).toStrictEqual(declarations[1]);
    expect(await captured.inventory.files.get("/assets/startup.mjs")!.text()).toBe(next.startup);
    expect("publicFiles" in captured.inventory).toBe(true);
  } finally {
    interception.mockRestore();

    await filesystem.rm(output, { recursive: true, force: true });
  }
});

test("readBuild retries a capture removed during publication only when the record changes", async () => {
  const { output, write } = await fixture();
  const original = filesystem.readFile;
  let retired = false;
  const old = await write("old");
  const interception = spyOn(filesystem, "readFile").mockImplementation((async (
    ...arguments_: Parameters<typeof filesystem.readFile>
  ) => {
    const result = await original(...arguments_);

    if (!retired && String(arguments_[0]) === join(old, "@team", "main+a.js")) {
      retired = true;

      await write("new");

      await filesystem.rm(join(output, ".captures", "11111111-1111-1111-1111-111111111111"), {
        recursive: true,
        force: true,
      });
    }

    return result;
  }) as typeof filesystem.readFile);

  try {
    const captured = await readBuild(output);

    expect(retired).toBe(true);

    expect(await captured.files.get("/assets/lazy.js")!.text()).toBe("new");
  } finally {
    interception.mockRestore();

    await filesystem.rm(output, { recursive: true, force: true });
  }
});

test("readBuild bounds retries when publication keeps retiring captures", async () => {
  const { output, write } = await fixture();

  await write("old");

  const original = filesystem.readFile;
  let retirements = 0;
  const interception = spyOn(filesystem, "readFile").mockImplementation((async (
    ...arguments_: Parameters<typeof filesystem.readFile>
  ) => {
    const result = await original(...arguments_);
    const path = String(arguments_[0]);

    if (path.endsWith(join("@team", "main+a.js"))) {
      retirements++;
      const current = path.includes("11111111-1111") ? "old" : "new";

      await write(current === "old" ? "new" : "old");

      const retired = resolve(path, "..", "..", "..");

      expect(retired.startsWith(`${join(output, ".captures")}${sep}`)).toBe(true);

      await filesystem.rm(retired, { recursive: true, force: true });
    }

    return result;
  }) as typeof filesystem.readFile);

  try {
    await expect(readBuild(output)).rejects.toThrow("asset is missing");

    expect(retirements).toBe(3);
  } finally {
    interception.mockRestore();

    await filesystem.rm(output, { recursive: true, force: true });
  }
});

test("readBuild loads V2 public bytes from raw storage paths and rejects disk corruption", async () => {
  const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-read-public-build-"));

  try {
    const written = await writePublicBuild(output);
    const captured = await readBuild(output);

    expect(captured.hosting.version).toBe(2);

    if (!("publicFiles" in captured) || captured.hosting.version !== 2)
      throw new Error("Expected a V2 captured build");

    const publicFile = captured.publicFiles.get(written.urlPath);

    expect(publicFile).toBeInstanceOf(Blob);
    expect(publicFile?.type).toBe("text/plain; charset=utf-8");
    expect(await publicFile?.text()).toBe("captured public bytes");

    await filesystem.writeFile(written.publicFilePath, "changed on disk");

    await expect(readBuild(output)).rejects.toThrow("public file digest mismatch");

    expect(await publicFile?.text()).toBe("captured public bytes");

    await filesystem.rm(written.publicFilePath);

    await expect(readBuild(output)).rejects.toThrow("public file is missing");
  } finally {
    await filesystem.rm(output, { recursive: true, force: true });
  }
});

test("readBuild retains an explicitly persisted empty V2 public inventory", async () => {
  const { output, write } = await fixture();

  try {
    await write("old");

    const recordPath = join(output, "hesperia-build.json");
    const record = JSON.parse(await filesystem.readFile(recordPath, "utf8")) as {
      hosting: Record<string, unknown>;
      assetDirectory: string;
      publicDirectory?: string;
    };
    const captureId = "11111111-1111-1111-1111-111111111111";
    const publicDirectory = `.captures/${captureId}/public`;

    record.hosting.version = 2;
    record.hosting.publicFiles = [];
    record.publicDirectory = publicDirectory;

    await filesystem.mkdir(join(output, publicDirectory), { recursive: true });
    await filesystem.writeFile(recordPath, JSON.stringify(record));

    const captured = await readBuild(output);

    if (!("publicFiles" in captured))
      throw new Error("Expected readBuild to retain the V2 public file map");

    expect(captured.hosting.version).toBe(2);
    expect(captured.publicFiles).toBeInstanceOf(Map);
    expect(captured.publicFiles.size).toBe(0);
    expect(await captured.files.get("/assets/@team/main+a.js")!.text()).toBe("old");
  } finally {
    await filesystem.rm(output, { recursive: true, force: true });
  }
});

test("readBuild requires V2 public files to use the matching capture directory", async () => {
  const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-read-public-directory-"));

  try {
    await writePublicBuild(output);

    const recordPath = join(output, "hesperia-build.json");
    const record = JSON.parse(await filesystem.readFile(recordPath, "utf8")) as Record<
      string,
      unknown
    >;

    delete record.publicDirectory;
    await filesystem.writeFile(recordPath, JSON.stringify(record));

    await expect(readBuild(output)).rejects.toThrow("share the asset capture");

    record.publicDirectory = ".captures/44444444-4444-4444-4444-444444444444/public";
    await filesystem.writeFile(recordPath, JSON.stringify(record));

    await expect(readBuild(output)).rejects.toThrow("share the asset capture");
  } finally {
    await filesystem.rm(output, { recursive: true, force: true });
  }
});

test("readBuild rejects symlinks in a V2 public storage path", async () => {
  const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-read-public-link-"));
  const outside = await filesystem.mkdtemp(join(tmpdir(), "hesperia-public-target-"));

  try {
    const written = await writePublicBuild(output);
    const publicRoot = join(output, written.publicDirectory);
    const pagesPath = join(publicRoot, "pages");

    await filesystem.writeFile(join(outside, "café #%.txt"), "captured public bytes");
    await filesystem.rm(pagesPath, { recursive: true });
    await filesystem.symlink(outside, pagesPath, process.platform === "win32" ? "junction" : "dir");

    await expect(readBuild(output)).rejects.toThrow("symlinked public file path");
  } finally {
    await filesystem.rm(output, { recursive: true, force: true });
    await filesystem.rm(outside, { recursive: true, force: true });
  }
});

test("readTargetedBuild reads a canonical V4 deployment and verifies its captured directories", async () => {
  const output = await filesystem.mkdtemp(join(tmpdir(), "hesperia-targeted-deployment-v4-"));
  const captureId = "77777777-7777-4777-8777-777777777777";
  const assetDirectory = `.captures/${captureId}/assets`;
  const publicDirectory = `.captures/${captureId}/public`;
  const serverDirectory = `.captures/${captureId}/server`;
  const startupBytes = "export const startup = true;";
  const managedBytes = new Uint8Array([0, 255, 128, 13, 10]);
  const publicBytes = new Uint8Array([9, 0, 255, 42]);
  const entryBytes = "export const entry = { buildIdentity: 'v4-capture' };";
  const deployment = {
    version: 1,
    mountPathname: "/dashboard",
    generatedAssets: {
      root: { kind: "url", href: "https://assets.example.test/generated/" },
      moduleCredentials: "use-credentials",
      credentials: "include",
    },
  } as const;
  const control = {
    version: 3,
    kind: "server",
    productionTarget: {
      version: 1,
      declaration: { version: 1, runtime: "node", profile: "fetch" },
      descriptorIdentity: "hesperia.target/node-fetch/1",
      descriptorRevision: 1,
    },
    hosting: {
      version: 3,
      mode: "production",
      standaloneMountURL: "/dashboard",
      startupAsset: "/assets/startup.mjs",
      assets: [
        {
          path: "/assets/startup.mjs",
          sha256: digest(startupBytes),
          contentType: "text/javascript",
        },
        {
          path: "/assets/data.bin",
          sha256: digest(managedBytes),
          contentType: "application/octet-stream",
        },
      ],
      publicFiles: [
        {
          relativePath: "docs/info.txt",
          urlPath: "/docs/info.txt",
          sha256: digest(publicBytes),
          contentType: "application/octet-stream",
        },
      ],
      serverPages: [
        {
          version: 1,
          routeId: "dashboard",
          buildIdentity: "v4-capture",
          format: "document",
          serverEntry: { path: "entry.mjs", exportName: "entry" },
          projection: {
            producer: "ssr",
            activation: "none",
            delivery: "complete",
            hydrationMismatch: "fatal",
          },
        },
      ],
      serverArtifacts: [{ path: "entry.mjs", sha256: digest(entryBytes) }],
    },
  } as const;
  const record = {
    version: 4,
    control,
    deployment,
    assetDirectory,
    publicDirectory,
    serverDirectory,
  } as const;
  const recordPath = join(output, "hesperia-build.json");
  const canonicalRecord = JSON.stringify(record, null, 2) + "\n";
  const assetsRoot = join(output, assetDirectory);
  const publicRoot = join(output, publicDirectory);
  const serverRoot = join(output, serverDirectory);

  try {
    await filesystem.mkdir(assetsRoot, { recursive: true });
    await filesystem.mkdir(join(publicRoot, "docs"), { recursive: true });
    await filesystem.mkdir(serverRoot, { recursive: true });
    await filesystem.writeFile(join(assetsRoot, "startup.mjs"), startupBytes);
    await filesystem.writeFile(join(assetsRoot, "data.bin"), managedBytes);
    await filesystem.writeFile(join(publicRoot, "docs", "info.txt"), publicBytes);
    await filesystem.writeFile(join(serverRoot, "entry.mjs"), entryBytes);
    await filesystem.writeFile(recordPath, canonicalRecord);

    const captured = await readTargetedBuild(output);

    if (
      !("deployment" in captured) ||
      captured.version !== 4 ||
      captured.control.kind !== "server" ||
      captured.inventory.hosting.version !== 3 ||
      !hasProductionMode(captured.inventory.hosting) ||
      !("publicFiles" in captured.inventory) ||
      !("serverFiles" in captured.inventory)
    )
      throw new Error("Expected the V4 server deployment capture");

    expect(captured.control.hosting).toBe(captured.inventory.hosting);
    expect(captured.inventory.hosting.serverPages[0]?.view).toBe("page");
    expect(captured.deployment.mountPathname).toBe("/dashboard");
    expect(captured.deployment.generatedAssets.root).toStrictEqual({
      kind: "url",
      href: "https://assets.example.test/generated/",
    });
    expect(captured.deployment.generatedAssets.moduleCredentials).toBe("use-credentials");
    expect(captured.deployment.generatedAssets.credentials).toBe("include");
    expect(await captured.inventory.files.get("/assets/startup.mjs")!.text()).toBe(startupBytes);
    expect(
      new Uint8Array(await captured.inventory.files.get("/assets/data.bin")!.arrayBuffer()),
    ).toEqual(managedBytes);
    expect(
      new Uint8Array(await captured.inventory.publicFiles.get("/docs/info.txt")!.arrayBuffer()),
    ).toEqual(publicBytes);
    expect(await captured.inventory.serverFiles.get("entry.mjs")!.text()).toBe(entryBytes);

    const markedRecord = {
      version: record.version,
      control: record.control,
      deployment: record.deployment,
      deploymentOrigin: { mount: "explicit", generatedAssetRoot: "explicit" },
      assetDirectory,
      publicDirectory,
      serverDirectory,
    };
    const [legacyPage] = control.hosting.serverPages;
    const { version, routeId, ...pageFields } = legacyPage;
    const currentMarkedRecord = {
      ...markedRecord,
      control: {
        ...control,
        hosting: {
          ...control.hosting,
          serverPages: [{ version, routeId, view: "page", ...pageFields }],
        },
      },
    };

    await filesystem.writeFile(recordPath, JSON.stringify(currentMarkedRecord, null, 2) + "\n");
    await expect(readTargetedBuild(output)).resolves.toMatchObject({
      control: { kind: "server", hosting: { serverPages: [{ view: "page" }] } },
    });
    await filesystem.writeFile(recordPath, JSON.stringify(markedRecord, null, 2) + "\n");
    await expect(readTargetedBuild(output)).rejects.toThrow("canonical JSON encoding");

    const malformedRecords = [
      {
        record: { ...record, extra: true },
        message: "unknown or missing fields",
      },
      {
        record: {
          version: record.version,
          control: record.control,
          deployment: record.deployment,
          assetDirectory: record.assetDirectory,
          serverDirectory: record.serverDirectory,
        },
        message: "unknown or missing fields",
      },
      {
        record: {
          version: record.version,
          control: record.control,
          deployment: record.deployment,
          assetDirectory: record.assetDirectory,
          publicDirectory: record.publicDirectory,
        },
        message: "unknown or missing fields",
      },
      {
        record: {
          ...record,
          publicDirectory: ".captures/88888888-8888-4888-8888-888888888888/public",
        },
        message: "share one capture",
      },
      {
        record: {
          ...record,
          serverDirectory: ".captures/88888888-8888-4888-8888-888888888888/server",
        },
        message: "share one capture",
      },
      {
        record: {
          ...record,
          deployment: { ...deployment, mountPathname: "/dashboard/" },
        },
        message: "mountPathname must already be canonical",
      },
      {
        record: {
          ...record,
          deployment: { ...deployment, unexpected: true },
        },
        message: "unknown or missing fields",
      },
      {
        record: {
          ...record,
          deployment: {
            ...deployment,
            generatedAssets: {
              ...deployment.generatedAssets,
              credentials: "same-origin",
            },
          },
        },
        message: "must be a resolved runtime binding",
      },
    ] as const;

    for (const item of malformedRecords) {
      await filesystem.writeFile(recordPath, JSON.stringify(item.record, null, 2) + "\n");

      await expect(readTargetedBuild(output)).rejects.toThrow(item.message);
    }

    const reorderedRecord = {
      version: record.version,
      deployment: record.deployment,
      control: record.control,
      assetDirectory: record.assetDirectory,
      publicDirectory: record.publicDirectory,
      serverDirectory: record.serverDirectory,
    };

    await filesystem.writeFile(recordPath, JSON.stringify(reorderedRecord, null, 2) + "\n");

    await expect(readTargetedBuild(output)).rejects.toThrow("canonical JSON encoding");

    await filesystem.writeFile(recordPath, canonicalRecord);
    await filesystem.writeFile(join(assetsRoot, "data.bin"), "corrupt managed bytes");

    await expect(readTargetedBuild(output)).rejects.toThrow("digest mismatch");

    await filesystem.writeFile(join(assetsRoot, "data.bin"), managedBytes);

    const detachedPublic = join(output, "detached-public");
    let publicMoved = false;
    let publicLinked = false;

    try {
      await filesystem.rename(publicRoot, detachedPublic);
      publicMoved = true;
      await filesystem.symlink(
        detachedPublic,
        publicRoot,
        process.platform === "win32" ? "junction" : "dir",
      );
      publicLinked = true;

      await expect(readTargetedBuild(output)).rejects.toThrow("real directory");
    } finally {
      if (publicLinked) await filesystem.unlink(publicRoot);

      if (publicMoved) await filesystem.rename(detachedPublic, publicRoot);
    }

    const nextCaptureId = "99999999-9999-4999-8999-999999999999";
    const nextAssetDirectory = `.captures/${nextCaptureId}/assets`;
    const nextPublicDirectory = `.captures/${nextCaptureId}/public`;
    const nextServerDirectory = `.captures/${nextCaptureId}/server`;
    const nextAssetsRoot = join(output, nextAssetDirectory);
    const nextPublicRoot = join(output, nextPublicDirectory);
    const nextServerRoot = join(output, nextServerDirectory);

    await filesystem.mkdir(nextAssetsRoot, { recursive: true });
    await filesystem.mkdir(join(nextPublicRoot, "docs"), { recursive: true });
    await filesystem.mkdir(nextServerRoot, { recursive: true });
    await filesystem.writeFile(join(nextAssetsRoot, "startup.mjs"), startupBytes);
    await filesystem.writeFile(join(nextAssetsRoot, "data.bin"), managedBytes);
    await filesystem.writeFile(join(nextPublicRoot, "docs", "info.txt"), publicBytes);
    await filesystem.writeFile(join(nextServerRoot, "entry.mjs"), entryBytes);

    const nextRecord = {
      version: record.version,
      control: record.control,
      deployment: record.deployment,
      assetDirectory: nextAssetDirectory,
      publicDirectory: nextPublicDirectory,
      serverDirectory: nextServerDirectory,
    };
    const nextSource = JSON.stringify(nextRecord, null, 2) + "\n";
    const originalReadFile = filesystem.readFile;
    let publicationRetired = false;
    const interception = spyOn(filesystem, "readFile").mockImplementation((async (
      ...arguments_: Parameters<typeof filesystem.readFile>
    ) => {
      const bytes = await originalReadFile(...arguments_);

      if (!publicationRetired && String(arguments_[0]) === join(assetsRoot, "startup.mjs")) {
        publicationRetired = true;
        await filesystem.writeFile(recordPath, nextSource);
        await filesystem.rm(join(output, ".captures", captureId), {
          recursive: true,
          force: true,
        });
      }

      return bytes;
    }) as typeof filesystem.readFile);

    try {
      const retried = await readTargetedBuild(output);

      if (
        !("deployment" in retried) ||
        retried.version !== 4 ||
        !("publicFiles" in retried.inventory) ||
        !("serverFiles" in retried.inventory)
      )
        throw new Error("Expected the replacement V4 deployment capture");

      expect(publicationRetired).toBe(true);
      expect(retried.deployment.mountPathname).toBe("/dashboard");
      expect(retried.control.productionTarget.declaration).toStrictEqual({
        version: 1,
        runtime: "node",
        profile: "fetch",
      });
      expect(
        new Uint8Array(await retried.inventory.files.get("/assets/data.bin")!.arrayBuffer()),
      ).toEqual(managedBytes);
      expect(
        new Uint8Array(await retried.inventory.publicFiles.get("/docs/info.txt")!.arrayBuffer()),
      ).toEqual(publicBytes);
      expect(await retried.inventory.serverFiles.get("entry.mjs")!.text()).toBe(entryBytes);
    } finally {
      interception.mockRestore();
    }
  } finally {
    await filesystem.rm(output, { recursive: true, force: true });
  }
});
