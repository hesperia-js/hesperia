import {
  previewArchive,
  previewIntegrity,
  previewLocator,
  verifyPreviewInstall,
} from "../../scripts/ci/aeolia-preview.ts";
import assert from "node:assert/strict";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { expect, test } from "bun:test";
import { archiveIntegrity } from "../../scripts/ci/release-candidate.ts";
import { readPinnedAeoliaVersion, writePackageManifest } from "./package-manifest.ts";
import { suppliedReleaseArchive } from "./release-candidate.ts";

const packageRoot = resolve(import.meta.dir, "../..");
const graphqlPackageRoot = resolve(packageRoot, "packages/graphql");
const hesperiaPackageRoot = resolve(packageRoot, "packages/hesperia");

type PackageManifest = {
  readonly name?: string;
  readonly version?: string;
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
};

type FixtureReady = {
  readonly type: "ready";
  readonly host: string;
  readonly port: number;
  readonly instanceId: string;
  readonly graphqlUrl: string;
  readonly graphqlWsUrl: string;
  readonly controlUrl: string;
};

type CommandFailure = Error & {
  readonly command: readonly string[];
  readonly stdout: string;
  readonly stderr: string;
  readonly status: number;
  readonly timedOut: boolean;
};

function isCommandFailure(error: unknown): error is CommandFailure {
  return (
    error instanceof Error &&
    "command" in error &&
    Array.isArray(error.command) &&
    "stdout" in error &&
    typeof error.stdout === "string" &&
    "stderr" in error &&
    typeof error.stderr === "string" &&
    "status" in error &&
    typeof error.status === "number" &&
    "timedOut" in error &&
    typeof error.timedOut === "boolean"
  );
}

type FixtureState = {
  readonly instanceId: string;
  readonly revision: number;
  readonly writes: readonly string[];
  readonly resolverCalls: { readonly state: number };
};

type FixtureProcess = {
  readonly child: ReturnType<typeof Bun.spawn>;
  readonly graphqlUrl: string;
  readonly graphqlWsUrl: string;
  readonly controlUrl: string;
  readonly instanceId: string;
  readonly readyLine: string;
  readonly stderr: Promise<string>;
};

type PairedOptimismReceipt = {
  readonly firstCallbackAgrees: boolean;
  readonly siblingRetired: boolean;
  readonly lateResultIgnored: boolean;
};

type CheckedOverlapReceipt = {
  readonly serverRevision: number;
  readonly latestRevision: number;
  readonly independentlyChecked: boolean;
};

type DocumentAssertionReceipt = {
  readonly condition: string;
  readonly factoryIdentity: boolean;
  readonly declarationCases: number;
  readonly rejectedDeclarations: number;
  readonly returnedDeclarations: number;
  readonly policyPrecedence: boolean;
  readonly policyPrecedenceCases: number;
  readonly documentGetterReads: {
    readonly query: number;
    readonly mutation: number;
    readonly subscription: number;
  };
  readonly rejectedGetterDeclarations: number;
  readonly returnedGetterDeclarations: number;
  readonly categoryFieldReads: number;
  readonly functionDocumentCalls: number;
  readonly objectFunctionCategoriesAccepted: boolean;
  readonly nativeDocumentRejected: boolean;
  readonly nativeDocumentErrorName: string;
  readonly nativeLinkCalls: number;
};

function isInside(parent: string, child: string): boolean {
  const path = relative(resolve(parent), resolve(child));

  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function exactVersion(manifest: PackageManifest, name: string): string {
  const version = manifest.devDependencies?.[name] ?? manifest.dependencies?.[name];

  if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version))
    throw new Error(`Expected an exact root dependency version for ${name}`);

  return version;
}

async function runCommand(
  command: readonly string[],
  cwd: string,
  timeoutMs = 30_000,
  env?: NodeJS.ProcessEnv,
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  const child = Bun.spawn([...command], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    ...(env ? { env } : {}),
  });
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, timeoutMs);
  const [status, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);

  clearTimeout(timeout);

  if (timedOut || status !== 0) {
    const failure = new Error(
      `${command.join(" ")} ${timedOut ? `timed out after ${timeoutMs} ms` : `failed (${status})`}\n${stdout}\n${stderr}`,
    ) as CommandFailure;

    Object.assign(failure, { command, stdout, stderr, status, timedOut });

    throw failure;
  }

  return { stdout, stderr };
}

function boundedTimeout(timeoutMs: number, deadlineAt: number): number {
  const remaining = deadlineAt - Date.now();

  if (remaining <= 0)
    throw new Error("GraphQL installed runtime test exceeded its 52-second work deadline");

  return Math.min(timeoutMs, remaining);
}

async function packPackage(
  workspace: string,
  directory: string,
  deadlineAt: number,
): Promise<string> {
  const supplied = await suppliedReleaseArchive(directory);

  if (supplied) return supplied;

  const before = new Set(await readdir(workspace));

  await runCommand(
    [process.execPath, "pm", "pack", "--destination", workspace, "--ignore-scripts", "--quiet"],
    directory,
    boundedTimeout(10_000, deadlineAt),
  );

  const names = (await readdir(workspace)).filter(
    (item) => item.endsWith(".tgz") && !before.has(item),
  );

  if (names.length !== 1)
    throw new Error(`Packing ${directory} produced ${names.length} new tarballs`);

  return join(workspace, names[0]!).replaceAll("\\", "/");
}

async function packedTextFile(
  archive: string,
  file:
    | "package.json"
    | "dist/index.js"
    | "dist/index.d.ts"
    | "dist/client.d.ts"
    | "dist/browser-build.d.ts",
  deadlineAt: number,
): Promise<string> {
  const result = await runCommand(
    ["tar", "-xOf", basename(archive), "package/" + file],
    dirname(archive),
    boundedTimeout(5_000, deadlineAt),
  );

  return result.stdout;
}

async function checkInstalledGraphQLTypes(
  application: string,
  archive: string,
  deadlineAt: number,
) {
  const source = join(application, "graphql-consumer.ts");
  const project = join(application, "tsconfig.consumer.json");

  await copyFile(join(import.meta.dir, "fixtures/graphql.ts"), source);
  await writeFile(
    project,
    JSON.stringify({
      compilerOptions: {
        target: "ESNext",
        lib: ["ESNext", "DOM"],
        module: "NodeNext",
        moduleResolution: "NodeNext",
        noEmit: true,
        strict: true,
        skipLibCheck: true,
        types: [],
      },
      files: ["graphql-consumer.ts"],
    }),
  );

  const tsc = join(packageRoot, "node_modules/typescript/bin/tsc");
  const checked = await runCommand(
    [process.execPath, tsc, "--project", project, "--listFiles"],
    application,
    boundedTimeout(15_000, deadlineAt),
  );
  const normalize = (path: string) => (process.platform === "win32" ? path.toLowerCase() : path);
  const files = checked.stdout
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => resolve(application, line));
  const loaded = new Set(files.map(normalize));
  const consumer = await realpath(source);

  assert.ok(
    loaded.has(normalize(source)) || loaded.has(normalize(consumer)),
    "TypeScript skipped the installed GraphQL consumer",
  );

  const modules = await realpath(join(application, "node_modules"));
  const declarations: Record<string, string> = {};

  for (const file of ["dist/index.d.ts", "dist/client.d.ts", "dist/browser-build.d.ts"] as const) {
    const installedPath = join(application, "node_modules/@hesperia/graphql", file);
    const path = await realpath(installedPath);

    assert.ok(
      isInside(modules, path) &&
        (loaded.has(normalize(installedPath)) || loaded.has(normalize(path))),
      "Missing installed declaration " + file,
    );
    const packed = await packedTextFile(archive, file, deadlineAt);
    const installed = await readFile(path);

    assert.ok(
      installed.equals(Buffer.from(packed)),
      "GraphQL declaration differs from archive " + file,
    );
    declarations[path] = archiveIntegrity(installed);
  }

  return { consumer, compiler: tsc, declarations };
}

async function suppliedNativeArchive(workspace: string, version: string) {
  const supplied = process.env.HESPERIA_GRAPHQL_AEOLIA_ARCHIVE;
  const integrityInput = process.env.HESPERIA_GRAPHQL_AEOLIA_ARCHIVE_INTEGRITY;
  const usePreview = supplied === undefined && integrityInput === undefined;
  const source = usePreview ? await previewArchive(packageRoot, version) : supplied;
  const expected = usePreview ? previewIntegrity : integrityInput;

  if (!source || !expected || !isAbsolute(source))
    throw new Error(
      "Supply both an absolute HESPERIA_GRAPHQL_AEOLIA_ARCHIVE and its HESPERIA_GRAPHQL_AEOLIA_ARCHIVE_INTEGRITY",
    );

  const bytes = await readFile(source);
  const integrity = archiveIntegrity(bytes);

  assert.equal(integrity, expected, "Supplied Aeolia archive integrity does not match");

  assert.equal(integrity, previewIntegrity, "GraphQL requires the reviewed Aeolia preview");

  const path = join(workspace, "aeolia-native.tgz").replaceAll("\\", "/");

  await writeFile(path, bytes);

  return { source, path, integrity };
}

async function readReadyLine(
  child: ReturnType<typeof Bun.spawn>,
  stderr: Promise<string>,
  timeoutMs: number,
): Promise<string> {
  const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let output = "";
  let cancelled = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      (async () => {
        while (true) {
          const chunk = await reader.read();

          if (chunk.done) {
            if (cancelled) throw new Error("Stopped reading fixture readiness output");

            const [status, errors] = await Promise.all([child.exited, stderr]);

            throw new Error(
              `Yoga fixture exited before readiness (${status})\n${output}\n${errors}`,
            );
          }

          output += decoder.decode(chunk.value, { stream: true });
          const newline = output.indexOf("\n");

          if (newline >= 0) return output.slice(0, newline);
        }
      })(),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(
          () =>
            reject(new Error(`Timed out waiting for Yoga fixture readiness after ${timeoutMs} ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);

    cancelled = true;
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function startFixture(nodePath: string, deadlineAt: number): Promise<FixtureProcess> {
  const fixturePath = resolve(packageRoot, "tests/data/fixtures/graphql-server.fixture.mjs");
  const child = Bun.spawn([nodePath, fixturePath], {
    cwd: packageRoot,
    stdout: "pipe",
    stderr: "pipe",
  });
  const stderr = new Response(child.stderr as ReadableStream<Uint8Array>).text();

  try {
    const readyLine = await readReadyLine(child, stderr, boundedTimeout(8_000, deadlineAt));
    let ready: FixtureReady;

    try {
      ready = JSON.parse(readyLine) as FixtureReady;
    } catch (error) {
      throw new Error(`Yoga fixture readiness was not JSON: ${readyLine}`, { cause: error });
    }

    if (
      ready.type !== "ready" ||
      ready.host !== "127.0.0.1" ||
      ready.port < 1 ||
      !ready.instanceId ||
      !ready.graphqlUrl ||
      !ready.graphqlWsUrl ||
      !ready.controlUrl
    )
      throw new Error(`Yoga fixture returned invalid readiness data: ${JSON.stringify(ready)}`);

    return {
      child,
      graphqlUrl: ready.graphqlUrl,
      graphqlWsUrl: ready.graphqlWsUrl,
      controlUrl: ready.controlUrl,
      instanceId: ready.instanceId,
      readyLine,
      stderr,
    };
  } catch (error) {
    child.kill();
    await child.exited;
    const errors = await stderr;
    const reason = error instanceof Error ? error.message : String(error);

    throw new Error(`Unable to start the Node Yoga fixture: ${reason}\n${errors}`, {
      cause: error,
    });
  }
}

async function stopFixture(fixture: FixtureProcess): Promise<string> {
  try {
    const response = await fetch(`${fixture.controlUrl}/shutdown`, {
      method: "POST",
      signal: AbortSignal.timeout(2_000),
    });

    await response.arrayBuffer();
  } catch {
    fixture.child.kill();
  }

  let timeout: ReturnType<typeof setTimeout> | undefined;
  const exited = await Promise.race([
    fixture.child.exited.then(() => true),
    new Promise<false>((resolveTimeout) => {
      timeout = setTimeout(() => resolveTimeout(false), 5_000);
    }),
  ]);

  if (timeout !== undefined) clearTimeout(timeout);

  if (!exited) {
    fixture.child.kill();
    await fixture.child.exited;
  }

  return fixture.stderr;
}

async function checkEvidenceDirectory(
  evidenceDirectory: string,
  checkoutRoot: string,
  workspaceRoot: string,
): Promise<string> {
  if (!isAbsolute(evidenceDirectory))
    throw new Error("HESPERIA_GRAPHQL_PACKAGE_EVIDENCE_DIR must be an absolute path");

  const path = resolve(evidenceDirectory);

  if (
    isInside(checkoutRoot, path) ||
    isInside(path, checkoutRoot) ||
    path === checkoutRoot ||
    isInside(workspaceRoot, path) ||
    path === workspaceRoot
  )
    throw new Error("GraphQL package evidence must be written outside the source checkout");

  await mkdir(path, { recursive: true });

  const evidenceRealPath = await realpath(path);

  if (
    isInside(checkoutRoot, evidenceRealPath) ||
    isInside(evidenceRealPath, checkoutRoot) ||
    evidenceRealPath === checkoutRoot ||
    isInside(workspaceRoot, evidenceRealPath) ||
    evidenceRealPath === workspaceRoot
  )
    throw new Error("GraphQL package evidence resolves inside a protected source or temp path");

  return evidenceRealPath;
}

test("an installed GraphQL archive executes its public Apollo adapter against the Node Yoga fixture", async () => {
  const nodeOverride = process.env.HESPERIA_GRAPHQL_NODE;

  if (nodeOverride !== undefined && !isAbsolute(nodeOverride))
    throw new Error(
      "HESPERIA_GRAPHQL_NODE must be an absolute Node 22.23.2 executable path when supplied",
    );

  const nodePath = nodeOverride ?? Bun.which("node");

  if (!nodePath)
    throw new Error(
      "Node 22.23.2 was not found on PATH; install it or set HESPERIA_GRAPHQL_NODE to its absolute executable path",
    );

  const tempRoot = await realpath(resolve(tmpdir()));
  const checkoutRoot = await realpath(packageRoot);

  if (
    isInside(checkoutRoot, tempRoot) ||
    isInside(tempRoot, checkoutRoot) ||
    tempRoot === checkoutRoot
  )
    throw new Error(`The system temp directory is not external to the checkout: ${tempRoot}`);

  const deadlineAt = Date.now() + 52_000;
  const workspace = await mkdtemp(join(tempRoot, "graphql-installed-runtime-"));
  const application = join(workspace, "consumer app");
  const workspaceRealPath = await realpath(workspace);
  const sourceConsumer = resolve(import.meta.dir, "fixtures/graphql-runtime.mjs");
  let evidenceRoot: string | undefined;
  const evidence: Record<string, unknown> = { phase: "workspace-created" };
  const consumerInvocations: Array<{
    readonly condition: "default" | "development";
    readonly status: "started" | "completed";
  }> = [];
  let fixture: FixtureProcess | undefined;
  let passed = false;

  async function saveEvidence(): Promise<void> {
    if (!evidenceRoot) return;

    await writeFile(
      join(evidenceRoot, "graphql-installed-runtime.json"),
      `${JSON.stringify(evidence, null, 2)}\n`,
    );
  }

  try {
    if (
      !isInside(tempRoot, workspaceRealPath) ||
      isInside(checkoutRoot, workspaceRealPath) ||
      isInside(workspaceRealPath, checkoutRoot)
    )
      throw new Error(`GraphQL runtime app escaped its external temp root: ${workspace}`);

    await mkdir(application, { recursive: true });

    const applicationRealPath = await realpath(application);

    if (
      !isInside(workspaceRealPath, applicationRealPath) ||
      isInside(checkoutRoot, applicationRealPath) ||
      isInside(applicationRealPath, checkoutRoot)
    )
      throw new Error(`Installed consumer escaped its owned temp app: ${application}`);

    const evidenceDirectory = process.env.HESPERIA_GRAPHQL_PACKAGE_EVIDENCE_DIR;

    if (evidenceDirectory)
      evidenceRoot = await checkEvidenceDirectory(
        evidenceDirectory,
        checkoutRoot,
        workspaceRealPath,
      );

    const [rootManifestText, graphqlManifestText, hesperiaManifestText] = await Promise.all([
      readFile(resolve(packageRoot, "package.json"), "utf8"),
      readFile(resolve(graphqlPackageRoot, "package.json"), "utf8"),
      readFile(resolve(hesperiaPackageRoot, "package.json"), "utf8"),
    ]);
    const rootManifest = JSON.parse(rootManifestText) as PackageManifest;
    const graphqlManifest = JSON.parse(graphqlManifestText) as PackageManifest;
    const hesperiaManifest = JSON.parse(hesperiaManifestText) as PackageManifest;
    const rootAeolia = await readPinnedAeoliaVersion(packageRoot);
    const packageDependencies = graphqlManifest.dependencies ?? {};
    const packagePeers = graphqlManifest.peerDependencies ?? {};
    const packageName = graphqlManifest.name;
    const packageVersion = graphqlManifest.version;
    const hesperiaVersion = hesperiaManifest.version;

    assert.ok(packageName, "GraphQL package manifest has no name");
    assert.equal(packageName, "@hesperia/graphql", "Unexpected GraphQL package name");
    assert.ok(packageVersion, "GraphQL package manifest has no version");
    assert.equal(hesperiaManifest.name, "hesperia", "Unexpected Hesperia package name");
    assert.ok(hesperiaVersion, "Hesperia package manifest has no version");
    expect(packageVersion).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u);
    expect(hesperiaVersion).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u);
    assert.equal(
      packagePeers.hesperia,
      hesperiaVersion,
      "GraphQL must declare its matching Hesperia peer",
    );
    assert.ok(packageDependencies["@apollo/client"], "GraphQL package must declare Apollo Client");

    const nativeVersions = Object.fromEntries(
      [...new Set([...Object.keys(packagePeers), ...Object.keys(packageDependencies)])]
        .sort()
        .map((name) => {
          const rootVersion =
            name === "aeolia"
              ? rootAeolia
              : name === "hesperia"
                ? hesperiaVersion
                : exactVersion(rootManifest, name);

          if (packagePeers[name] !== undefined) expect(packagePeers[name]).toBe(rootVersion);

          if (packageDependencies[name] !== undefined)
            expect(packageDependencies[name]).toBe(rootVersion);

          return [name, rootVersion];
        }),
    );
    const subscriptionVersions = { "graphql-ws": "6.4.1", ws: "8.22.0" };
    const versions = {
      [packageName]: packageVersion,
      ...nativeVersions,
      ...subscriptionVersions,
      "happy-dom": exactVersion(rootManifest, "happy-dom"),
    };
    const archive = await packPackage(workspace, graphqlPackageRoot, deadlineAt);
    const hesperiaArchive = await packPackage(workspace, hesperiaPackageRoot, deadlineAt);
    const nativeArchive = await suppliedNativeArchive(workspace, rootAeolia);
    const packedSdk = JSON.parse(
      await packedTextFile(nativeArchive.path, "package.json", deadlineAt),
    ) as PackageManifest;

    assert.equal(packedSdk.name, "aeolia", "Preview archive must contain Aeolia");
    assert.equal(packedSdk.version, rootAeolia, "Preview version differs from the workspace pin");
    const nativeOverrides = {
      ...nativeVersions,
      hesperia: hesperiaArchive,
      aeolia: nativeArchive.path,
      "@graphql-typed-document-node/core": "3.2.0",
      "@types/node": exactVersion(rootManifest, "@types/node"),
      "@types/whatwg-mimetype": "3.0.2",
      "@types/ws": "8.18.1",
      "@wry/caches": "1.0.1",
      "@wry/context": "0.7.4",
      "@wry/equality": "0.5.7",
      "@wry/trie": "0.5.0",
      "buffer-image-size": "0.6.4",
      entities: "7.0.1",
      "graphql-tag": "2.12.7",
      optimism: "0.18.1",
      tslib: "2.8.1",
      "undici-types": "6.21.0",
      "whatwg-mimetype": "3.0.0",
      ...subscriptionVersions,
      "happy-dom": versions["happy-dom"],
    };
    // The consumer installs the packed Hesperia archive. Only its registry
    // dependency belongs in the cache alongside the other external packages.
    const cachePreparationOverrides = Object.fromEntries(
      Object.entries(nativeOverrides).filter(([name]) => name !== "hesperia"),
    );
    const standardSchema = exactVersion(hesperiaManifest, "@standard-schema/spec");
    const cachePreparationRoot = join(workspace, "native-cache-preparation");
    const seedCache = process.env.HESPERIA_GRAPHQL_SEED_CACHE_DIR;
    let nativeCacheRoot = join(workspace, "native-install-cache");

    if (seedCache !== undefined) {
      const runnerTemp = process.env.RUNNER_TEMP;

      if (!isAbsolute(seedCache) || !runnerTemp || !isAbsolute(runnerTemp))
        throw new Error("The GraphQL seed cache and runner temp must be absolute paths");

      const expectedCache = join(await realpath(runnerTemp), "hesperia-graphql-package-cache");
      const suppliedCache = await realpath(seedCache);

      if (suppliedCache !== expectedCache)
        throw new Error("The GraphQL seed cache is not the package job's dependency cache");

      const lockBytes = await readFile(join(packageRoot, "bun.lock"));
      const lock = Bun.JSONC.parse(lockBytes.toString("utf8")) as {
        packages?: Record<string, unknown>;
      };

      if (!lock.packages) throw new Error("The workspace lock has no package records");
      const locked = new Set(
        Object.values(lock.packages).flatMap((entry) => {
          if (!Array.isArray(entry)) return [];

          const locator: unknown = entry[0];
          const integrity: unknown = entry.at(-1);

          return typeof locator === "string" &&
            typeof integrity === "string" &&
            /^sha(?:256|384|512)-/u.test(integrity)
            ? [locator]
            : [];
        }),
      );
      const sdk = lock.packages.aeolia;

      if (
        !Array.isArray(sdk) ||
        sdk[0] !== "aeolia@" + previewLocator ||
        sdk.at(-1) !== previewIntegrity
      )
        throw new Error("The preview cache must use the reviewed Aeolia archive");

      const cacheInputs = {
        ...cachePreparationOverrides,
        aeolia: previewLocator,
        "@standard-schema/spec": standardSchema,
      };

      for (const [name, version] of Object.entries(cacheInputs)) {
        if (!locked.has(`${name}@${version}`))
          throw new Error(
            `The GraphQL cache input is not pinned in the workspace lock: ${name}@${version}`,
          );
      }

      nativeCacheRoot = suppliedCache;
      evidence.cacheSeed = {
        path: suppliedCache,
        workspaceLockIntegrity: archiveIntegrity(lockBytes),
        inputs: cacheInputs,
      };
      console.info(`GraphQL installed runtime cache seed: ${JSON.stringify(evidence.cacheSeed)}`);
    }

    const nativeInstallEnv = { ...process.env, BUN_INSTALL_CACHE_DIR: nativeCacheRoot };

    await mkdir(cachePreparationRoot);
    if (seedCache === undefined) await mkdir(nativeCacheRoot);

    const cachePreparationManifest = {
      name: "hesperia-graphql-native-cache-preparation",
      private: true,
      dependencies: {
        ...cachePreparationOverrides,
        "@standard-schema/spec": standardSchema,
      },
      overrides: cachePreparationOverrides,
    };

    await writePackageManifest(
      join(cachePreparationRoot, "package.json"),
      cachePreparationManifest,
    );

    evidence.phase = "preparing-native-cache";
    evidence.cachePreparationManifest = cachePreparationManifest;
    await saveEvidence();

    const cachePreparation = await runCommand(
      [process.execPath, "install", "--ignore-scripts", "--prefer-offline"],
      cachePreparationRoot,
      boundedTimeout(25_000, deadlineAt),
      nativeInstallEnv,
    );

    await verifyPreviewInstall(cachePreparationRoot);

    const cachePreparationLock = await readFile(join(cachePreparationRoot, "bun.lock"), "utf8");

    evidence.cachePreparation = cachePreparation;
    evidence.cachePreparationLockIntegrity = archiveIntegrity(
      new TextEncoder().encode(cachePreparationLock),
    );

    if (evidenceRoot) {
      await copyFile(
        join(cachePreparationRoot, "package.json"),
        join(evidenceRoot, "cache-package.json"),
      );
      await writeFile(join(evidenceRoot, "cache-bun.lock"), cachePreparationLock);
    }

    await saveEvidence();

    const archiveBytes = await readFile(archive);
    const archiveReceipt = {
      path: archive,
      package: packageName,
      version: packageVersion,
      integrity: archiveIntegrity(archiveBytes),
    };
    const hesperiaArchiveReceipt = {
      path: hesperiaArchive,
      package: "hesperia",
      version: hesperiaVersion,
      integrity: archiveIntegrity(await readFile(hesperiaArchive)),
    };
    const appManifestPath = join(application, "package.json");
    const applicationManifest = {
      name: "hesperia-graphql-installed-runtime-consumer",
      private: true,
      type: "module",
      dependencies: {
        ...nativeVersions,
        ...subscriptionVersions,
        "happy-dom": versions["happy-dom"],
        hesperia: hesperiaArchive,
        aeolia: nativeArchive.path,
        [packageName]: archive,
      },
      overrides: nativeOverrides,
    };

    evidence.phase = "archive-created";
    evidence.archive = archiveReceipt;
    evidence.hesperiaArchive = hesperiaArchiveReceipt;
    evidence.nativeArchive = nativeArchive;
    evidence.applicationManifest = applicationManifest;

    if (evidenceRoot) {
      await copyFile(archive, join(evidenceRoot, basename(archive)));
      await copyFile(hesperiaArchive, join(evidenceRoot, basename(hesperiaArchive)));

      await copyFile(nativeArchive.path, join(evidenceRoot, "aeolia-native.tgz"));
    }

    await writePackageManifest(appManifestPath, applicationManifest);
    await copyFile(sourceConsumer, join(application, "graphql-runtime.mjs"));
    await writeFile(
      join(application, "hesperia.config.ts"),
      'import { graphqlBrowser } from "@hesperia/graphql/browser-build";\n' +
        "export default { plugins: [graphqlBrowser()] };\n",
    );
    evidence.phase = "manifest-written";

    if (evidenceRoot) await copyFile(appManifestPath, join(evidenceRoot, "package.json"));

    await saveEvidence();

    const install = await runCommand(
      [process.execPath, "install", "--ignore-scripts", "--offline"],
      application,
      boundedTimeout(25_000, deadlineAt),
      nativeInstallEnv,
    );

    evidence.install = install;

    await verifyPreviewInstall(application);

    const entry = await packedTextFile(nativeArchive.path, "dist/index.js", deadlineAt);
    const packedIntegrity = archiveIntegrity(new TextEncoder().encode(entry));
    const installedIntegrity = archiveIntegrity(
      await readFile(join(application, "node_modules", "aeolia", "dist", "index.js")),
    );

    assert.equal(
      installedIntegrity,
      packedIntegrity,
      "Installed Aeolia differs from preview archive",
    );
    evidence.previewAeolia = {
      archive: nativeArchive.path,
      archiveIntegrity: nativeArchive.integrity,
      packedDistIntegrity: packedIntegrity,
      installedDistIntegrity: installedIntegrity,
    };

    const generatedLock = await readFile(join(application, "bun.lock"), "utf8");
    const generatedLockIntegrity = archiveIntegrity(new TextEncoder().encode(generatedLock));

    evidence.phase = "installed";
    evidence.generatedLockIntegrity = generatedLockIntegrity;

    if (evidenceRoot) await writeFile(join(evidenceRoot, "bun.lock"), generatedLock);

    await saveEvidence();

    evidence.phase = "checking-installed-types";
    await saveEvidence();
    evidence.checkedTypes = await checkInstalledGraphQLTypes(application, archive, deadlineAt);
    await saveEvidence();

    const runningFixture = await startFixture(nodePath, deadlineAt);

    fixture = runningFixture;
    evidence.phase = "fixture-ready";
    evidence.fixtureReadyLine = runningFixture.readyLine;
    await saveEvidence();

    const consumerCommand = [
      nodePath,
      join(application, "graphql-runtime.mjs"),
      runningFixture.graphqlUrl,
      runningFixture.controlUrl,
      runningFixture.graphqlWsUrl,
      checkoutRoot,
      runningFixture.instanceId,
      JSON.stringify({
        ...versions,
      }),
    ];

    consumerInvocations.push({ condition: "default", status: "started" });
    evidence.consumerInvocations = structuredClone(consumerInvocations);
    evidence.consumerInvocationCount = consumerInvocations.length;
    await saveEvidence();
    const consumer = await runCommand(
      consumerCommand,
      application,
      boundedTimeout(12_000, deadlineAt),
    );

    consumerInvocations[0] = { condition: "default", status: "completed" };
    evidence.consumerInvocations = structuredClone(consumerInvocations);
    evidence.consumerInvocationCount = consumerInvocations.length;
    evidence.consumerStdout = consumer.stdout;
    evidence.consumerStderr = consumer.stderr;
    evidence.phase = "consumer-complete";
    await saveEvidence();

    const receipt = JSON.parse(consumer.stdout.trim()) as {
      readonly nodeVersion: string;
      readonly fixtureInstanceId: string;
      readonly entrypoints: Record<string, string>;
      readonly installedVersions: Record<string, string>;
      readonly hesperiaRoots: {
        readonly package: string;
        readonly runtime: string;
        readonly aeolia: string;
      };
      readonly documentAssertions: DocumentAssertionReceipt;
      readonly borrowedQueryRetirement: {
        readonly callerOutcome: string;
        readonly callerError: string;
        readonly abortedAtViewClose: boolean;
        readonly providerAborted: boolean;
        readonly providerReasonPreserved: boolean;
        readonly closeSettledBeforeRelease: boolean;
        readonly whileHeld: string;
        readonly renderedSibling: string;
        readonly afterClose: string;
        readonly calls: readonly string[];
      };
      readonly incremental: {
        readonly caller: string;
        readonly streamingBeforeCompletion: boolean;
        readonly finalData: unknown;
        readonly finalStatus: string;
        readonly queryCalls: number;
        readonly deferredCalls: number;
        readonly refresh: {
          readonly result: string;
          readonly key: string;
          readonly data: unknown;
          readonly queryCalls: number;
          readonly deferredCalls: number;
          readonly mutationCalls: number;
          readonly received: readonly string[];
        };
      };
      readonly synchronousOptimism: {
        readonly paired: PairedOptimismReceipt;
        readonly reentrant: {
          readonly serverRevision: number;
          readonly latestRevision: number;
          readonly synchronous: boolean;
        };
        readonly checkedSuccessFirst: PairedOptimismReceipt;
        readonly checkedRejectionFirst: PairedOptimismReceipt;
        readonly checkedRetirement: PairedOptimismReceipt;
        readonly checkedOverlapResolveFirst: CheckedOverlapReceipt;
        readonly checkedOverlapRejectFirst: CheckedOverlapReceipt;
        readonly checkedOverlapLateReject: CheckedOverlapReceipt;
        readonly checkedOverlapLateResolve: CheckedOverlapReceipt;
      };
      readonly nativeCacheRawContract: {
        readonly rawEnvelope: boolean;
        readonly rawUnchangedBeforeMount: boolean;
        readonly activeRawUpdated: boolean;
        readonly cacheData: string;
        readonly boundValue: string;
        readonly renderedValue: string;
      };
      readonly nativeOptimism: {
        readonly gateStarted: number;
        readonly gateCompleted: number;
        readonly actualPromise: boolean;
        readonly actualOutcome: "fulfilled" | "rejected";
        readonly resultOutcome: "fulfilled" | "rejected";
        readonly rawOutcome: "fulfilled" | "rejected";
        readonly actualConfirmed: boolean;
        readonly actualPendingAtBaseWrite: boolean;
        readonly heldProjectionCorrect: boolean;
        readonly beforeDispatch: {
          readonly competingCalls: number;
          readonly predictionCalls: number;
          readonly mutationRequests: number;
          readonly optimisticLayers: number;
        };
        readonly afterAdmissionReset: {
          readonly competingCalls: number;
          readonly predictionCalls: number;
          readonly mutationRequests: number;
          readonly optimisticLayers: number;
        };
        readonly partialStart: {
          readonly startThrew: boolean;
          readonly resetTriggered: boolean;
          readonly boundAbsent: boolean;
          readonly actualAbsent: boolean;
          readonly resultRejected: boolean;
        };
        readonly rawSingleContribution: boolean;
        readonly boundSingleContribution: boolean;
        readonly mutationResultsMatch: boolean;
        readonly protocolFailure: boolean;
        readonly retirementOutcome: "not-owned" | "fulfilled" | "rejected";
        readonly retirementFailure: boolean;
        readonly refreshRequests: number;
        readonly refreshResponses: number;
        readonly refreshCompletions: number;
        readonly refreshFailures: number;
        readonly rawReady: boolean;
        readonly boundReady: boolean;
        readonly finalState: { readonly revision: number; readonly writes: readonly string[] };
      };
      readonly nativeSubscription: {
        readonly none: {
          readonly dataOmitted: boolean;
          readonly errorMessage: string;
          readonly extensionInstanceId: string;
          readonly emitted: number;
          readonly protocolComplete: number;
          readonly generatorFinally: number;
        };
        readonly all: {
          readonly sequence: number;
          readonly value: string;
          readonly broken: string | null;
          readonly errorMessage: string;
          readonly errorPath: readonly string[];
          readonly extensionInstanceId: string;
          readonly emitted: number;
          readonly protocolComplete: number;
          readonly generatorFinally: number;
        };
        readonly cancellation: {
          readonly clientComplete: number;
          readonly emitted: number;
          readonly generatorFinally: number;
          readonly socketCloseBeforeCallerDisposal: number;
          readonly socketCloseAfterCallerDisposal: number;
        };
      };
      readonly partial: {
        readonly ok: string;
        readonly broken: string | null;
        readonly errorMessage: string;
        readonly errorPath: readonly string[];
        readonly extensionInstanceId: string;
      };
      readonly failure: {
        readonly message: string;
        readonly errorName: string;
        readonly executionMessage: string;
        readonly causeName: string;
        readonly value: string;
        readonly failedField: string | null;
        readonly errorPath: readonly string[];
        readonly extensionInstanceId: string;
      };
      readonly stateBefore: FixtureState;
      readonly stateAfter: FixtureState;
    };

    // Bun's asymmetric matchers can replace fields on the received object.
    evidence.runtime = structuredClone(receipt);
    await saveEvidence();

    expect(receipt.nodeVersion).toBe("22.23.2");
    expect(receipt.fixtureInstanceId).toBe(runningFixture.instanceId);
    expect(receipt.installedVersions).toEqual(versions);
    expect(receipt.entrypoints["@hesperia/graphql"]!.endsWith(join("dist", "index.js"))).toBe(true);
    expect(
      receipt.entrypoints["@hesperia/graphql/client"]!.endsWith(join("dist", "client.js")),
    ).toBe(true);
    expect(receipt.incremental).toEqual({
      caller: "hesperia-bound",
      streamingBeforeCompletion: true,
      finalData: { board: { __typename: "Board", id: "installed", detail: "resolved" } },
      finalStatus: "complete",
      queryCalls: 1,
      deferredCalls: 1,
      refresh: {
        result: "updated installed",
        key: "installed",
        data: { board: { __typename: "Board", id: "installed", detail: "updated installed" } },
        queryCalls: 2,
        deferredCalls: 2,
        mutationCalls: 1,
        received: ["Board", "Revise", "Board"],
      },
    });
    expect(receipt.hesperiaRoots.runtime).toBe(receipt.hesperiaRoots.package);
    expect(receipt.hesperiaRoots.aeolia).toBe(receipt.hesperiaRoots.package);
    expect(receipt.documentAssertions).toMatchObject({
      condition: "default",
      factoryIdentity: true,
      declarationCases: 9,
      rejectedDeclarations: 0,
      returnedDeclarations: 9,
      policyPrecedence: true,
      policyPrecedenceCases: 3,
      documentGetterReads: { query: 1, mutation: 1, subscription: 1 },
      rejectedGetterDeclarations: 0,
      returnedGetterDeclarations: 3,
      categoryFieldReads: 0,
      functionDocumentCalls: 0,
      objectFunctionCategoriesAccepted: true,
      nativeDocumentRejected: true,
      nativeDocumentErrorName: "Invariant Violation",
      nativeLinkCalls: 0,
    });
    const paired = { firstCallbackAgrees: true, siblingRetired: true, lateResultIgnored: true };
    const overlap = { serverRevision: 2, latestRevision: 102, independentlyChecked: true };

    expect(receipt.synchronousOptimism).toEqual({
      paired,
      reentrant: { serverRevision: 2, latestRevision: 102, synchronous: true },
      checkedSuccessFirst: paired,
      checkedRejectionFirst: paired,
      checkedRetirement: paired,
      checkedOverlapResolveFirst: overlap,
      checkedOverlapRejectFirst: overlap,
      checkedOverlapLateReject: overlap,
      checkedOverlapLateResolve: overlap,
    });
    expect(receipt.nativeCacheRawContract.rawEnvelope).toBe(true);
    expect(receipt.nativeCacheRawContract.rawUnchangedBeforeMount).toBe(true);
    expect(receipt.nativeCacheRawContract.activeRawUpdated).toBe(true);
    expect(receipt.nativeCacheRawContract.cacheData).toBe("external-cache");
    expect(receipt.nativeCacheRawContract.boundValue).toBe("bound:external-bound-cache");
    expect(receipt.nativeCacheRawContract.renderedValue).toBe("bound:external-bound-cache");
    expect(receipt.borrowedQueryRetirement).toEqual({
      callerOutcome: "rejected",
      callerError: "AbortError",
      abortedAtViewClose: false,
      providerAborted: true,
      providerReasonPreserved: true,
      closeSettledBeforeRelease: false,
      whileHeld: "value:sibling",
      renderedSibling: "value:sibling",
      afterClose: "value:after-close",
      calls: ["held", "sibling", "after-close"],
    });
    expect(receipt.nativeOptimism).toMatchObject({
      gateStarted: 1,
      gateCompleted: 1,
      actualPromise: true,
      actualOutcome: "fulfilled",
      resultOutcome: "fulfilled",
      rawOutcome: "fulfilled",
      actualConfirmed: true,
      actualPendingAtBaseWrite: true,
      heldProjectionCorrect: true,
      rawSingleContribution: true,
      beforeDispatch: {
        competingCalls: 0,
        predictionCalls: 0,
        mutationRequests: 0,
        optimisticLayers: 0,
      },
      afterAdmissionReset: {
        competingCalls: 0,
        predictionCalls: 1,
        mutationRequests: 1,
        optimisticLayers: 1,
      },
      partialStart: {
        startThrew: true,
        resetTriggered: true,
        boundAbsent: true,
        actualAbsent: true,
        resultRejected: true,
      },
      boundSingleContribution: true,
      mutationResultsMatch: true,
      protocolFailure: false,
      retirementOutcome: "fulfilled",
      retirementFailure: false,
      refreshFailures: 0,
      rawReady: true,
      boundReady: true,
    });
    expect(receipt.nativeOptimism.refreshRequests).toBe(1);
    expect(receipt.nativeOptimism.refreshResponses).toBe(1);
    expect(receipt.nativeOptimism.refreshCompletions).toBe(1);
    expect(receipt.nativeOptimism.finalState).toEqual({
      revision: receipt.stateAfter.revision + 1,
      writes: [...receipt.stateAfter.writes, "installed-native-optimism"],
    });
    expect(receipt.nativeSubscription).toMatchObject({
      none: {
        dataOmitted: true,
        errorMessage: "fixture subscription field failure",
        extensionInstanceId: receipt.fixtureInstanceId,
        emitted: 1,
        protocolComplete: 1,
        generatorFinally: 1,
      },
      all: {
        sequence: 2,
        value: "installed-all-event",
        broken: null,
        errorMessage: "fixture subscription field failure",
        errorPath: ["events", "broken"],
        extensionInstanceId: receipt.fixtureInstanceId,
        emitted: 1,
        protocolComplete: 1,
        generatorFinally: 1,
      },
      cancellation: {
        clientComplete: 1,
        emitted: 0,
        generatorFinally: 1,
        socketCloseBeforeCallerDisposal: 0,
        socketCloseAfterCallerDisposal: 1,
      },
    });
    expect(receipt.partial).toMatchObject({
      ok: "partial-ok",
      broken: null,
      errorMessage: "fixture partial field failure",
      errorPath: ["partial", "broken"],
      extensionInstanceId: receipt.fixtureInstanceId,
    });
    expect(receipt.failure).toMatchObject({
      message: expect.stringContaining("fixture mutation field failure"),
      errorName: "Error",
      executionMessage: "fixture mutation field failure",
      causeName: "CombinedGraphQLErrors",
      value: "installed-failed-write",
      failedField: null,
      errorPath: ["writeThenFail", "failure"],
      extensionInstanceId: receipt.fixtureInstanceId,
    });
    expect(receipt.stateBefore.resolverCalls.state).toBe(1);
    expect(receipt.stateAfter.resolverCalls.state).toBe(1);
    expect(receipt.stateAfter.revision).toBe(1);
    expect(receipt.stateAfter.writes).toEqual(["installed-failed-write"]);

    consumerInvocations.push({ condition: "development", status: "started" });
    evidence.consumerInvocations = structuredClone(consumerInvocations);
    evidence.consumerInvocationCount = consumerInvocations.length;
    await saveEvidence();
    const developmentConsumer = await runCommand(
      [
        nodePath,
        "--conditions=development",
        join(application, "graphql-runtime.mjs"),
        "--development-document-assertions",
        runningFixture.graphqlUrl,
        runningFixture.controlUrl,
        runningFixture.graphqlWsUrl,
        checkoutRoot,
        runningFixture.instanceId,
        JSON.stringify({
          ...versions,
        }),
      ],
      application,
      boundedTimeout(5_000, deadlineAt),
    );

    consumerInvocations[1] = { condition: "development", status: "completed" };
    evidence.consumerInvocations = structuredClone(consumerInvocations);
    evidence.consumerInvocationCount = consumerInvocations.length;
    evidence.developmentConsumerStdout = developmentConsumer.stdout;
    evidence.developmentConsumerStderr = developmentConsumer.stderr;
    evidence.phase = "development-consumer-complete";
    await saveEvidence();

    const developmentReceipt = JSON.parse(developmentConsumer.stdout.trim()) as {
      readonly nodeVersion: string;
      readonly condition: string;
      readonly entrypoints: Record<string, string>;
      readonly installedVersions: Record<string, string>;
      readonly factoryIdentity: boolean;
      readonly documentAssertions: DocumentAssertionReceipt;
    };

    evidence.developmentRuntime = structuredClone(developmentReceipt);
    await saveEvidence();

    expect(developmentReceipt.nodeVersion).toBe("22.23.2");
    expect(developmentReceipt.condition).toBe("development");
    expect(developmentReceipt.installedVersions).toEqual(versions);
    expect(developmentReceipt.factoryIdentity).toBe(true);
    expect(
      developmentReceipt.entrypoints["@hesperia/graphql"]!.endsWith(
        join("dist", "development", "index.js"),
      ),
    ).toBe(true);
    expect(
      developmentReceipt.entrypoints["@hesperia/graphql/client"]!.endsWith(
        join("dist", "development", "client.js"),
      ),
    ).toBe(true);
    expect(developmentReceipt.documentAssertions).toMatchObject({
      condition: "development",
      factoryIdentity: true,
      declarationCases: 9,
      rejectedDeclarations: 9,
      returnedDeclarations: 0,
      policyPrecedence: true,
      policyPrecedenceCases: 3,
      documentGetterReads: { query: 1, mutation: 1, subscription: 1 },
      rejectedGetterDeclarations: 3,
      returnedGetterDeclarations: 0,
      categoryFieldReads: 0,
      functionDocumentCalls: 0,
      objectFunctionCategoriesAccepted: true,
      nativeDocumentRejected: true,
      nativeDocumentErrorName: "Invariant Violation",
      nativeLinkCalls: 0,
    });
    expect(consumerInvocations).toEqual([
      { condition: "default", status: "completed" },
      { condition: "development", status: "completed" },
    ]);

    evidence.fixtureStderr = await stopFixture(runningFixture);
    fixture = undefined;
    evidence.phase = "passed";
    await saveEvidence();
    passed = true;
  } catch (error) {
    evidence.phase = "failed";
    evidence.failure = {
      message: error instanceof Error ? error.message : String(error),
      ...(isCommandFailure(error)
        ? {
            command: error.command,
            stdout: error.stdout,
            stderr: error.stderr,
            status: error.status,
            timedOut: error.timedOut,
          }
        : {}),
    };

    await saveEvidence();
    console.error(`Retained failed GraphQL consumer app at ${application}`);
    throw error;
  } finally {
    if (fixture) {
      evidence.fixtureStderr = await stopFixture(fixture);
      fixture = undefined;
      await saveEvidence();
    }
  }

  if (passed) {
    const workspaceRealPath = await realpath(workspace);

    if (
      !isInside(tempRoot, workspaceRealPath) ||
      isInside(checkoutRoot, workspaceRealPath) ||
      isInside(workspaceRealPath, checkoutRoot)
    )
      throw new Error(`Refusing to remove an unsafe GraphQL runtime app path: ${workspace}`);

    await rm(workspace, { recursive: true, force: true });
  }
}, 60_000);
