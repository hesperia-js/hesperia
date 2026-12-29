import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants, createReadStream } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readReleaseCandidate } from "../../scripts/ci/release-candidate.ts";

export const expressVersions = {
  express: "5.2.1",
  "@types/body-parser": "1.19.6",
  "@types/connect": "3.4.38",
  "@types/serve-static": "2.2.0",
  "@types/express-serve-static-core": "5.1.3",
  "@types/http-errors": "2.0.5",
  "@types/range-parser": "1.2.7",
  "@types/node": "22.20.2",
  "undici-types": "6.21.0",
  "@types/express": "5.0.6",
  "@types/qs": "6.15.1",
  "@types/send": "1.2.1",
} as const;

export const nodeFrameworkVersions = {
  fastify: "5.12.4",
  "@nestjs/common": "12.0.3",
  "@nestjs/core": "12.0.3",
  "@nestjs/platform-express": "12.0.3",
  "@nestjs/platform-fastify": "12.0.3",
  rxjs: "7.8.2",
  "reflect-metadata": "0.2.2",
} as const;

export const h3RuntimeVersions = {
  h3: "2.0.8",
  srvx: "1.0.6",
} as const;

export const h3NodeTypes = {
  "@types/node": "22.20.2",
} as const;

export const h3BunTypes = {
  "@types/node": "22.20.2",
  "@types/bun": "1.4.2",
} as const;

const descriptorSchema = "hesperia-express-admitted-consumer-v1";

export const nodeFrameworkDescriptorSchema = "hesperia-node-framework-admitted-consumer-v1";
export const h3NodeDescriptorSchema = "hesperia-h3-node-admitted-consumer-v1";
export const h3BunDescriptorSchema = "hesperia-h3-bun-admitted-consumer-v1";
export const elysiaDescriptorSchema = "hesperia-elysia-admitted-consumer-v1";

const n22DriftReceiptSchema = "hesperia-n22-drift-execution-v1";
const n22DriftNodeVersionPattern = /^22\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;

export const elysiaVersions = {
  elysia: "2.0.0-rc.1",
  "@elysia/eden": "2.0.0-rc.1",
  typebox: "1.3.0",
  "exact-mirror": "1.2.6",
  "openapi-types": "12.1.3",
} as const;

export const elysiaDeclarationVersions = {
  "@types/bun": "1.4.2",
  "bun-types": "1.4.2",
} as const;

const h3NodeVersions = { ...h3RuntimeVersions, ...h3NodeTypes } as const;
const h3BunVersions = { ...h3RuntimeVersions, ...h3BunTypes } as const;

const hesperiaNames = [
  "hesperia",
  "@hesperia/compiler",
  "@hesperia/hosting",
  "@hesperia/tooling",
] as const;
const p2Version = "1.0.0-alpha.1-build101320260219";
const p2Bytes = 926_271;
const p2Sha256 = "5A7989E44E406BF72C5D63226A9E9C7BB38F7168586279448BA5AB28076A68A4";
const p2Integrity =
  "sha512-kEHjvXnwxFcJ5Qo2bs6IGqOvTkh+nd4YXT9IvYKCbdjMTnW9dgRXP5EF+lnRRO1aepa4VFctPQyqHWygz+rZXg==";
const neutralBunConfigSha256 = "9F379CEADA046186D24C3F976FA2C5B724EB7245F394DAD13B2B4BFC110D06D2";
const neutralBunConfig = "preload = []\n[install]\nauto = 'disable'\n";
const scratchMarkerName = ".hesperia-express-admitted-owner.json";
const hashChunkBytes = 64 * 1024;
const maxSetupGuardMs = 5 * 60_000;

export type SetupGuard = { readonly signal: AbortSignal; readonly deadlineAt: number };
export type AeoliaInstallSpec = { readonly dependency: string; readonly override: string };

type ArchivePin = {
  readonly name: string;
  readonly version: string;
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly integrity: string;
};

type ToolPin = { readonly path: string; readonly version: string; readonly sha256: string };

export type AdmittedCommandCase = "N22-DRIFT";
export type N22DriftReceiptSelection = {
  readonly caseId: "N22-DRIFT";
  readonly receiptPath: string;
  readonly expectedReceiptSha256: string;
};
export type AdmittedN22DriftExecutor = {
  readonly caseId: "N22-DRIFT";
  readonly kind: "node";
  readonly path: string;
  readonly version: string;
  readonly sha256: string;
  readonly receiptPath: string;
  readonly receiptSha256: string;
};
type SelectedN22DriftExecutor = {
  readonly executor: AdmittedN22DriftExecutor;
  readonly receiptBytes: Uint8Array;
};
type PackagePin = {
  readonly path: string;
  readonly name: string;
  readonly version: string;
  readonly manifestSha256: string;
};
type NodeModulesEntry =
  | { readonly path: string; readonly kind: "directory" }
  | {
      readonly path: string;
      readonly kind: "file";
      readonly bytes: number;
      readonly sha256: string;
    }
  | {
      readonly path: string;
      readonly kind: "link";
      readonly target: string;
      readonly canonicalTarget: string;
    };
type NodeModulesInventory = {
  readonly entries: readonly NodeModulesEntry[];
  readonly packages: readonly PackagePin[];
};
type FileHash = { readonly bytes: number; readonly sha256: string; readonly sha512: string };
type FileIdentity = {
  readonly path: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
  readonly ino: number;
  readonly dev: number;
};
type DirectoryIdentity = { readonly path: string; readonly ino: number; readonly dev: number };
type CandidateArchiveIdentity = FileIdentity & {
  readonly name: string;
  readonly version: string;
  readonly file: string;
  readonly integrity: string;
};
type CandidateArchiveRow = {
  readonly name: string;
  readonly version: string;
  readonly file: string;
  readonly integrity: string;
};

type ConsumerDescriptor = {
  readonly schema:
    | typeof descriptorSchema
    | typeof nodeFrameworkDescriptorSchema
    | typeof h3NodeDescriptorSchema
    | typeof h3BunDescriptorSchema
    | typeof elysiaDescriptorSchema;
  readonly source: {
    readonly commit: string;
    readonly tree: string;
    readonly selectionRecordSha256: string;
  };
  readonly consumer: {
    readonly root: string;
    readonly manifestSha256: string;
    readonly bunLockSha256: string;
  };
  readonly candidate: {
    readonly directory: string;
    readonly manifestSha256: string;
    readonly commit: string;
    readonly version: string;
    readonly packages: readonly ArchivePin[];
  };
  readonly aeoliaP2: {
    readonly version: string;
    readonly path: string;
    readonly bytes: number;
    readonly sha256: string;
    readonly integrity: string;
  };
  readonly tools: { readonly bun: ToolPin; readonly node: ToolPin };
  readonly bunConfig: { readonly path: string; readonly sha256: string };
  readonly nodeModules: { readonly inventorySha256: string };
  readonly evidenceDirectory: string;
};

export type AdmittedConsumer = {
  readonly root: string;
  readonly runnerRoot: string;
  readonly nodeModulesRoot: string;
  readonly nodeModulesIdentity: DirectoryIdentity;
  readonly scratchRoot: string;
  readonly evidenceDirectory: string;
  readonly descriptorPath: string;
  readonly descriptorSha256: string;
  readonly descriptor: ConsumerDescriptor;
  readonly n22DriftExecutor?: AdmittedN22DriftExecutor;
  readonly nodeExecutable: string;
  readonly bunConfigPath: string;
  readonly ownerToken: string;
  readonly sourcePackageRoot: string;
  readonly sourcePackageManifestSha256: string;
  readonly aeolia: AeoliaInstallSpec;
  readonly bunSha256: string;
  readonly nodeSha256: string;
  readonly bunConfigSha256: string;
  readonly candidateArchiveIdentities: readonly CandidateArchiveIdentity[];
  readonly aeoliaP2Identity: FileIdentity;
  nextCommandSequence: number;
};

export async function createAdmittedConsumer(options: {
  readonly descriptorPath: string;
  readonly expectedDescriptorSha256: string;
  readonly candidateDirectory: string | undefined;
  readonly packageRoot: string;
  readonly aeolia: AeoliaInstallSpec;
  readonly setup: SetupGuard;
  readonly n22DriftReceipt?: N22DriftReceiptSelection;
}): Promise<AdmittedConsumer> {
  assertSetupActive(options.setup);
  assertAbsolute(options.descriptorPath, "admitted-consumer descriptor");

  const expectedDescriptorSha256 = sha256String(
    options.expectedDescriptorSha256,
    "admitted-consumer descriptor hash",
  );

  const descriptorPath = await canonicalFile(
    options.descriptorPath,
    "admitted-consumer descriptor",
  );
  const descriptorInfo = await lstat(descriptorPath);

  if (descriptorInfo.size > 64 * 1024 * 1024)
    throw new RangeError("Admitted-consumer descriptor exceeds 64 MiB");

  const descriptorBytes = await readFile(descriptorPath);
  const descriptorSha256 = sha256(descriptorBytes);

  if (descriptorSha256 !== expectedDescriptorSha256.toLowerCase())
    throw new Error("Admitted-consumer descriptor differs from its reviewed SHA-256");

  const descriptor = parseDescriptor(descriptorBytes);
  const root = await canonicalDirectory(descriptor.consumer.root, "admitted consumer root");
  const runnerRoot = await canonicalDirectory(
    resolve(import.meta.dir, "../.."),
    "test runner checkout",
  );
  const sourcePackageRoot = await canonicalDirectory(options.packageRoot, "source package root");
  const sourcePackageManifestPath = await canonicalFile(
    join(sourcePackageRoot, "package.json"),
    "source package manifest",
  );
  const sourcePackageManifest = await readFile(sourcePackageManifestPath);
  const sourcePackageManifestSha256 = sha256(sourcePackageManifest);
  const candidateDirectory = await canonicalDirectory(
    descriptor.candidate.directory,
    "release candidate directory",
  );

  if (options.candidateDirectory === undefined)
    throw new Error("HESPERIA_RELEASE_CANDIDATE_DIR is required for admitted-consumer mode");

  const suppliedCandidateDirectory = await canonicalDirectory(
    options.candidateDirectory,
    "HESPERIA_RELEASE_CANDIDATE_DIR",
  );

  if (!samePath(suppliedCandidateDirectory, candidateDirectory))
    throw new Error("Release candidate directory differs from the reviewed descriptor");

  assertDisjoint(root, runnerRoot, "consumer root and test runner checkout");
  assertDisjoint(root, sourcePackageRoot, "consumer root and source package root");
  assertDisjoint(root, candidateDirectory, "consumer root and candidate directory");

  if (isWithinDirectory(root, descriptorPath))
    throw new Error("Admitted-consumer descriptor must be outside the supplied consumer root");

  await assertNoInheritedNodeModules(root);
  assertEmptyRuntimeOverrides();

  const manifestPath = await canonicalFile(
    join(root, "package.json"),
    "admitted consumer package manifest",
  );

  assertContained(root, manifestPath, "admitted consumer package manifest");
  const manifest = await readFile(manifestPath);

  if (sha256(manifest) !== descriptor.consumer.manifestSha256.toLowerCase())
    throw new Error("Admitted consumer package.json differs from its reviewed SHA-256");

  const lockPath = await canonicalFile(join(root, "bun.lock"), "admitted consumer bun.lock");
  const lockHash = await hashRegularFile(lockPath, options.setup);

  if (lockHash.sha256 !== descriptor.consumer.bunLockSha256.toLowerCase())
    throw new Error("Admitted consumer bun.lock differs from its reviewed SHA-256");

  const candidateManifestPath = await canonicalFile(
    join(candidateDirectory, "manifest.json"),
    "release candidate manifest",
  );
  const candidateManifest = await readFile(candidateManifestPath);

  if (sha256(candidateManifest) !== descriptor.candidate.manifestSha256.toLowerCase())
    throw new Error("Release candidate manifest differs from its reviewed SHA-256");

  const candidateArchiveIdentities = await prevalidateCandidateArchives(
    candidateDirectory,
    candidateManifest,
    descriptor.candidate.commit,
    descriptor.candidate.version,
    options.setup,
  );

  if (
    (await hashRegularFile(candidateManifestPath, options.setup)).sha256 !==
    descriptor.candidate.manifestSha256.toLowerCase()
  )
    throw new Error("Release candidate manifest changed before archive verification");

  await assertCandidateArchiveIdentities(
    candidateDirectory,
    candidateArchiveIdentities,
    options.setup,
  );

  const candidate = await readReleaseCandidate(candidateDirectory);

  if (
    (await hashRegularFile(candidateManifestPath, options.setup)).sha256 !==
    descriptor.candidate.manifestSha256.toLowerCase()
  )
    throw new Error("Release candidate manifest changed while archives were being verified");

  assertCandidateReaderMatches(
    candidate,
    candidateArchiveIdentities,
    descriptor.candidate.commit,
    descriptor.candidate.version,
  );
  await assertCandidateArchiveIdentities(
    candidateDirectory,
    candidateArchiveIdentities,
    options.setup,
  );

  if (
    candidate.commit !== descriptor.candidate.commit ||
    candidate.commit !== descriptor.source.commit ||
    candidate.version !== descriptor.candidate.version
  )
    throw new Error("Release candidate identity differs from the reviewed source selection");

  const archiveFiles = await verifySelectedArchives(
    descriptor.candidate.packages,
    candidate,
    candidateDirectory,
    options.setup,
  );

  await assertCandidateArchiveIdentities(
    candidateDirectory,
    candidateArchiveIdentities,
    options.setup,
  );
  const aeoliaP2Before = await captureFileIdentity(
    fileURLToPath(options.aeolia.override),
    "Aeolia P2 archive",
    options.setup,
  );
  const aeoliaP2Path = await verifyAeoliaP2(descriptor.aeoliaP2, options.aeolia, options.setup);
  const aeoliaP2Identity = await captureFileIdentity(
    aeoliaP2Path,
    "Aeolia P2 archive",
    options.setup,
  );

  assertSameFileIdentity(
    aeoliaP2Identity,
    aeoliaP2Before,
    "Aeolia P2 archive changed while it was verified",
  );
  const aeoliaP2Hash = await hashRegularFile(aeoliaP2Path, options.setup);

  assertConsumerManifest(
    parseJsonObject(manifest, "admitted consumer package.json"),
    candidateDirectory,
    descriptor.candidate.packages,
    options.aeolia,
    descriptor.schema,
  );

  const bunConfigPath = await canonicalFile(
    descriptor.bunConfig.path,
    "pinned neutral bunfig.toml",
  );
  const bunConfigHash = await hashRegularFile(bunConfigPath, options.setup);

  if (
    bunConfigHash.sha256 !== neutralBunConfigSha256.toLowerCase() ||
    descriptor.bunConfig.sha256.toLowerCase() !== neutralBunConfigSha256.toLowerCase() ||
    (await readFile(bunConfigPath, "utf8")) !== neutralBunConfig
  )
    throw new Error("Pinned bunfig.toml must disable preloads and automatic installation");

  const bunPath = await canonicalFile(descriptor.tools.bun.path, "admitted Bun executable");

  if (
    !samePath(bunPath, process.execPath) ||
    descriptor.tools.bun.version !== "1.4.4" ||
    Bun.version !== "1.4.4"
  )
    throw new Error("Current Bun does not match the admitted 1.4.4 executable");

  const bunHash = await hashRegularFile(bunPath, options.setup);

  if (bunHash.sha256 !== descriptor.tools.bun.sha256.toLowerCase())
    throw new Error("Bun executable differs from its reviewed SHA-256");

  const nodeExecutable = await selectAdmittedNode(
    descriptor.tools.node,
    options.setup,
    descriptor.schema === h3NodeDescriptorSchema || descriptor.schema === h3BunDescriptorSchema
      ? "HESPERIA_H3_NODE"
      : "HESPERIA_EXPRESS_NODE",
  );
  const nodeHash = await hashRegularFile(nodeExecutable, options.setup);
  const n22Drift =
    options.n22DriftReceipt === undefined
      ? undefined
      : await admitN22DriftExecutor(
          options.n22DriftReceipt,
          descriptor,
          descriptorSha256,
          nodeExecutable,
          options.setup,
        );
  const nodeModulesPath = join(root, "node_modules");
  const nodeModulesInfo = await lstat(nodeModulesPath);

  if (!nodeModulesInfo.isDirectory() || nodeModulesInfo.isSymbolicLink())
    throw new Error("Admitted consumer must have a real node_modules directory at its root");

  const nodeModulesRoot = await realpath(nodeModulesPath);

  assertContained(root, nodeModulesRoot, "consumer node_modules directory");
  const nodeModulesIdentity = await captureDirectoryIdentity(
    nodeModulesPath,
    root,
    "consumer node_modules directory",
  );
  const inventory = await readNodeModulesInventory(nodeModulesRoot, options.setup);

  if (
    sha256(canonicalInventoryBytes(inventory)) !==
    descriptor.nodeModules.inventorySha256.toLowerCase()
  )
    throw new Error("Installed node_modules inventory differs from its reviewed digest");

  const expectedVersions = expectedInstalledPackages(
    descriptor.candidate.packages,
    descriptor.schema,
  );

  assertInstalledPackageVersions(inventory.packages, expectedVersions);
  await assertDirectoryIdentity(
    nodeModulesPath,
    root,
    nodeModulesIdentity,
    "consumer node_modules directory",
  );
  await assertRootPackageAliases(
    nodeModulesRoot,
    inventory,
    expectedVersions,
    admittedRootPackageAliases(descriptor.schema),
  );
  await assertDirectoryIdentity(
    nodeModulesPath,
    root,
    nodeModulesIdentity,
    "consumer node_modules directory",
  );
  assertSetupActive(options.setup);

  const evidenceDirectory = await validateEvidenceDirectory(descriptor.evidenceDirectory, [
    root,
    runnerRoot,
    sourcePackageRoot,
    candidateDirectory,
    descriptorPath,
    aeoliaP2Path,
    bunPath,
    nodeExecutable,
    ...(n22Drift ? [n22Drift.executor.receiptPath, n22Drift.executor.path] : []),
    bunConfigPath,
  ]);

  assertSetupActive(options.setup);

  const ownerToken = randomUUID();
  let context: AdmittedConsumer | undefined;
  let scratchPath: string | undefined;

  try {
    assertSetupActive(options.setup);
    await mkdir(evidenceDirectory);
    assertSetupActive(options.setup);

    async function writeAdmissionEvidence(
      filename: string,
      data: Uint8Array | string,
    ): Promise<void> {
      assertSetupActive(options.setup);
      await writeEvidenceFile(evidenceDirectory, filename, data);
      assertSetupActive(options.setup);
    }

    await writeAdmissionEvidence("admission-descriptor.json", descriptorBytes);

    if (n22Drift) {
      await writeAdmissionEvidence("n22-drift-execution-receipt.json", n22Drift.receiptBytes);
      assertSetupActive(options.setup);
    }

    await writeAdmissionEvidence("consumer-package.json", manifest);
    await writeAdmissionEvidence("source-package.json", sourcePackageManifest);
    assertSetupActive(options.setup);
    await copyEvidenceFile(lockPath, evidenceDirectory, "bun.lock", options.setup);
    assertSetupActive(options.setup);
    await writeAdmissionEvidence("release-candidate-manifest.json", candidateManifest);
    await writeAdmissionEvidence("node-modules-inventory.json", prettyJson(inventory));
    await writeAdmissionEvidence(
      "archive-receipt.json",
      prettyJson({
        candidate: descriptor.candidate,
        candidateArchives: candidateArchiveIdentities,
        actual: archiveFiles,
      }),
    );
    await writeAdmissionEvidence(
      "aeolia-p2.json",
      prettyJson({ ...descriptor.aeoliaP2, canonicalPath: aeoliaP2Path, actual: aeoliaP2Hash }),
    );
    await writeAdmissionEvidence(
      "tool-identities.json",
      prettyJson({
        bun: { ...descriptor.tools.bun, actualSha256: bunHash.sha256 },
        node: { ...descriptor.tools.node, actualSha256: nodeHash.sha256 },
        ...(n22Drift
          ? {
              n22Drift: {
                ...n22Drift.executor,
                actualSha256: n22Drift.executor.sha256,
              },
            }
          : {}),
        bunConfig: {
          ...descriptor.bunConfig,
          path: bunConfigPath,
          actualSha256: bunConfigHash.sha256,
        },
      }),
    );

    assertSetupActive(options.setup);
    scratchPath = await mkdtemp(join(root, ".hesperia-express-admitted-"));
    const scratch = await canonicalDirectory(scratchPath, "admitted scratch");

    assertSetupActive(options.setup);

    if (!samePath(dirname(scratch), root))
      throw new Error("Admitted scratch escaped the consumer root");

    context = {
      root,
      runnerRoot,
      nodeModulesRoot,
      scratchRoot: scratch,
      evidenceDirectory,
      descriptorPath,
      descriptorSha256,
      descriptor,
      ...(n22Drift ? { n22DriftExecutor: n22Drift.executor } : {}),
      nodeExecutable,
      bunConfigPath,
      ownerToken,
      sourcePackageRoot,
      sourcePackageManifestSha256,
      aeolia: options.aeolia,
      bunSha256: bunHash.sha256,
      nodeSha256: nodeHash.sha256,
      bunConfigSha256: bunConfigHash.sha256,
      nodeModulesIdentity,
      candidateArchiveIdentities,
      aeoliaP2Identity,
      nextCommandSequence: 1,
    };

    assertSetupActive(options.setup);
    await writeEvidenceFile(scratch, scratchMarkerName, prettyJson({ token: ownerToken, root }));
    assertSetupActive(options.setup);
    await createAdmittedEvidenceFile(
      context,
      "admission-receipt.json",
      prettyJson({
        schema: descriptor.schema,
        acceptedAt: new Date().toISOString(),
        descriptorSha256,
        root,
        scratchRoot: scratch,
      }),
    );
    assertSetupActive(options.setup);

    return context;
  } catch (cause) {
    await writeEvidenceFile(
      evidenceDirectory,
      "admission-failure.json",
      prettyJson({
        error: errorMessage(cause),
        scratchRoot: context?.scratchRoot ?? scratchPath ?? null,
      }),
    ).catch(() => {});

    if (context) {
      try {
        await cleanupAdmittedScratch(context);
      } catch (cleanupCause) {
        await writeEvidenceFile(
          evidenceDirectory,
          "scratch-cleanup-refused.json",
          prettyJson({ error: errorMessage(cleanupCause), scratchRoot: context.scratchRoot }),
        ).catch(() => {});
      }
    }

    throw cause;
  }
}

export async function verifyAdmittedConsumer(
  context: AdmittedConsumer,
  setup: SetupGuard,
): Promise<void> {
  assertSetupActive(setup);
  const { descriptor, root } = context;

  if (!samePath(await canonicalDirectory(root, "admitted consumer root"), root))
    throw new Error("Admitted consumer root changed during the test");

  if (
    !samePath(
      await canonicalDirectory(context.runnerRoot, "test runner checkout"),
      context.runnerRoot,
    )
  )
    throw new Error("Test runner checkout changed during the test");

  if (
    !samePath(
      await canonicalDirectory(context.sourcePackageRoot, "source package root"),
      context.sourcePackageRoot,
    )
  )
    throw new Error("Source package root changed during the test");

  const sourceManifestPath = await canonicalFile(
    join(context.sourcePackageRoot, "package.json"),
    "source package manifest",
  );

  if (sha256(await readFile(sourceManifestPath)) !== context.sourcePackageManifestSha256)
    throw new Error("Source package manifest changed during the test");

  await assertNoInheritedNodeModules(root);
  assertEmptyRuntimeOverrides();
  await assertNoScratchNodeModules(context, setup);

  const manifestPath = await canonicalFile(
    join(root, "package.json"),
    "admitted consumer package manifest",
  );

  if (sha256(await readFile(manifestPath)) !== descriptor.consumer.manifestSha256.toLowerCase())
    throw new Error("Admitted consumer package.json changed during the test");

  const lockPath = await canonicalFile(join(root, "bun.lock"), "admitted consumer bun.lock");

  if (
    (await hashRegularFile(lockPath, setup)).sha256 !==
    descriptor.consumer.bunLockSha256.toLowerCase()
  )
    throw new Error("Admitted consumer bun.lock changed during the test");

  if ((await hashRegularFile(context.descriptorPath, setup)).sha256 !== context.descriptorSha256)
    throw new Error("Admitted-consumer descriptor changed during the test");

  const candidateDirectory = await canonicalDirectory(
    descriptor.candidate.directory,
    "release candidate directory",
  );

  if (!samePath(candidateDirectory, descriptor.candidate.directory))
    throw new Error("Release candidate directory changed during the test");

  const candidateManifestPath = await canonicalFile(
    join(descriptor.candidate.directory, "manifest.json"),
    "release candidate manifest",
  );

  if (
    (await hashRegularFile(candidateManifestPath, setup)).sha256 !==
    descriptor.candidate.manifestSha256.toLowerCase()
  )
    throw new Error("Release candidate manifest changed during the test");

  const candidateManifest = await readFile(candidateManifestPath);
  const candidateArchiveIdentities = await prevalidateCandidateArchives(
    candidateDirectory,
    candidateManifest,
    descriptor.candidate.commit,
    descriptor.candidate.version,
    setup,
  );

  assert.deepStrictEqual(
    candidateArchiveIdentities,
    context.candidateArchiveIdentities,
    "Release candidate archive identities changed during the test",
  );

  if (
    (await hashRegularFile(candidateManifestPath, setup)).sha256 !==
    descriptor.candidate.manifestSha256.toLowerCase()
  )
    throw new Error("Release candidate manifest changed before archive verification");

  await assertCandidateArchiveIdentities(candidateDirectory, candidateArchiveIdentities, setup);

  const candidate = await readReleaseCandidate(candidateDirectory);

  if (
    (await hashRegularFile(candidateManifestPath, setup)).sha256 !==
    descriptor.candidate.manifestSha256.toLowerCase()
  )
    throw new Error("Release candidate manifest changed while archives were being verified");

  assertCandidateReaderMatches(
    candidate,
    candidateArchiveIdentities,
    descriptor.candidate.commit,
    descriptor.candidate.version,
  );
  await assertCandidateArchiveIdentities(candidateDirectory, candidateArchiveIdentities, setup);

  if (
    candidate.commit !== descriptor.candidate.commit ||
    candidate.version !== descriptor.candidate.version
  )
    throw new Error("Release candidate identity changed during the test");

  await verifySelectedArchives(
    descriptor.candidate.packages,
    candidate,
    descriptor.candidate.directory,
    setup,
  );
  await assertCandidateArchiveIdentities(candidateDirectory, candidateArchiveIdentities, setup);
  const aeoliaP2Before = await captureFileIdentity(
    fileURLToPath(context.aeolia.override),
    "Aeolia P2 archive",
    setup,
  );

  await verifyAeoliaP2(descriptor.aeoliaP2, context.aeolia, setup);
  const aeoliaP2After = await captureFileIdentity(
    context.aeoliaP2Identity.path,
    "Aeolia P2 archive",
    setup,
  );

  assertSameFileIdentity(
    aeoliaP2After,
    context.aeoliaP2Identity,
    "Aeolia P2 archive changed during the test",
  );
  assertSameFileIdentity(
    aeoliaP2After,
    aeoliaP2Before,
    "Aeolia P2 archive changed while it was reverified",
  );

  const bunConfigHash = await hashRegularFile(context.bunConfigPath, setup);

  if (
    bunConfigHash.sha256 !== context.bunConfigSha256 ||
    bunConfigHash.sha256 !== neutralBunConfigSha256.toLowerCase() ||
    (await readFile(context.bunConfigPath, "utf8")) !== neutralBunConfig
  )
    throw new Error("Pinned bunfig.toml changed during the test");

  const bunPath = await canonicalFile(descriptor.tools.bun.path, "admitted Bun executable");

  if (
    !samePath(bunPath, process.execPath) ||
    Bun.version !== "1.4.4" ||
    (await hashRegularFile(bunPath, setup)).sha256 !== context.bunSha256
  )
    throw new Error("Admitted Bun executable changed during the test");

  const nodePath = await canonicalFile(context.nodeExecutable, "admitted Node executable");

  if ((await hashRegularFile(nodePath, setup)).sha256 !== context.nodeSha256)
    throw new Error("Admitted Node executable changed during the test");

  if (context.n22DriftExecutor)
    await verifyN22DriftExecutor(context.n22DriftExecutor, setup, "during final verification");

  const nodeModulesPath = join(root, "node_modules");
  const nodeModulesInfo = await lstat(nodeModulesPath);

  if (!nodeModulesInfo.isDirectory() || nodeModulesInfo.isSymbolicLink())
    throw new Error("Admitted consumer node_modules root was replaced during the test");

  const nodeModulesRoot = await realpath(nodeModulesPath);

  if (!samePath(nodeModulesRoot, context.nodeModulesRoot))
    throw new Error("Admitted consumer node_modules root changed during the test");

  assertContained(root, nodeModulesRoot, "consumer node_modules directory");
  await assertDirectoryIdentity(
    nodeModulesPath,
    root,
    context.nodeModulesIdentity,
    "consumer node_modules directory",
  );

  const inventory = await readNodeModulesInventory(nodeModulesRoot, setup);

  if (
    sha256(canonicalInventoryBytes(inventory)) !==
    descriptor.nodeModules.inventorySha256.toLowerCase()
  )
    throw new Error("Installed node_modules inventory changed during the test");

  const expectedVersions = expectedInstalledPackages(
    descriptor.candidate.packages,
    descriptor.schema,
  );

  assertInstalledPackageVersions(inventory.packages, expectedVersions);
  await assertRootPackageAliases(
    nodeModulesRoot,
    inventory,
    expectedVersions,
    admittedRootPackageAliases(descriptor.schema),
  );
  await assertDirectoryIdentity(
    nodeModulesPath,
    root,
    context.nodeModulesIdentity,
    "consumer node_modules directory",
  );
}

/**
 * Recheck the small admitted inputs and the executable for one child launch.
 * The caller performs the recursive scratch check immediately afterward. This
 * does not reread candidate archives or rebuild the installed-tree inventory.
 */
export async function verifyAdmittedCommandInputs(
  context: AdmittedConsumer,
  executablePath: string,
  setup: SetupGuard,
  caseId?: AdmittedCommandCase,
): Promise<void> {
  assertSetupActive(setup);

  if (caseId !== undefined && caseId !== "N22-DRIFT")
    throw new TypeError("Unsupported admitted command case");

  const { descriptor, root } = context;

  for (const [path, label] of [
    [root, "admitted consumer root"],
    [context.runnerRoot, "test runner checkout"],
    [context.sourcePackageRoot, "source package root"],
    [descriptor.candidate.directory, "release candidate directory"],
  ] as const) {
    if (!samePath(await canonicalDirectory(path, label), path))
      throw new Error(`${label} changed before child launch`);

    assertSetupActive(setup);
  }

  await assertNoInheritedNodeModules(root);
  assertEmptyRuntimeOverrides();

  await assertSmallFileHash(
    context.descriptorPath,
    context.descriptorSha256,
    "admitted-consumer descriptor",
    setup,
  );
  await assertSmallFileHash(
    join(context.sourcePackageRoot, "package.json"),
    context.sourcePackageManifestSha256,
    "source package manifest",
    setup,
  );
  await assertSmallFileHash(
    join(root, "package.json"),
    descriptor.consumer.manifestSha256,
    "admitted consumer package manifest",
    setup,
  );
  await assertSmallFileHash(
    join(root, "bun.lock"),
    descriptor.consumer.bunLockSha256,
    "admitted consumer bun.lock",
    setup,
  );
  const candidateManifestPath = join(descriptor.candidate.directory, "manifest.json");

  await assertSmallFileHash(
    candidateManifestPath,
    descriptor.candidate.manifestSha256,
    "release candidate manifest",
    setup,
  );
  await assertSmallFileHash(
    context.bunConfigPath,
    context.bunConfigSha256,
    "pinned neutral bunfig.toml",
    setup,
  );

  if ((await readFile(context.bunConfigPath, "utf8")) !== neutralBunConfig)
    throw new Error("Pinned bunfig.toml changed before child launch");

  await assertCandidateArchiveIdentities(
    descriptor.candidate.directory,
    context.candidateArchiveIdentities,
    setup,
  );
  await assertSameCurrentFileIdentity(context.aeoliaP2Identity, "Aeolia P2 archive", setup);

  const nodeModulesPath = join(root, "node_modules");

  await assertDirectoryIdentity(
    nodeModulesPath,
    root,
    context.nodeModulesIdentity,
    "consumer node_modules directory",
  );

  const executable = await canonicalFile(executablePath, "child executable");

  if (caseId === "N22-DRIFT") {
    const n22DriftExecutor = context.n22DriftExecutor;

    if (!n22DriftExecutor) throw new Error("N22-DRIFT exact executor receipt was not selected");

    if (!samePath(executable, n22DriftExecutor.path))
      throw new Error("N22-DRIFT child executable differs from its reviewed receipt");

    await verifyN22DriftExecutor(n22DriftExecutor, setup, "before child launch");
  } else if (context.n22DriftExecutor && samePath(executable, context.n22DriftExecutor.path)) {
    throw new Error("N22-DRIFT child executable requires its named case selection");
  } else if (samePath(executable, descriptor.tools.bun.path)) {
    if (!samePath(executable, process.execPath) || Bun.version !== "1.4.4")
      throw new Error("Bun child does not use the admitted current 1.4.4 executable");

    await assertSmallFileHash(executable, context.bunSha256, "Bun executable", setup);
  } else if (samePath(executable, context.nodeExecutable)) {
    await assertSmallFileHash(executable, context.nodeSha256, "Node executable", setup);
  } else {
    throw new Error("Child executable is neither the admitted Bun nor Node executable");
  }

  assertSetupActive(setup);
}

export async function cleanupAdmittedScratch(context: AdmittedConsumer): Promise<void> {
  await assertAdmittedScratchOwned(context);
  await rm(context.scratchRoot, { recursive: true, force: false });
}

export async function assertNoScratchNodeModules(
  context: AdmittedConsumer,
  setup: SetupGuard,
): Promise<void> {
  await assertAdmittedScratchOwned(context);

  async function visit(directory: string): Promise<void> {
    assertSetupActive(setup);
    const entries = await readdir(directory, { withFileTypes: true });

    for (const entry of entries) {
      assertSetupActive(setup);

      if (entry.name === "node_modules")
        throw new Error(
          `Admitted scratch contains a local node_modules directory: ${join(directory, entry.name)}`,
        );

      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) await visit(join(directory, entry.name));
    }
  }

  await visit(context.scratchRoot);
}

async function assertAdmittedScratchOwned(context: AdmittedConsumer): Promise<void> {
  const root = await canonicalDirectory(context.root, "admitted consumer root before cleanup");
  const info = await lstat(context.scratchRoot);

  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error("Refusing to clean scratch that is no longer a real directory");

  const scratch = await realpath(context.scratchRoot);

  if (!samePath(scratch, context.scratchRoot) || !samePath(dirname(scratch), root))
    throw new Error("Refusing to clean scratch outside the original consumer root");

  const markerPath = join(scratch, scratchMarkerName);
  const markerInfo = await lstat(markerPath);

  if (!markerInfo.isFile() || markerInfo.isSymbolicLink())
    throw new Error("Refusing to clean scratch without its regular ownership marker");

  const marker = parseJsonObject(await readFile(markerPath), "scratch ownership marker");

  if (marker.token !== context.ownerToken || marker.root !== context.root)
    throw new Error("Refusing to clean scratch with a mismatched ownership marker");
}

export async function createAdmittedEvidenceFile(
  context: AdmittedConsumer,
  filename: string,
  data: Uint8Array | string,
): Promise<void> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(filename))
    throw new TypeError("Evidence filenames must be simple file names");

  const directory = await canonicalDirectory(
    context.evidenceDirectory,
    "admitted evidence directory",
  );

  if (!samePath(directory, context.evidenceDirectory))
    throw new Error("Admitted evidence directory changed");

  await writeEvidenceFile(directory, filename, data);
}

export async function copyAdmittedEvidenceTree(
  context: AdmittedConsumer,
  source: string,
  destinationName: string,
  setup: SetupGuard,
): Promise<void> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(destinationName))
    throw new TypeError("Evidence directory names must be simple path components");

  await assertAdmittedScratchOwned(context);
  const sourceRoot = await canonicalDirectory(source, "generated build evidence");

  assertContained(context.scratchRoot, sourceRoot, "generated build evidence");
  const evidenceDirectory = await canonicalDirectory(
    context.evidenceDirectory,
    "admitted evidence directory",
  );
  const destinationRoot = join(evidenceDirectory, destinationName);

  await mkdir(destinationRoot);

  async function copyDirectory(
    sourceDirectory: string,
    destinationDirectory: string,
  ): Promise<void> {
    assertSetupActive(setup);
    const entries = await readdir(sourceDirectory, { withFileTypes: true });

    entries.sort((left, right) => compareText(left.name, right.name));

    for (const entry of entries) {
      assertSetupActive(setup);
      const sourcePath = join(sourceDirectory, entry.name);
      const destinationPath = join(destinationDirectory, entry.name);
      const info = await lstat(sourcePath);

      if (info.isSymbolicLink())
        throw new Error(`Generated build evidence contains a link: ${sourcePath}`);

      if (info.isDirectory()) {
        await mkdir(destinationPath);
        await copyDirectory(sourcePath, destinationPath);
      } else if (info.isFile()) {
        const before = await hashRegularFile(sourcePath, setup);

        await copyFile(sourcePath, destinationPath, fsConstants.COPYFILE_EXCL);
        const after = await hashRegularFile(destinationPath, setup);

        if (before.bytes !== after.bytes || before.sha256 !== after.sha256)
          throw new Error(`Generated build evidence changed while copying: ${sourcePath}`);
      } else {
        throw new Error(`Unsupported generated build evidence entry: ${sourcePath}`);
      }
    }
  }

  await copyDirectory(sourceRoot, destinationRoot);
  await assertAdmittedScratchOwned(context);
}

export async function journalAdmittedCommand(
  context: AdmittedConsumer,
  command: {
    readonly argv: readonly string[];
    readonly cwd: string;
    readonly pid: number | null;
    readonly startedAt: string;
    readonly endedAt: string;
    readonly exitCode: number | null;
    readonly signal: string | null;
    readonly stdout: string;
    readonly stderr: string;
    readonly failure?: string;
  },
): Promise<void> {
  const sequence = String(context.nextCommandSequence++).padStart(3, "0");

  await createAdmittedEvidenceFile(context, `command-${sequence}.json`, prettyJson(command));
}

export function admittedBunArguments(context: AdmittedConsumer, args: readonly string[]): string[] {
  return ["--no-env-file", "--no-install", `--config=${context.bunConfigPath}`, ...args];
}

export function admittedChildEnvironment(): Record<string, string> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );

  env.BUN_OPTIONS = "";
  env.NODE_OPTIONS = "";
  env.NODE_PATH = "";
  return env;
}

function isWithinDirectory(parent: string, child: string): boolean {
  const path = relative(parent, child);

  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

async function verifySelectedArchives(
  pins: readonly ArchivePin[],
  candidate: Awaited<ReturnType<typeof readReleaseCandidate>>,
  candidateDirectory: string,
  setup: SetupGuard,
): Promise<
  readonly {
    readonly name: string;
    readonly path: string;
    readonly bytes: number;
    readonly sha256: string;
    readonly integrity: string;
  }[]
> {
  assert.deepStrictEqual(
    pins.map((pin) => pin.name).sort(compareText),
    [...hesperiaNames].sort(compareText),
    "The admitted candidate must include exactly the four Hesperia packages",
  );
  const actual = [];

  for (const pin of pins) {
    assertSetupActive(setup);
    const item = candidate.packages.find((package_) => package_.name === pin.name);

    if (
      item === undefined ||
      item.version !== pin.version ||
      item.version !== candidate.version ||
      item.file !== pin.file ||
      item.integrity !== pin.integrity
    )
      throw new Error(`Release candidate metadata differs for ${pin.name}`);

    const path = await canonicalFile(resolve(candidateDirectory, item.file), `${pin.name} archive`);

    assertContained(candidateDirectory, path, `${pin.name} archive`);
    const hash = await hashRegularFile(path, setup);

    if (hash.bytes !== pin.bytes || hash.sha256 !== pin.sha256.toLowerCase())
      throw new Error(`Release archive differs for ${pin.name}`);

    actual.push({
      name: pin.name,
      path,
      bytes: hash.bytes,
      sha256: hash.sha256,
      integrity: item.integrity,
    });
  }

  return actual;
}

async function prevalidateCandidateArchives(
  candidateDirectory: string,
  manifestBytes: Uint8Array,
  expectedCommit: string,
  expectedVersion: string,
  setup: SetupGuard,
): Promise<readonly CandidateArchiveIdentity[]> {
  assertSetupActive(setup);
  const manifest = parseJsonObject(manifestBytes, "release candidate manifest");

  if (
    manifest.schema !== 1 ||
    typeof manifest.version !== "string" ||
    typeof manifest.channel !== "string"
  )
    throw new TypeError("Invalid release candidate manifest");

  if (typeof manifest.commit !== "string" || !/^[a-f0-9]{40}$/u.test(manifest.commit))
    throw new TypeError("Invalid release candidate commit");

  if (manifest.commit !== expectedCommit || manifest.version !== expectedVersion)
    throw new Error("Release candidate identity differs from the reviewed descriptor");

  if (!Array.isArray(manifest.packages) || manifest.packages.length === 0)
    throw new TypeError("Release candidate has no packages");

  const names = new Set<string>();
  const files = new Set<string>();
  const rows: CandidateArchiveRow[] = [];

  for (const [index, value] of manifest.packages.entries()) {
    assertSetupActive(setup);
    const row = object(value, `release candidate package ${index}`);

    if (typeof row.name !== "string" || row.name.length === 0)
      throw new TypeError(`Invalid release candidate package name at row ${index}`);

    if (typeof row.version !== "string" || row.version !== manifest.version)
      throw new TypeError(`Release candidate package version differs at row ${index}`);

    if (
      typeof row.file !== "string" ||
      !/^archives\/[A-Za-z0-9][A-Za-z0-9._-]*\.tgz$/u.test(row.file)
    )
      throw new TypeError(`Release candidate archive path is invalid at row ${index}`);

    if (
      typeof row.integrity !== "string" ||
      !/^sha512-[A-Za-z0-9+/]{85}[AQgw]==$/u.test(row.integrity)
    )
      throw new TypeError(`Release candidate archive integrity is invalid at row ${index}`);

    if (names.has(row.name) || files.has(row.file))
      throw new TypeError(`Duplicate release candidate package or archive at row ${index}`);

    names.add(row.name);
    files.add(row.file);
    rows.push({ name: row.name, version: row.version, file: row.file, integrity: row.integrity });
  }

  const archivesDirectory = await canonicalDirectory(
    join(candidateDirectory, "archives"),
    "candidate archives directory",
  );

  assertContained(candidateDirectory, archivesDirectory, "candidate archives directory");
  const identities: CandidateArchiveIdentity[] = [];

  for (const row of rows) {
    assertSetupActive(setup);
    const archivePath = await canonicalFile(
      resolve(candidateDirectory, row.file),
      `${row.name} candidate archive`,
    );

    assertContained(candidateDirectory, archivePath, `${row.name} candidate archive`);
    assertContained(archivesDirectory, archivePath, `${row.name} candidate archive`);
    const identity = await captureFileIdentity(archivePath, `${row.name} candidate archive`, setup);

    identities.push({ ...identity, ...row });
  }

  return identities;
}

function assertCandidateReaderMatches(
  candidate: Awaited<ReturnType<typeof readReleaseCandidate>>,
  identities: readonly CandidateArchiveIdentity[],
  expectedCommit: string,
  expectedVersion: string,
): void {
  assert.equal(
    candidate.commit,
    expectedCommit,
    "Release candidate commit differs from prevalidated manifest",
  );
  assert.equal(
    candidate.version,
    expectedVersion,
    "Release candidate version differs from prevalidated manifest",
  );
  assert.equal(
    candidate.packages.length,
    identities.length,
    "Release candidate archive count changed after prevalidation",
  );

  for (const [index, identity] of identities.entries()) {
    const row = candidate.packages[index];

    assert.ok(row, `Release candidate archive row ${index} is missing after verification`);
    assert.deepStrictEqual(
      { name: row.name, version: row.version, file: row.file, integrity: row.integrity },
      {
        name: identity.name,
        version: identity.version,
        file: identity.file,
        integrity: identity.integrity,
      },
      `Release candidate archive row ${index} changed after prevalidation`,
    );
  }
}

async function assertCandidateArchiveIdentities(
  candidateDirectory: string,
  identities: readonly CandidateArchiveIdentity[],
  setup: SetupGuard,
): Promise<void> {
  const archivesDirectory = await canonicalDirectory(
    join(candidateDirectory, "archives"),
    "candidate archives directory",
  );

  for (const expected of identities) {
    assertSetupActive(setup);
    const path = await canonicalFile(
      resolve(candidateDirectory, expected.file),
      `${expected.name} candidate archive`,
    );

    assertContained(candidateDirectory, path, `${expected.name} candidate archive`);
    assertContained(archivesDirectory, path, `${expected.name} candidate archive`);
    const actual = await captureFileIdentity(path, `${expected.name} candidate archive`, setup);

    assertSameFileIdentity(actual, expected, `${expected.name} candidate archive identity changed`);
  }
}

async function captureFileIdentity(
  path: string,
  label: string,
  setup: SetupGuard,
): Promise<FileIdentity> {
  assertSetupActive(setup);
  const canonicalPath = await canonicalFile(path, label);
  const info = await lstat(canonicalPath);

  assertSetupActive(setup);

  if (!info.isFile() || info.isSymbolicLink())
    throw new TypeError(`${label} must remain a regular file`);

  return {
    path: canonicalPath,
    size: info.size,
    mtimeMs: info.mtimeMs,
    ctimeMs: info.ctimeMs,
    ino: info.ino,
    dev: info.dev,
  };
}

async function captureDirectoryIdentity(
  path: string,
  root: string,
  label: string,
): Promise<DirectoryIdentity> {
  const canonicalPath = await canonicalDirectory(path, label);

  assertContained(root, canonicalPath, label);
  const info = await lstat(canonicalPath);

  if (!info.isDirectory() || info.isSymbolicLink())
    throw new TypeError(`${label} must remain a real directory`);

  return { path: canonicalPath, ino: info.ino, dev: info.dev };
}

async function assertDirectoryIdentity(
  path: string,
  root: string,
  expected: DirectoryIdentity,
  label: string,
): Promise<void> {
  const actual = await captureDirectoryIdentity(path, root, label);

  assert.deepStrictEqual(actual, expected, `${label} was replaced`);
}

async function assertSameCurrentFileIdentity(
  expected: FileIdentity,
  label: string,
  setup: SetupGuard,
): Promise<void> {
  const actual = await captureFileIdentity(expected.path, label, setup);

  assertSameFileIdentity(actual, expected, `${label} identity changed`);
}

function assertSameFileIdentity(
  actual: FileIdentity,
  expected: FileIdentity,
  message: string,
): void {
  assert.deepStrictEqual(
    actual,
    {
      path: expected.path,
      size: expected.size,
      mtimeMs: expected.mtimeMs,
      ctimeMs: expected.ctimeMs,
      ino: expected.ino,
      dev: expected.dev,
    },
    message,
  );
}

async function assertSmallFileHash(
  path: string,
  expectedSha256: string,
  label: string,
  setup: SetupGuard,
): Promise<void> {
  assertSetupActive(setup);
  const canonicalPath = await canonicalFile(path, label);
  const actual = await hashRegularFile(canonicalPath, setup);

  if (actual.sha256 !== expectedSha256.toLowerCase())
    throw new Error(`${label} changed before child launch`);
}

async function verifyAeoliaP2(
  expected: ConsumerDescriptor["aeoliaP2"],
  actual: AeoliaInstallSpec,
  setup: SetupGuard,
): Promise<string> {
  if (
    expected.version !== p2Version ||
    expected.bytes !== p2Bytes ||
    expected.sha256.toLowerCase() !== p2Sha256.toLowerCase() ||
    expected.integrity !== p2Integrity
  )
    throw new Error("Descriptor does not select the reviewed Aeolia P2 archive");

  if (actual.dependency !== p2Version || !actual.override.startsWith("file:"))
    throw new Error("Source package root does not select the Aeolia P2 file override");

  const path = await canonicalFile(fileURLToPath(actual.override), "Aeolia P2 archive");

  if (!samePath(path, await canonicalFile(expected.path, "expected Aeolia P2 archive")))
    throw new Error("Aeolia P2 override path differs from the descriptor");

  if (actual.override !== pathToFileURL(path).href)
    throw new Error("Aeolia P2 override is not the canonical file URL");

  const hash = await hashRegularFile(path, setup);

  if (
    hash.bytes !== p2Bytes ||
    hash.sha256 !== p2Sha256.toLowerCase() ||
    `sha512-${hash.sha512}` !== p2Integrity
  )
    throw new Error("Aeolia P2 archive bytes differ from the reviewed identity");

  return path;
}

function admittedRuntimeVersions(
  schema: ConsumerDescriptor["schema"],
): Readonly<Record<string, string>> {
  if (schema === h3NodeDescriptorSchema || schema === h3BunDescriptorSchema)
    return h3RuntimeVersions;

  if (schema === nodeFrameworkDescriptorSchema)
    return { express: expressVersions.express, ...nodeFrameworkVersions };

  if (schema === elysiaDescriptorSchema)
    return { express: expressVersions.express, ...elysiaVersions };

  return { express: expressVersions.express };
}

function admittedTypeVersions(
  schema: ConsumerDescriptor["schema"],
): Readonly<Record<string, string>> {
  if (schema === h3NodeDescriptorSchema) return h3NodeTypes;

  if (schema === h3BunDescriptorSchema) return h3BunTypes;

  if (schema === elysiaDescriptorSchema)
    return {
      "@types/express": expressVersions["@types/express"],
      "@types/node": expressVersions["@types/node"],
      "@types/bun": elysiaDeclarationVersions["@types/bun"],
    };

  return {
    "@types/express": expressVersions["@types/express"],
    "@types/node": expressVersions["@types/node"],
  };
}

function admittedOverrideVersions(
  schema: ConsumerDescriptor["schema"],
): Readonly<Record<string, string>> {
  if (schema === h3NodeDescriptorSchema) return { ...h3RuntimeVersions, ...h3NodeTypes };

  if (schema === h3BunDescriptorSchema) return { ...h3RuntimeVersions, ...h3BunTypes };

  if (schema === elysiaDescriptorSchema)
    return { ...expressVersions, ...elysiaVersions, ...elysiaDeclarationVersions };

  return schema === nodeFrameworkDescriptorSchema
    ? { ...expressVersions, ...nodeFrameworkVersions }
    : expressVersions;
}

function admittedRootPackageAliases(schema: ConsumerDescriptor["schema"]): readonly string[] {
  const base = ["aeolia", ...hesperiaNames, "typescript"];

  if (schema === h3NodeDescriptorSchema) return [...base, "h3", "srvx", "@types/node"];

  if (schema === h3BunDescriptorSchema) return [...base, "h3", "srvx", "@types/node", "@types/bun"];

  if (schema === elysiaDescriptorSchema)
    return [
      ...base,
      "express",
      "@types/express",
      "@types/node",
      ...Object.keys(elysiaVersions),
      "@types/bun",
    ];

  return [
    ...base,
    "express",
    "@types/express",
    "@types/node",
    ...(schema === nodeFrameworkDescriptorSchema ? Object.keys(nodeFrameworkVersions) : []),
  ];
}

function assertConsumerManifest(
  manifest: Record<string, unknown>,
  candidateDirectory: string,
  packages: readonly ArchivePin[],
  aeolia: AeoliaInstallSpec,
  schema: ConsumerDescriptor["schema"],
): void {
  exactKeys(
    manifest,
    ["name", "private", "type", "dependencies", "devDependencies", "overrides"],
    "consumer manifest",
  );
  assert.deepStrictEqual(
    { name: manifest.name, private: manifest.private, type: manifest.type },
    { name: "hesperia-hosting-installed-http-consumer", private: true, type: "module" },
  );

  const byName = new Map(packages.map((package_) => [package_.name, package_]));
  const dependencies: Record<string, string> = {
    aeolia: aeolia.dependency,
    ...admittedRuntimeVersions(schema),
  };
  const overrides: Record<string, string> = {
    aeolia: aeolia.override,
    ...admittedOverrideVersions(schema),
  };

  for (const name of hesperiaNames) {
    const package_ = byName.get(name);

    if (!package_) throw new Error("Descriptor omitted " + name);
    const archive = packageArchivePath(candidateDirectory, package_.file);

    dependencies[name] = archive;
    overrides[name] = archive;
  }

  assert.deepStrictEqual(
    manifest.dependencies,
    dependencies,
    "Consumer runtime dependencies differ",
  );
  assert.deepStrictEqual(
    manifest.devDependencies,
    admittedTypeVersions(schema),
    "Consumer declaration dependencies differ",
  );
  assert.deepStrictEqual(manifest.overrides, overrides, "Consumer overrides differ");
}

async function readNodeModulesInventory(
  root: string,
  setup: SetupGuard,
): Promise<NodeModulesInventory> {
  const entries: NodeModulesEntry[] = [];
  const packages: PackagePin[] = [];
  const nodeModulesRoot = await realpath(root);

  async function visit(directory: string, prefix: string): Promise<void> {
    assertSetupActive(setup);
    const before = await lstat(directory);

    if (!before.isDirectory() || before.isSymbolicLink())
      throw new Error(`node_modules directory changed: ${prefix}`);

    const names = await readdir(directory);

    names.sort(compareText);

    for (const name of names) {
      assertSetupActive(setup);
      const path = join(directory, name);
      const relativePath = prefix ? `${prefix}/${name}` : name;
      const info = await lstat(path);

      if (info.isSymbolicLink()) {
        const target = await readlink(path);
        const canonical = await realpath(path);

        assertContained(nodeModulesRoot, canonical, `node_modules link ${relativePath}`);

        if (target !== (await readlink(path)) || !samePath(canonical, await realpath(path)))
          throw new Error(`node_modules link changed: ${relativePath}`);

        entries.push({
          path: relativePath,
          kind: "link",
          target,
          canonicalTarget: toPosix(relative(nodeModulesRoot, canonical)),
        });
      } else if (info.isDirectory()) {
        entries.push({ path: relativePath, kind: "directory" });
        await visit(path, relativePath);
      } else if (info.isFile()) {
        const hash = await hashRegularFile(path, setup);

        entries.push({ path: relativePath, kind: "file", bytes: hash.bytes, sha256: hash.sha256 });

        if (name === "package.json") {
          const bytes = await readFile(path);

          if (sha256(bytes) !== hash.sha256)
            throw new Error(`Package manifest changed while reading: ${relativePath}`);

          const manifest = parseJsonObject(bytes, `node_modules/${relativePath}`);
          const packageName = packageRootName(prefix);

          if (
            packageName !== undefined &&
            manifest.name === packageName &&
            typeof manifest.version === "string"
          ) {
            packages.push({
              path: toPosix(prefix),
              name: manifest.name,
              version: manifest.version,
              manifestSha256: hash.sha256,
            });
          }
        }
      } else {
        throw new Error(`Unsupported node_modules filesystem entry: ${relativePath}`);
      }
    }

    const afterNames = await readdir(directory);

    afterNames.sort(compareText);
    const after = await lstat(directory);

    if (
      JSON.stringify(names) !== JSON.stringify(afterNames) ||
      !after.isDirectory() ||
      after.isSymbolicLink() ||
      before.mtimeMs !== after.mtimeMs ||
      before.ctimeMs !== after.ctimeMs
    )
      throw new Error(`node_modules directory changed while inventorying: ${prefix}`);
  }

  await visit(nodeModulesRoot, "");
  entries.sort((left, right) => compareText(left.path, right.path));
  packages.sort((left, right) => compareText(left.path, right.path));

  for (const package_ of packages) {
    const manifestPath = `${package_.path}/package.json`;
    const entry = entries.find((item) => item.path === manifestPath && item.kind === "file");

    if (entry?.kind !== "file" || entry.sha256 !== package_.manifestSha256)
      throw new Error(`Installed package metadata is not bound to its file hash: ${manifestPath}`);
  }

  return { entries, packages };
}

function canonicalInventoryBytes(inventory: NodeModulesInventory): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({ entries: inventory.entries, packages: inventory.packages }),
  );
}

function expectedInstalledPackages(
  packages: readonly ArchivePin[],
  schema: ConsumerDescriptor["schema"],
): Map<string, string> {
  const profileVersions =
    schema === h3NodeDescriptorSchema
      ? h3NodeVersions
      : schema === h3BunDescriptorSchema
        ? h3BunVersions
        : schema === nodeFrameworkDescriptorSchema
          ? {
              ...expressVersions,
              ...nodeFrameworkVersions,
            }
          : schema === elysiaDescriptorSchema
            ? {
                ...expressVersions,
                ...elysiaVersions,
                ...elysiaDeclarationVersions,
              }
            : expressVersions;

  return new Map([
    ["aeolia", p2Version],
    ["typescript", "7.0.2"],
    ...Object.entries(profileVersions),
    ...packages.map((package_) => [package_.name, package_.version] as const),
  ]);
}

function assertInstalledPackageVersions(
  packages: readonly PackagePin[],
  expected: ReadonlyMap<string, string>,
): void {
  const found = new Set<string>();

  for (const package_ of packages) {
    const version = expected.get(package_.name);

    if (version === undefined) continue;

    if (package_.version !== version)
      throw new Error(`Installed ${package_.name} version differs from ${version}`);

    found.add(package_.name);
  }

  for (const name of expected.keys()) {
    if (!found.has(name)) throw new Error(`Installed package inventory omitted ${name}`);
  }
}

async function assertRootPackageAliases(
  nodeModulesRoot: string,
  inventory: NodeModulesInventory,
  versions: ReadonlyMap<string, string>,
  names: readonly string[],
): Promise<void> {
  for (const name of names) {
    const version = versions.get(name);

    if (version === undefined)
      throw new Error(`No selected version exists for root package ${name}`);

    const alias = join(nodeModulesRoot, ...name.split("/"));
    const target = await realpath(alias);

    assertContained(nodeModulesRoot, target, `node_modules package ${name}`);
    const manifestPath = await canonicalFile(
      join(target, "package.json"),
      `${name} package manifest`,
    );
    const bytes = await readFile(manifestPath);
    const manifest = parseJsonObject(bytes, `${name} package manifest`);

    if (manifest.name !== name || manifest.version !== version)
      throw new Error(`Root package alias ${name} resolves to an unexpected package identity`);

    const manifestHash = sha256(bytes);
    const relativeManifestPath = toPosix(relative(nodeModulesRoot, manifestPath));
    const inventoryEntry = inventory.entries.find(
      (entry) => entry.path === relativeManifestPath && entry.kind === "file",
    );

    if (inventoryEntry?.kind !== "file" || inventoryEntry.sha256 !== manifestHash)
      throw new Error(`Root package alias ${name} is not bound by the reviewed inventory`);
  }
}

function parseDescriptor(bytes: Uint8Array): ConsumerDescriptor {
  const value = parseJsonObject(bytes, "admitted-consumer descriptor");

  exactKeys(
    value,
    [
      "schema",
      "source",
      "consumer",
      "candidate",
      "aeoliaP2",
      "tools",
      "bunConfig",
      "nodeModules",
      "evidenceDirectory",
    ],
    "descriptor",
  );
  const schema = value.schema;

  if (
    schema !== descriptorSchema &&
    schema !== nodeFrameworkDescriptorSchema &&
    schema !== h3NodeDescriptorSchema &&
    schema !== h3BunDescriptorSchema &&
    schema !== elysiaDescriptorSchema
  )
    throw new TypeError("Unsupported admitted-consumer schema");

  const source = object(value.source, "source");

  exactKeys(source, ["commit", "tree", "selectionRecordSha256"], "source");
  const sourceCommit = gitId(source.commit, "source commit");
  const sourceTree = gitId(source.tree, "source tree");
  const selectionRecordSha256 = sha256String(
    source.selectionRecordSha256,
    "selection record digest",
  );

  const consumer = object(value.consumer, "consumer");

  exactKeys(consumer, ["root", "manifestSha256", "bunLockSha256"], "consumer");
  const consumerRoot = nonempty(consumer.root, "consumer root");
  const consumerManifestSha256 = sha256String(consumer.manifestSha256, "consumer manifest digest");
  const bunLockSha256 = sha256String(consumer.bunLockSha256, "bun.lock digest");

  const candidate = object(value.candidate, "candidate");

  exactKeys(
    candidate,
    ["directory", "manifestSha256", "commit", "version", "packages"],
    "candidate",
  );
  const candidateCommit = gitId(candidate.commit, "candidate commit");

  assert.equal(
    candidateCommit,
    sourceCommit,
    "Candidate commit differs from selected source commit",
  );
  const candidateDirectory = nonempty(candidate.directory, "candidate directory");
  const candidateManifestSha256 = sha256String(
    candidate.manifestSha256,
    "candidate manifest digest",
  );
  const candidateVersion = nonempty(candidate.version, "candidate version");

  if (!Array.isArray(candidate.packages))
    throw new TypeError("Candidate packages must be an array");

  const candidatePackages = candidate.packages.map((entry, index) => parseArchivePin(entry, index));

  const aeolia = object(value.aeoliaP2, "Aeolia P2");

  exactKeys(aeolia, ["version", "path", "bytes", "sha256", "integrity"], "Aeolia P2");
  const aeoliaP2 = {
    version: nonempty(aeolia.version, "Aeolia version"),
    path: nonempty(aeolia.path, "Aeolia path"),
    bytes: positiveInteger(aeolia.bytes, "Aeolia bytes"),
    sha256: sha256String(aeolia.sha256, "Aeolia SHA-256"),
    integrity: nonempty(aeolia.integrity, "Aeolia integrity"),
  };

  const tools = object(value.tools, "tools");

  exactKeys(tools, ["bun", "node"], "tools");
  const bun = parseTool(tools.bun, "Bun");
  const node = parseTool(tools.node, "Node");

  assert.equal(bun.version, "1.4.4", "Descriptor Bun version must be 1.4.4");
  assert.equal(node.version, "22.23.2", "Descriptor Node version must be 22.23.2");

  const bunConfig = object(value.bunConfig, "bunfig");

  exactKeys(bunConfig, ["path", "sha256"], "bunfig");
  const bunConfigPath = nonempty(bunConfig.path, "bunfig path");
  const bunConfigSha256 = sha256String(bunConfig.sha256, "bunfig SHA-256");

  const nodeModules = object(value.nodeModules, "node_modules inventory");

  exactKeys(nodeModules, ["inventorySha256"], "node_modules inventory");
  const inventorySha256 = sha256String(
    nodeModules.inventorySha256,
    "node_modules inventory SHA-256",
  );

  return {
    schema,
    source: { commit: sourceCommit, tree: sourceTree, selectionRecordSha256 },
    consumer: { root: consumerRoot, manifestSha256: consumerManifestSha256, bunLockSha256 },
    candidate: {
      directory: candidateDirectory,
      manifestSha256: candidateManifestSha256,
      commit: candidateCommit,
      version: candidateVersion,
      packages: candidatePackages,
    },
    aeoliaP2,
    tools: { bun, node },
    bunConfig: { path: bunConfigPath, sha256: bunConfigSha256 },
    nodeModules: { inventorySha256 },
    evidenceDirectory: nonempty(value.evidenceDirectory, "evidence directory"),
  };
}

function parseArchivePin(value: unknown, index: number): ArchivePin {
  const pin = object(value, `candidate package ${index}`);

  exactKeys(
    pin,
    ["name", "version", "file", "bytes", "sha256", "integrity"],
    `candidate package ${index}`,
  );
  return {
    name: nonempty(pin.name, "package name"),
    version: nonempty(pin.version, "package version"),
    file: nonempty(pin.file, "package archive path"),
    bytes: positiveInteger(pin.bytes, "package archive bytes"),
    sha256: sha256String(pin.sha256, "package archive SHA-256"),
    integrity: nonempty(pin.integrity, "package archive integrity"),
  };
}

function parseTool(value: unknown, name: string): ToolPin {
  const tool = object(value, `${name} tool`);

  exactKeys(tool, ["path", "version", "sha256"], `${name} tool`);
  return {
    path: nonempty(tool.path, `${name} path`),
    version: nonempty(tool.version, `${name} version`),
    sha256: sha256String(tool.sha256, `${name} SHA-256`),
  };
}

async function admitN22DriftExecutor(
  selection: N22DriftReceiptSelection,
  descriptor: ConsumerDescriptor,
  descriptorSha256: string,
  baselineNodeExecutable: string,
  setup: SetupGuard,
): Promise<SelectedN22DriftExecutor> {
  assertSetupActive(setup);

  const selected = object(selection, "N22-DRIFT receipt selection");

  exactKeys(
    selected,
    ["caseId", "receiptPath", "expectedReceiptSha256"],
    "N22-DRIFT receipt selection",
  );

  if (selected.caseId !== "N22-DRIFT")
    throw new TypeError("N22-DRIFT receipt selection must name its fixed case");

  if (descriptor.schema !== descriptorSchema)
    throw new Error("N22-DRIFT receipt requires the Express admitted-consumer profile");

  const receiptPath = await canonicalFile(
    nonempty(selected.receiptPath, "N22-DRIFT receipt path"),
    "N22-DRIFT execution receipt",
  );
  const expectedReceiptSha256 = sha256String(
    selected.expectedReceiptSha256,
    "N22-DRIFT receipt SHA-256",
  ).toLowerCase();
  const receiptInfo = await lstat(receiptPath);

  if (receiptInfo.size > 64 * 1024) throw new RangeError("N22-DRIFT receipt exceeds 64 KiB");

  const receiptBytes = await readFile(receiptPath);

  assertSetupActive(setup);

  if (receiptBytes.length > 64 * 1024) throw new RangeError("N22-DRIFT receipt exceeds 64 KiB");

  const receiptSha256 = sha256(receiptBytes);

  if (receiptSha256 !== expectedReceiptSha256)
    throw new Error("N22-DRIFT receipt differs from its separately reviewed SHA-256");

  const receipt = parseJsonObject(receiptBytes, "N22-DRIFT execution receipt");

  exactKeys(
    receipt,
    ["schema", "caseId", "descriptorSha256", "executor"],
    "N22-DRIFT execution receipt",
  );

  if (receipt.schema !== n22DriftReceiptSchema)
    throw new TypeError("Unsupported N22-DRIFT execution receipt schema");

  if (receipt.caseId !== "N22-DRIFT")
    throw new TypeError("N22-DRIFT execution receipt names a different case");

  if (
    sha256String(receipt.descriptorSha256, "N22-DRIFT descriptor SHA-256").toLowerCase() !==
    descriptorSha256.toLowerCase()
  )
    throw new Error("N22-DRIFT receipt is not bound to this admitted-consumer descriptor");

  const executor = object(receipt.executor, "N22-DRIFT executor");

  exactKeys(executor, ["kind", "path", "version", "sha256"], "N22-DRIFT executor");

  if (executor.kind !== "node") throw new TypeError("N22-DRIFT executor must be Node");

  const version = n22DriftNodeVersion(executor.version);

  if (version === descriptor.tools.node.version)
    throw new Error("N22-DRIFT Node version must differ from the pinned 22.23.2 baseline");

  const executablePath = await canonicalFile(
    nonempty(executor.path, "N22-DRIFT Node executable path"),
    "N22-DRIFT Node executable",
  );

  if (samePath(receiptPath, executablePath))
    throw new Error("N22-DRIFT receipt and Node executable must be different files");

  if (samePath(executablePath, baselineNodeExecutable))
    throw new Error("N22-DRIFT executable must differ from the pinned baseline executable");

  const expectedSha256 = sha256String(
    executor.sha256,
    "N22-DRIFT Node executable SHA-256",
  ).toLowerCase();
  const actualHash = await hashRegularFile(executablePath, setup);

  if (actualHash.sha256 !== expectedSha256)
    throw new Error("N22-DRIFT Node executable differs from its reviewed SHA-256");

  const admittedExecutor: AdmittedN22DriftExecutor = Object.freeze({
    caseId: "N22-DRIFT",
    kind: "node",
    path: executablePath,
    version,
    sha256: expectedSha256,
    receiptPath,
    receiptSha256,
  });

  return { executor: admittedExecutor, receiptBytes };
}

function n22DriftNodeVersion(value: unknown): string {
  const version = nonempty(value, "N22-DRIFT Node version");

  if (!n22DriftNodeVersionPattern.test(version))
    throw new TypeError("N22-DRIFT version must be an exact numeric Node 22 version");

  if (version === "22.23.2") throw new Error("N22-DRIFT version must differ from 22.23.2");

  return version;
}

async function verifyN22DriftExecutor(
  executor: AdmittedN22DriftExecutor,
  setup: SetupGuard,
  phase: "before child launch" | "during final verification",
): Promise<void> {
  n22DriftNodeVersion(executor.version);

  if (executor.caseId !== "N22-DRIFT" || executor.kind !== "node")
    throw new TypeError("Unsupported N22-DRIFT executor identity");

  const receiptPath = await canonicalFile(executor.receiptPath, "N22-DRIFT execution receipt");
  const receiptHash = await hashRegularFile(receiptPath, setup);

  if (receiptHash.sha256 !== executor.receiptSha256)
    throw new Error("N22-DRIFT receipt changed " + phase);

  const executablePath = await canonicalFile(executor.path, "N22-DRIFT Node executable");
  const executableHash = await hashRegularFile(executablePath, setup);

  if (executableHash.sha256 !== executor.sha256)
    throw new Error("N22-DRIFT Node executable changed " + phase);
}

async function selectAdmittedNode(
  pin: ToolPin,
  setup: SetupGuard,
  environmentVariable: "HESPERIA_EXPRESS_NODE" | "HESPERIA_H3_NODE",
): Promise<string> {
  const override = process.env[environmentVariable];

  if (override !== undefined && !isAbsolute(override))
    throw new TypeError(environmentVariable + " must be an absolute Node executable path");

  const selected = override ?? Bun.which("node");

  if (!selected)
    throw new Error(
      environmentVariable === "HESPERIA_H3_NODE"
        ? "Node 22.23.2 was not found; set HESPERIA_H3_NODE"
        : "Node 22.23.2 was not found",
    );

  const executable = await canonicalFile(selected, "selected Node executable");
  const expected = await canonicalFile(pin.path, "admitted Node executable");

  if (!samePath(executable, expected))
    throw new Error("Selected Node executable differs from the descriptor");

  const hash = await hashRegularFile(executable, setup);

  if (hash.sha256 !== pin.sha256.toLowerCase())
    throw new Error("Selected Node executable hash differs");

  return executable;
}

async function validateEvidenceDirectory(
  path: string,
  protectedPaths: readonly string[],
): Promise<string> {
  assertAbsolute(path, "evidence directory");
  if (path !== resolve(path)) throw new TypeError("Evidence directory must use a normalized path");
  const parent = await canonicalDirectory(dirname(path), "evidence parent");

  if (join(parent, basename(path)) !== path)
    throw new Error("Evidence directory parent is not canonical");

  for (const protectedPath of protectedPaths)
    assertDisjoint(path, protectedPath, "evidence directory");

  try {
    await lstat(path);
    throw new Error("Admitted evidence directory already exists");
  } catch (cause) {
    if (!isMissingPath(cause)) throw cause;
  }

  return path;
}

async function canonicalDirectory(path: string, label: string): Promise<string> {
  assertAbsolute(path, label);
  if (path !== resolve(path)) throw new TypeError(`${label} must use a normalized path`);
  const actual = await realpath(path);

  if (!samePath(actual, path)) throw new Error(`${label} is not canonical`);
  const info = await lstat(actual);

  if (!info.isDirectory() || info.isSymbolicLink())
    throw new TypeError(`${label} must be a real directory`);

  return actual;
}

async function canonicalFile(path: string, label: string): Promise<string> {
  assertAbsolute(path, label);
  if (path !== resolve(path)) throw new TypeError(`${label} must use a normalized path`);
  const actual = await realpath(path);

  if (!samePath(actual, path)) throw new Error(`${label} is not canonical`);
  const info = await lstat(actual);

  if (!info.isFile() || info.isSymbolicLink())
    throw new TypeError(`${label} must be a regular file`);

  return actual;
}

async function assertNoInheritedNodeModules(root: string): Promise<void> {
  let parent = dirname(root);

  while (true) {
    try {
      await lstat(join(parent, "node_modules"));
      throw new Error(`Refusing inherited node_modules outside the admitted root: ${parent}`);
    } catch (cause) {
      if (!isMissingPath(cause)) throw cause;
    }

    const next = dirname(parent);

    if (next === parent) return;
    parent = next;
  }
}

function assertEmptyRuntimeOverrides(): void {
  for (const key of ["BUN_OPTIONS", "NODE_OPTIONS", "NODE_PATH"] as const) {
    if (process.env[key]) throw new Error(`${key} must be empty for admitted-consumer mode`);
  }
}

async function hashRegularFile(path: string, setup: SetupGuard): Promise<FileHash> {
  assertSetupActive(setup);
  const before = await lstat(path);

  assertSetupActive(setup);

  if (!before.isFile() || before.isSymbolicLink())
    throw new Error(`Expected a regular file: ${path}`);

  const sha256Hash = createHash("sha256");
  const sha512Hash = createHash("sha512");
  const stream = createReadStream(path, { highWaterMark: hashChunkBytes });
  let bytes = 0;
  const abort = () => stream.destroy(new Error("Admitted-consumer hashing was cancelled"));

  setup.signal.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(
    () => stream.destroy(new Error("Admitted-consumer hashing exceeded its deadline")),
    Math.max(1, setup.deadlineAt - Date.now()),
  );

  try {
    for await (const chunk of stream) {
      assertSetupActive(setup);
      const data = chunk as Uint8Array;

      sha256Hash.update(data);
      sha512Hash.update(data);
      bytes += data.byteLength;
    }
  } finally {
    setup.signal.removeEventListener("abort", abort);
    clearTimeout(timeout);
    stream.destroy();
  }

  const after = await lstat(path);

  if (
    !after.isFile() ||
    after.isSymbolicLink() ||
    before.size !== after.size ||
    before.mtimeMs !== after.mtimeMs ||
    bytes !== before.size
  )
    throw new Error(`File changed while hashing: ${path}`);

  return { bytes, sha256: sha256Hash.digest("hex"), sha512: sha512Hash.digest("base64") };
}

async function writeEvidenceFile(
  directory: string,
  filename: string,
  data: Uint8Array | string,
): Promise<void> {
  const file = await open(join(directory, filename), "wx");

  try {
    await file.writeFile(data);
    await file.sync();
  } finally {
    await file.close();
  }
}

async function copyEvidenceFile(
  source: string,
  directory: string,
  filename: string,
  setup: SetupGuard,
): Promise<void> {
  const before = await hashRegularFile(source, setup);

  await copyFile(source, join(directory, filename), fsConstants.COPYFILE_EXCL);
  const after = await hashRegularFile(join(directory, filename), setup);

  if (before.bytes !== after.bytes || before.sha256 !== after.sha256)
    throw new Error(`Evidence file changed while copying: ${filename}`);
}

function parseJsonObject(bytes: Uint8Array, label: string): Record<string, unknown> {
  const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  let value: unknown;

  try {
    value = JSON.parse(decoded);
  } catch (cause) {
    throw new TypeError(`${label} is not valid JSON`, { cause });
  }

  return object(value, label);
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError(`${label} must be an object`);

  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], label: string): void {
  assert.deepStrictEqual(
    Object.keys(value).sort(compareText),
    [...keys].sort(compareText),
    `${label} fields differ`,
  );
}

function nonempty(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0)
    throw new TypeError(`${label} must be nonempty`);

  return value;
}

function positiveInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)
    throw new TypeError(`${label} must be a positive integer`);

  return value;
}

function sha256String(value: unknown, label: string): string {
  const result = nonempty(value, label);

  if (!/^[a-f0-9]{64}$/iu.test(result)) throw new TypeError(`${label} must be a SHA-256 digest`);
  return result;
}

function gitId(value: unknown, label: string): string {
  const result = nonempty(value, label);

  if (!/^[a-f0-9]{40}$/iu.test(result))
    throw new TypeError(`${label} must be a full Git object id`);

  return result;
}

function assertAbsolute(path: string, label: string): void {
  if (!isAbsolute(path)) throw new TypeError(`${label} must be absolute`);
}

function assertSetupActive(setup: SetupGuard): void {
  const now = Date.now();

  if (!Number.isSafeInteger(setup.deadlineAt) || setup.deadlineAt - now > maxSetupGuardMs)
    throw new TypeError(`Admitted-consumer setup deadline must be within ${maxSetupGuardMs} ms`);

  if (setup.signal.aborted) throw new Error("Admitted-consumer setup was cancelled");
  if (now >= setup.deadlineAt) throw new Error("Admitted-consumer setup deadline expired");
}

function packageRootName(directory: string): string | undefined {
  const segments = directory.split("/");
  const nestedNodeModules = segments.lastIndexOf("node_modules");
  const packageSegments =
    nestedNodeModules === -1 ? segments : segments.slice(nestedNodeModules + 1);

  if (packageSegments.length === 1 && !packageSegments[0]!.startsWith("@"))
    return packageSegments[0];

  if (packageSegments.length === 2 && packageSegments[0]!.startsWith("@"))
    return `${packageSegments[0]}/${packageSegments[1]}`;

  return undefined;
}

function assertContained(root: string, path: string, label: string): void {
  if (!isWithinDirectory(root, path)) throw new Error(`${label} resolves outside its owner root`);
}

function assertDisjoint(first: string, second: string, label: string): void {
  if (isWithinDirectory(first, second) || isWithinDirectory(second, first))
    throw new Error(`${label} must be disjoint`);
}

function samePath(first: string, second: string): boolean {
  const left = resolve(first);
  const right = resolve(second);

  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function packageArchivePath(directory: string, file: string): string {
  return resolve(directory, file).replaceAll("\\", "/");
}

function toPosix(path: string): string {
  return path.split(sep).join("/");
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sha256(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function prettyJson(value: unknown): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);
}

function isMissingPath(value: unknown): boolean {
  return typeof value === "object" && value !== null && "code" in value && value.code === "ENOENT";
}

function errorMessage(value: unknown): string {
  return value instanceof Error ? `${value.name}: ${value.message}` : String(value);
}
