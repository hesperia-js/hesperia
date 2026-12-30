import { previewArchive, verifyPreviewInstall } from "../../scripts/ci/aeolia-preview.ts";
import { afterAll, afterEach, expect, test } from "bun:test";
import { readPinnedAeoliaVersion } from "./package-manifest.ts";
import { suppliedReleaseArchive } from "./release-candidate.ts";
import {
  admittedBunArguments,
  admittedChildEnvironment,
  assertNoScratchNodeModules,
  cleanupAdmittedScratch,
  copyAdmittedEvidenceTree,
  createAdmittedConsumer,
  createAdmittedEvidenceFile,
  expressVersions,
  nodeFrameworkVersions,
  nodeFrameworkDescriptorSchema,
  h3RuntimeVersions,
  h3BunTypes,
  h3NodeDescriptorSchema,
  h3BunDescriptorSchema,
  elysiaVersions,
  elysiaDeclarationVersions,
  elysiaDescriptorSchema,
  journalAdmittedCommand,
  verifyAdmittedCommandInputs,
  verifyAdmittedConsumer,
  type AdmittedConsumer,
  type N22DriftReceiptSelection,
  type SetupGuard,
} from "./admitted-consumer.ts";
import { createReadStream, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rm,
  rmdir,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { WORKERD_OUTPUT_COHORT } from "../../packages/hosting/src/workerd-output.ts";
import {
  copyWorkerdApplicationBase,
  writeWorkerdApplication,
} from "../tooling/fixtures/workerd-preview-journey.ts";
import { verifyInstalledWorkerdPreview } from "./fixtures/workerd-installed-preview.mjs";
import { verifyInstalledQueryResult } from "./fixtures/query-result-browser.ts";
import { verifyInstalledChannelResume } from "./fixtures/channel-resume-browser.ts";
import { browserLaunchOptions } from "../support/browser-launch.mjs";
import { chromium, type Browser } from "playwright";
import { verifyInstalledWindowsWorkerdPreview } from "./fixtures/workerd-installed-windows-preview.mjs";

const packageRoot = resolve(
  process.env.HESPERIA_PACKAGE_TEST_ROOT ?? resolve(import.meta.dir, "../.."),
);

const hostingFixtures = join(import.meta.dir, "fixtures", "applications", "hosting");

const expressFixtures = join(import.meta.dir, "fixtures", "applications", "hosting-node");

const installedHonoVersion = "4.13.23";
const bunHonoDrivers = {
  page: "bun-hono-page-route-data.mjs",
  mixed: "bun-hono-mixed-route-data.mjs",
  query: "bun-hono-query-result.mjs",
  channel: "bun-hono-channel-resume.mjs",
} as const;

const applicationDirectories: string[] = [];

const admittedHostParserEvidenceFiles: HostParserEvidenceLedgerEntry[] = [];

const consumers: ReturnType<typeof Bun.spawn>[] = [];

const previews: ReturnType<typeof Bun.spawn>[] = [];

const transientProcesses = new Map<
  ReturnType<typeof Bun.spawn>,
  { readonly exited: Promise<number>; readonly gracefulStopMs: number }
>();

const admittedResidentProcesses = new Map<ReturnType<typeof Bun.spawn>, AdmittedResidentProcess>();

const privateFileOperations = new Set<Promise<unknown>>();

let installedWorkspace: string | undefined;

const retainedWorkerdApplications = new Set<string>();
const retainedWindowsCarrierApplications = new Set<string>();
const windowsCarrierDriver = "windows-native-carrier-identity.mjs";

type WindowsCarrierArchive = {
  readonly packagePath: string;
  readonly archive: string;
  readonly sha256: string;
};

let windowsCarrierArchives: readonly WindowsCarrierArchive[] | undefined;
let windowsAeoliaArchive: WindowsCarrierArchive | undefined;
let windowsGrpcArchive: WindowsCarrierArchive | undefined;

let installedModuleRoot: string | undefined;

let admittedConsumer: AdmittedConsumer | undefined;

let privateTestController: AbortController | undefined;

let privateTestGuard: SetupGuard | undefined;

let privateTestBodyPromise: Promise<void> | undefined;

let privateTestDeadlineTimer: ReturnType<typeof setTimeout> | undefined;

let installedWorkspacePromise: Promise<string> | undefined;

let setupAbortController: AbortController | undefined;

let setupSettled = false;

const commandTimeoutMs = 30_000;

const setupTimeoutMs = 90_000;

const gracefulTerminationMs = 1_000;

const forcedTerminationMs = 5_000;

const outputDrainTimeoutMs = 2_000;

const outputCancelTimeoutMs = 1_000;

const setupCleanupTimeoutMs = 5_000;

const childTerminationPromises = new Map<ReturnType<typeof Bun.spawn>, Promise<void>>();

const nodeFrameworkFixtureFiles = [
  "fastify-native-runtime.mjs",
  "nest-express-native-runtime.mjs",
  "nest-fastify-native-runtime.mjs",
] as const;
const nodeFrameworkSpecifiers = [
  "@hesperia/hosting/fastify/node",
  "@hesperia/hosting/nest/express",
  "@hesperia/hosting/nest/fastify",
  "fastify",
  "@nestjs/common",
  "@nestjs/core",
  "@nestjs/platform-express",
  "@nestjs/platform-fastify",
  "rxjs",
  "reflect-metadata",
] as const;

function usesNodeFrameworkProfile(admission?: AdmittedConsumer): boolean {
  return admission === undefined || admission.descriptor.schema === nodeFrameworkDescriptorSchema;
}

const h3NodeAdmissionRequested =
  process.env.HESPERIA_H3_NODE_ADMITTED_CONSUMER !== undefined ||
  process.env.HESPERIA_H3_NODE_ADMITTED_CONSUMER_SHA256 !== undefined;
const h3BunAdmissionRequested =
  process.env.HESPERIA_H3_BUN_ADMITTED_CONSUMER !== undefined ||
  process.env.HESPERIA_H3_BUN_ADMITTED_CONSUMER_SHA256 !== undefined;
const expressAdmissionRequested =
  process.env.HESPERIA_EXPRESS_ADMITTED_CONSUMER !== undefined ||
  process.env.HESPERIA_EXPRESS_ADMITTED_CONSUMER_SHA256 !== undefined;
const anyAdmissionRequested =
  h3NodeAdmissionRequested || h3BunAdmissionRequested || expressAdmissionRequested;
const h3AdmissionRequested = h3NodeAdmissionRequested || h3BunAdmissionRequested;
const runH3NodeCase = h3NodeAdmissionRequested || !anyAdmissionRequested;
const runH3BunCase = h3BunAdmissionRequested || !anyAdmissionRequested;

type InstalledHostExecutorCaseId = "NODE-BASELINE" | "BUN-NODE-PRODUCTION" | "N22-DRIFT";

interface InstalledHostExecutorCase {
  readonly caseId: InstalledHostExecutorCaseId;
  readonly normalTestName: string;
  readonly retirementTestName: string;
}

interface InstalledHostExecutorObservation {
  readonly caseId: InstalledHostExecutorCaseId;
  readonly kind: "node" | "bun";
  readonly executablePath: string;
  readonly version: string;
  readonly bunVersion: string | null;
  readonly processVersion: string;
  readonly nodeCompatibilityVersion: string;
  readonly platform: string;
  readonly architecture: string;
  readonly execArgv: readonly string[];
  readonly napiRsForceWasi: string | null;
}

interface InstalledHostPackageResolution {
  readonly hosting: {
    readonly root: string;
    readonly version: string;
    readonly rootEntry: string;
    readonly expressNodeEntry: string;
    readonly nodeEntry: string;
  };
  readonly express: {
    readonly root: string;
    readonly version: string;
    readonly entry: string;
  };
}

type HostParserObservationMode = "express" | "supplier-retirement";
type HostParserEffect = { readonly node: string; readonly bun: string };
interface HostParserPackageIdentity {
  readonly rootPath: string;
  readonly manifestPath: string;
  readonly manifestName: string;
  readonly manifestVersion: string;
  readonly manifestBytes: number;
  readonly manifestSha256: string;
  readonly relevantFields: Readonly<Record<string, unknown>>;
}
interface HostParserCandidateConditions {
  readonly classification: string;
  readonly processVersion: string;
  readonly processVersions: { readonly bun: string | null; readonly node: string | null };
  readonly execArgv: readonly string[];
  readonly customConditionsFromExecArgv: readonly string[];
  readonly loaderInputs: {
    readonly NODE_OPTIONS: "absent" | "present";
    readonly BUN_OPTIONS: "absent" | "present";
  };
  readonly applicability: {
    readonly package: string;
    readonly entry: string;
    readonly effect: string;
  };
  readonly status: string;
}
interface HostParserEntryCandidate {
  readonly searchRank: number;
  readonly searchPath: string;
  readonly packageRootPath: string | null;
  readonly entryPath: string | null;
  readonly manifestMain?: string | null;
  readonly package: HostParserPackageIdentity | null;
  readonly disposition: string;
  readonly reason: string | null;
  readonly entrySource?: string;
}
interface HostParserSelection {
  readonly classification: string;
  readonly status: string;
  readonly issuerPath: string;
  readonly issuerAliasPath?: string;
  readonly entryPath: string | null;
  readonly candidates: readonly HostParserEntryCandidate[];
  readonly conditions: HostParserCandidateConditions;
}
interface HostParserResolverConfigFile {
  readonly kind: string;
  readonly path: string;
  readonly bytes: number | null;
  readonly sha256: string | null;
  readonly parseStatus: string;
  readonly relevantFields: Readonly<Record<string, unknown>>;
  readonly exactNeutralBytes: boolean;
  readonly effect: HostParserEffect;
  readonly extendsChain: {
    readonly status: string;
    readonly entries: readonly {
      readonly literal: string;
      readonly classification: string;
      readonly path: string | null;
      readonly bytes: number | null;
      readonly sha256: string | null;
      readonly relevantFields: Readonly<Record<string, unknown>>;
      readonly parseStatus: string;
    }[];
  };
}
type HostParserNativeSelectionBasis =
  | {
      readonly kind: "optional-package-main";
      readonly packageName: string;
      readonly path: string;
      readonly packageRootPath: string;
      readonly package: HostParserPackageIdentity;
      readonly searchRank: number;
      readonly manifestMain: string;
    }
  | {
      readonly kind: "loader-relative-local";
      readonly candidateName: string;
      readonly path: string;
      readonly packageRootPath: string | null;
      readonly package: HostParserPackageIdentity | null;
    };
interface HostParserBindingLoaderSelection extends HostParserSelection {
  readonly package: HostParserPackageIdentity | null;
  readonly nativePackageCandidates: readonly {
    readonly packageName: string;
    readonly nearestDisposition: string;
    readonly candidates: readonly HostParserEntryCandidate[];
  }[];
  readonly nativePackageMainPaths: readonly Extract<
    HostParserNativeSelectionBasis,
    { readonly kind: "optional-package-main" }
  >[];
  readonly eligibleLocalNativeNames: readonly string[];
  readonly nativeSelectionCandidates: readonly HostParserNativeSelectionBasis[];
  readonly loaderFiles: readonly {
    readonly role: string;
    readonly path: string | null;
    readonly bytes: number | null;
    readonly sha256: string | null;
    readonly status: string;
    readonly sourceReference?: {
      readonly relativePath: string;
      readonly expectedBytes: number;
      readonly expectedSha256: string;
      readonly classification: "reviewed-source-reference";
    };
    readonly matchesReviewedSource?: boolean;
  }[];
  readonly localNativeFiles: {
    readonly status: string;
    readonly enumerationComplete: boolean;
    readonly directoryPath: string;
    readonly candidateNames: readonly string[];
    readonly entries: readonly {
      readonly name: string;
      readonly kind: string;
      readonly path: string;
      readonly canonicalPath: string | null;
      readonly bytes: number | null;
      readonly sha256: string | null;
      readonly status: string;
    }[];
  };
  readonly branchMarkers: Readonly<Record<string, boolean>>;
}
interface HostParserObservation {
  readonly schema: "hesperia-host-parser-passive-observation-v1";
  readonly caseId: InstalledHostExecutorCaseId;
  readonly mode: HostParserObservationMode;
  readonly observed: {
    readonly child: {
      readonly caseId: InstalledHostExecutorCaseId;
      readonly mode: HostParserObservationMode;
      readonly pid: number;
      readonly cwd: string;
      readonly executablePath: string;
      readonly processVersion: string;
      readonly processVersions: {
        readonly bun: string | null;
        readonly node: string | null;
        readonly napi: string | null;
        readonly modules: string | null;
        readonly webcontainer: "absent" | "present";
      };
      readonly platform: string;
      readonly architecture: string;
      readonly execArgv: readonly string[];
      readonly processConfig: {
        readonly variables: {
          readonly shlib_suffix: string | null;
          readonly node_target_type: string | null;
        };
      };
      readonly loaderInputs: {
        readonly NAPI_RS_FORCE_WASI: string | null;
        readonly NAPI_RS_WASI_FLAVOR: string | null;
        readonly NAPI_RS_ENFORCE_VERSION_CHECK: string | null;
        readonly NAPI_RS_NATIVE_LIBRARY_PATH: "absent" | "present";
        readonly NODE_OPTIONS: "absent" | "present";
        readonly NODE_PATH: "absent" | "present";
        readonly BUN_OPTIONS: "absent" | "present";
      };
    };
    readonly hostBoundary: {
      readonly operation: "createTargetedHost";
      readonly outcome: "fulfilled" | "rejected";
      readonly resourceKind: "server" | null;
    };
    readonly publicImports: {
      readonly hosting: {
        readonly package: HostParserPackageIdentity;
        readonly entries: readonly {
          readonly specifier: string;
          readonly resolvedPath: string;
          readonly importPath?: string;
        }[];
      };
      readonly express: {
        readonly package: HostParserPackageIdentity;
        readonly resolvedPath: string;
      };
    };
    readonly emittedHostFiles: readonly {
      readonly role: string;
      readonly path: string;
      readonly bytes: number;
      readonly sha256: string;
      readonly status: "observed" | "missing" | "error";
    }[];
    readonly nativeAddonCache: {
      readonly api: "createRequire(import.meta.url).cache";
      readonly status: "observed" | "unavailable" | "error";
      readonly enumerationComplete: boolean;
      readonly entries: readonly {
        readonly cacheKey: string;
        readonly moduleId: string | null;
        readonly moduleFilename: string | null;
        readonly loaded: boolean;
        readonly exportsType: string;
        readonly exportNames: readonly string[];
        readonly canonicalFilePath: string | null;
        readonly fileBytes: number | null;
        readonly fileSha256: string | null;
        readonly package: HostParserPackageIdentity | null;
      }[];
      readonly wasiBindingCacheKeys: readonly string[];
      readonly wasiPackageRoots: readonly string[];
      readonly localWasiPath: string | null;
    };
    readonly wasiBindingCacheKeys: readonly string[];
    readonly resolverConfiguration: {
      readonly anchors: readonly {
        readonly role: string;
        readonly path: string;
        readonly classification: "observed" | "derived";
      }[];
      readonly checkedConfigNames: readonly string[];
      readonly checkedToFilesystemRoot: boolean;
      readonly directories: readonly {
        readonly path: string;
        readonly anchorRoles: readonly string[];
        readonly present: readonly HostParserResolverConfigFile[];
        readonly absent: readonly string[];
      }[];
      readonly selectedBunConfig: {
        readonly status: string;
        readonly selectionSource: string;
        readonly requestedPath: string | null;
        readonly path: string | null;
        readonly bytes: number | null;
        readonly sha256: string | null;
        readonly parseStatus: string;
        readonly exactNeutralBytes: boolean;
        readonly neutralEffect: string;
        readonly arguments: readonly {
          readonly optionIndex: number;
          readonly valueIndex: number | null;
          readonly form: "separate" | "equals";
          readonly argvValue: string | null;
          readonly pathValue: string | null;
        }[];
      };
      readonly loaderEnvironment: {
        readonly NODE_OPTIONS: "absent" | "present";
        readonly NODE_PATH: "absent" | "present";
        readonly BUN_OPTIONS: "absent" | "present";
      };
    };
  };
  readonly derived: {
    readonly hostParsePath: {
      readonly classification: "derived-from-emitted-source";
      readonly status: "complete" | "incomplete" | "ambiguous";
      readonly sourceVerification: "parent-source-root-required";
      readonly steps: readonly {
        readonly role: string;
        readonly sourceReference: {
          readonly relativePath: string;
          readonly expectedBytes: number;
          readonly expectedSha256: string;
          readonly classification: "selected-source-reference";
        };
        readonly emittedPath: string;
        readonly emittedBytes: number | null;
        readonly emittedSha256: string | null;
        readonly emittedStatus: "observed" | "missing" | "error";
        readonly relation: string;
        readonly relativeEdges: readonly {
          readonly kind: string;
          readonly specifier: string;
          readonly present: boolean;
        }[];
        readonly bareImports: readonly { readonly specifier: string; readonly present: boolean }[];
        readonly controlFacts: readonly { readonly fact: string; readonly present: boolean }[];
      }[];
    };
    readonly parserSelection: HostParserSelection & { readonly specifier: "oxc-parser" };
    readonly bindingsLoaderSelection: HostParserBindingLoaderSelection;
    readonly nativeBindingUse: {
      readonly classification: string;
      readonly status: string;
      readonly cacheRecordKey: string | null;
      readonly canonicalNativePath: string | null;
      readonly package: HostParserPackageIdentity | null;
      readonly parserVersion: string | null;
      readonly bindingVersion: string | null;
      readonly versionCheck: string;
      readonly fallbackDisposition: string;
      readonly platformBranchStatus: string;
      readonly localNativeInventoryComplete: boolean;
      readonly selectionBasis: HostParserNativeSelectionBasis | null;
      readonly premises: readonly string[];
    };
  };
  readonly observerErrors: readonly {
    readonly phase: string;
    readonly operation: string;
    readonly name: string;
    readonly message: string;
  }[];
}
interface HostParserEvidenceLedgerEntry {
  readonly receiptFileName: string;
  readonly receiptBytes: number;
  readonly receiptSha256: string;
  readonly journalFileName: string | null;
  readonly journalBytes: number | null;
  readonly journalSha256: string | null;
  readonly caseId: InstalledHostExecutorCaseId;
  readonly mode: HostParserObservationMode;
}

const n22DriftReceiptRequested =
  process.env.HESPERIA_EXPRESS_N22_DRIFT_RECEIPT !== undefined ||
  process.env.HESPERIA_EXPRESS_N22_DRIFT_RECEIPT_SHA256 !== undefined;

function selectedN22DriftReceipt(): N22DriftReceiptSelection | undefined {
  const receiptPath = process.env.HESPERIA_EXPRESS_N22_DRIFT_RECEIPT;
  const expectedReceiptSha256 = process.env.HESPERIA_EXPRESS_N22_DRIFT_RECEIPT_SHA256;

  if (receiptPath === undefined && expectedReceiptSha256 === undefined) return undefined;

  if (receiptPath === undefined || expectedReceiptSha256 === undefined)
    throw new TypeError("N22-DRIFT selection requires both exact receipt path and SHA-256 values");

  if (!expressAdmissionRequested)
    throw new TypeError(
      "N22-DRIFT receipt selection requires the Express admitted-consumer descriptor",
    );

  return { caseId: "N22-DRIFT", receiptPath, expectedReceiptSha256 };
}

const installedHostExecutorCases: readonly InstalledHostExecutorCase[] = [
  {
    caseId: "NODE-BASELINE",
    normalTestName: "installed Node and Express preserve Hosting and backend request ownership",
    retirementTestName:
      "installed Node public Host close retains configured supplier work after abort",
  },
  ...(expressAdmissionRequested
    ? [
        {
          caseId: "BUN-NODE-PRODUCTION" as const,
          normalTestName:
            "installed Bun executor preserves Node/fetch Express Host request ownership",
          retirementTestName:
            "installed Bun executor public Host close retains configured supplier work after abort",
        },
      ]
    : []),
  {
    caseId: "N22-DRIFT",
    normalTestName: "installed N22-DRIFT Node executor preserves Express Host request ownership",
    retirementTestName:
      "installed N22-DRIFT Node executor public Host close retains configured supplier work after abort",
  },
] as const;

function admittedConsumerRequested(): boolean {
  return anyAdmissionRequested;
}

function isH3NodeProfile(admission?: AdmittedConsumer): boolean {
  return admission?.descriptor.schema === h3NodeDescriptorSchema;
}

function isH3BunProfile(admission?: AdmittedConsumer): boolean {
  return admission?.descriptor.schema === h3BunDescriptorSchema;
}

function isH3Profile(admission?: AdmittedConsumer): boolean {
  return isH3NodeProfile(admission) || isH3BunProfile(admission);
}

const h3RootRouteSource = [
  'import { route } from "hesperia/routing";',
  "",
  "const loadedRequests = new WeakSet<Request>();",
  "",
  "export function hasH3RootRequest(request: Request): boolean {",
  "  return loadedRequests.has(request);",
  "}",
  "",
  "export default route({",
  "  render: {",
  '    clientRender: "required",',
  '    ssr: "required",',
  '    stream: "forbidden",',
  '    ssg: "forbidden",',
  '    hydration: "required",',
  "  },",
  "  async load({ request }) {",
  "    const url = new URL(request.url);",
  '    if (url.searchParams.get("hold") === "loader") {',
  '      const controlOrigin = request.headers.get("x-h3-control-origin");',
  '      if (controlOrigin === null) throw new Error("Missing H3 control origin");',
  '      const controlResponse = await fetch(new URL("/wait-loader", controlOrigin));',
  '      if (!controlResponse.ok) throw new Error("H3 loader control request failed");',
  "    }",
  "    loadedRequests.add(request);",
  "    return {",
  "      pathname: url.pathname,",
  "      requestIsWeb: request instanceof Request,",
  '      setHeader: request.headers.get("x-h3-set"),',
  '      appendedHeader: request.headers.get("x-h3-append"),',
  '      deletedHeader: request.headers.get("x-h3-delete") === null,',
  "    };",
  "  },",
  "});",
].join("\n");

const h3ChildRouteSource = [
  'import { route } from "hesperia/routing";',
  'import { hasH3RootRequest } from "../+route.ts";',
  "",
  "export default route({",
  "  render: {",
  '    clientRender: "required",',
  '    ssr: "required",',
  '    stream: "forbidden",',
  '    ssg: "forbidden",',
  '    hydration: "required",',
  "  },",
  "  load({ request }) {",
  "    if (!hasH3RootRequest(request))",
  '      throw new Error("Root and child route loaders received different Request objects");',
  "",
  "    return { sameRequest: true };",
  "  },",
  "});",
].join("\n");

const h3ChildPageSource = [
  'import type { Page } from "hesperia";',
  "",
  "export default function PageView(props: Page.Props) {",
  '  const root = props.routeData["/"]();',
  '  const child = props.routeData["/child"]();',
  "  const state = [",
  "    root.pathname,",
  "    String(root.requestIsWeb),",
  "    root.setHeader,",
  "    root.appendedHeader,",
  "    String(root.deletedHeader),",
  "    String(child.sameRequest),",
  '  ].join("|");',
  "  return (",
  "    <main>",
  '      <output id="h3-request-state">{state}</output>',
  "    </main>",
  "  );",
  "}",
].join("\n");

const elysiaFixtureFiles = ["elysia-native-runtime.mjs", "hosting-elysia-build.ts"] as const;
const elysiaSpecifiers = [
  "@hesperia/hosting/internal",
  "@hesperia/hosting/elysia/bun",
  "elysia",
  "elysia/adapter/response-ownership",
  "@elysia/eden",
  "typebox",
  "exact-mirror",
  "openapi-types",
] as const;

function usesElysiaProfile(admission?: AdmittedConsumer): boolean {
  return admission === undefined || admission.descriptor.schema === elysiaDescriptorSchema;
}
const esmResolutionWitnessSource = `import { realpath } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const expectedRoot = await realpath(process.argv[2]);
const specifiers = [
  "@hesperia/hosting",
  "@hesperia/hosting/express/node",
  "@hesperia/tooling",
  "@hesperia/compiler",
  "hesperia/runtime",
  "express",
  "aeolia",
];
if (process.argv[3] === "node-frameworks") specifiers.push(...${JSON.stringify(nodeFrameworkSpecifiers)});
if (process.argv[3] === "elysia") specifiers.push(...${JSON.stringify(elysiaSpecifiers)});
const entries = await Promise.all(specifiers.map(async (specifier) => ({
  specifier,
  path: await realpath(fileURLToPath(import.meta.resolve(specifier))),
})));

process.stdout.write(JSON.stringify({ cwd: await realpath(process.cwd()), expectedRoot, entries }) + "\\n");
`;

const h3NodeResolutionWitnessSource = [
  'import { realpath } from "node:fs/promises";',
  'import { fileURLToPath } from "node:url";',
  "",
  "const expectedRoot = await realpath(process.argv[2]);",
  'const hostingEntry = import.meta.resolve("@hesperia/hosting/h3/node");',
  'const h3Entry = import.meta.resolve("h3");',
  'const rootProvider = import.meta.resolve("srvx/node");',
  "for (const issuer of [h3Entry, hostingEntry]) {",
  '  const filename = new URL(issuer).pathname.split("/").at(-1);',
  '  if (!filename || import.meta.resolve("./" + filename, issuer) !== issuer)',
  '    throw new Error("H3 provider resolution did not use the selected issuer");',
  "}",
  'const h3Provider = import.meta.resolve("srvx/node", h3Entry);',
  'const hostingProvider = import.meta.resolve("srvx/node", hostingEntry);',
  "const entries = await Promise.all([",
  '  ["@hesperia/hosting/h3/node", hostingEntry],',
  '  ["h3", h3Entry],',
  '  ["srvx/node", rootProvider],',
  "].map(async ([specifier, resolved]) => ({",
  "  specifier,",
  "  path: await realpath(fileURLToPath(resolved)),",
  "})));",
  "const providerAssociation = {",
  "  root: await realpath(fileURLToPath(rootProvider)),",
  "  h3: await realpath(fileURLToPath(h3Provider)),",
  "  hosting: await realpath(fileURLToPath(hostingProvider)),",
  "};",
  "if (new Set(Object.values(providerAssociation)).size !== 1)",
  '  throw new Error("H3 and Hosting did not resolve the same srvx Node provider");',
  "process.stdout.write(JSON.stringify({",
  "  cwd: await realpath(process.cwd()),",
  "  expectedRoot,",
  "  entries,",
  "  providerAssociation,",
  '}) + "\\n");',
].join("\n");

function createSetupGuard(
  timeoutMs: number,
  signal?: AbortSignal,
  deadlineAt?: number,
): SetupGuard {
  return {
    signal: signal ?? new AbortController().signal,
    deadlineAt: Math.min(Date.now() + timeoutMs, deadlineAt ?? Number.POSITIVE_INFINITY),
  };
}

function beginPrivateTestBody(): void {
  if (!admittedConsumerRequested()) {
    privateTestController = undefined;
    privateTestGuard = undefined;
    return;
  }

  const controller = new AbortController();

  privateTestController = controller;
  privateTestGuard = createSetupGuard(112_000, controller.signal);
  privateTestDeadlineTimer = setTimeout(
    () => controller.abort(),
    privateTestGuard.deadlineAt - Date.now(),
  );
}

function finishPrivateTestBody(bodyPromise: Promise<void>, guard: SetupGuard | undefined): void {
  if (privateTestBodyPromise !== bodyPromise) return;
  privateTestBodyPromise = undefined;
  if (privateTestDeadlineTimer !== undefined) clearTimeout(privateTestDeadlineTimer);
  privateTestDeadlineTimer = undefined;

  if (privateTestGuard === guard) {
    privateTestController = undefined;
    privateTestGuard = undefined;
  }
}

function withAdmittedTestBody(body: () => Promise<void>): () => Promise<void> {
  if (!admittedConsumerRequested()) return body;

  return async () => {
    if (
      privateTestBodyPromise !== undefined ||
      privateFileOperations.size > 0 ||
      admittedResidentProcesses.size > 0 ||
      transientProcesses.size > 0 ||
      childTerminationPromises.size > 0
    )
      throw new Error("A previous admitted-consumer test still has unresolved owned work");

    beginPrivateTestBody();
    const guard = privateTestGuard;
    const bodyPromise = Promise.resolve().then(body);

    privateTestBodyPromise = bodyPromise;
    const outcome = bodyPromise.then(
      (value) => {
        finishPrivateTestBody(bodyPromise, guard);
        return { kind: "completed" as const, value };
      },
      (cause: unknown) => {
        finishPrivateTestBody(bodyPromise, guard);
        return { kind: "failed" as const, cause };
      },
    );
    let removeAbortListener: () => void = () => {};
    const aborted = new Promise<{ readonly kind: "aborted" }>((resolvePromise) => {
      if (!guard) return;
      const onAbort = () => resolvePromise({ kind: "aborted" });

      guard.signal.addEventListener("abort", onAbort, { once: true });
      removeAbortListener = () => guard.signal.removeEventListener("abort", onAbort);
    });

    try {
      const result = await Promise.race([outcome, aborted]);

      if (result.kind === "aborted")
        throw new Error(
          "Admitted test body exceeded its private deadline or was cancelled for cleanup",
        );

      if (result.kind === "failed") throw result.cause;
    } finally {
      removeAbortListener();
    }
  };
}

function assertPrivateTestActive(): void {
  if (privateTestGuard) assertSetupActive(privateTestGuard.signal, privateTestGuard.deadlineAt);
}

function privateOperationGuard(timeoutMs: number): SetupGuard {
  return privateTestGuard
    ? createSetupGuard(timeoutMs, privateTestGuard.signal, privateTestGuard.deadlineAt)
    : createSetupGuard(timeoutMs);
}

async function guardedOperation<T>(
  guard: SetupGuard | undefined,
  operation: () => Promise<T>,
): Promise<T> {
  if (guard) assertSetupActive(guard.signal, guard.deadlineAt);
  const pending = operation();

  if (guard) privateFileOperations.add(pending);

  try {
    const result = await pending;

    if (guard) assertSetupActive(guard.signal, guard.deadlineAt);
    return result;
  } finally {
    privateFileOperations.delete(pending);
  }
}

function copyTestFile(source: string, destination: string): Promise<void> {
  return guardedOperation(privateTestGuard, () => copyFile(source, destination));
}

function writeTestFile(destination: string, data: string | Uint8Array): Promise<void> {
  return guardedOperation(privateTestGuard, () => writeFile(destination, data));
}

function createTestDirectory(path: string): Promise<string | undefined> {
  return guardedOperation(privateTestGuard, () => mkdir(path, { recursive: true }));
}

async function assertNoLocalNodeModules(...directories: readonly string[]): Promise<void> {
  for (const directory of directories) {
    try {
      await lstat(join(directory, "node_modules"));
      throw new Error(`Refusing a scratch-local node_modules directory at ${directory}`);
    } catch (cause) {
      if (!isMissingPath(cause)) throw cause;
    }
  }
}

function isMissingPath(value: unknown): boolean {
  return typeof value === "object" && value !== null && "code" in value && value.code === "ENOENT";
}

function errorText(value: unknown): string {
  return value instanceof Error ? `${value.name}: ${value.message}` : String(value);
}

function isWithinDirectory(parent: string, child: string): boolean {
  const rel = relative(parent, child);

  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

async function validateResolutionWitness(
  output: string,
  expectedRoot: string,
  runtime: string,
  expectedCwd: string,
  nodeFrameworks = false,
  elysia = false,
): Promise<{
  readonly runtime: string;
  readonly cwd: string;
  readonly nodeModulesRoot: string;
  readonly entries: readonly { readonly specifier: string; readonly path: string }[];
}> {
  const value = JSON.parse(output) as {
    readonly cwd?: unknown;
    readonly expectedRoot?: unknown;
    readonly entries?: readonly { readonly specifier?: unknown; readonly path?: unknown }[];
  };
  const canonicalRoot = await realpath(expectedRoot);
  const canonicalCwd = await realpath(expectedCwd);
  const expectedSpecifiers = [
    "@hesperia/hosting",
    "@hesperia/hosting/express/node",
    "@hesperia/tooling",
    "@hesperia/compiler",
    "hesperia/runtime",
    "express",
    "aeolia",
    ...(nodeFrameworks ? nodeFrameworkSpecifiers : []),
    ...(elysia ? elysiaSpecifiers : []),
  ];

  if (value.cwd !== canonicalCwd || value.expectedRoot !== canonicalRoot)
    throw new Error(`${runtime} ESM resolution witness ran from the wrong importer or module root`);

  if (!Array.isArray(value.entries) || value.entries.length !== expectedSpecifiers.length)
    throw new Error(
      `${runtime} ESM resolution witness did not contain the exact expected package imports`,
    );

  const entries: { specifier: string; path: string }[] = [];

  for (const [index, entry] of value.entries.entries()) {
    if (typeof entry.specifier !== "string" || entry.specifier !== expectedSpecifiers[index])
      throw new Error(
        `${runtime} ESM resolution witness did not contain the exact expected package imports`,
      );

    if (typeof entry.path !== "string" || !isAbsolute(entry.path))
      throw new Error(
        `${runtime} ESM resolution returned a non-absolute entry for ${String(entry.specifier)}`,
      );

    const canonicalEntry = await realpath(entry.path);

    if (canonicalEntry !== entry.path || !isWithinDirectory(canonicalRoot, canonicalEntry))
      throw new Error(
        `${runtime} ESM resolution escaped the admitted node_modules for ${String(entry.specifier)}`,
      );

    entries.push({ specifier: entry.specifier, path: canonicalEntry });
  }

  return { runtime, cwd: canonicalCwd, nodeModulesRoot: canonicalRoot, entries };
}

async function validateH3NodeResolutionWitness(
  output: string,
  expectedRoot: string,
  expectedCwd: string,
): Promise<{
  readonly cwd: string;
  readonly nodeModulesRoot: string;
  readonly entries: readonly { readonly specifier: string; readonly path: string }[];
  readonly providerAssociation: {
    readonly root: string;
    readonly h3: string;
    readonly hosting: string;
  };
}> {
  const value = JSON.parse(output) as {
    readonly cwd?: unknown;
    readonly expectedRoot?: unknown;
    readonly entries?: readonly { readonly specifier?: unknown; readonly path?: unknown }[];
    readonly providerAssociation?: {
      readonly root?: unknown;
      readonly h3?: unknown;
      readonly hosting?: unknown;
    };
  };
  const canonicalRoot = await realpath(expectedRoot);
  const canonicalCwd = await realpath(expectedCwd);
  const expectedSpecifiers = ["@hesperia/hosting/h3/node", "h3", "srvx/node"];

  if (value.cwd !== canonicalCwd || value.expectedRoot !== canonicalRoot)
    throw new Error("H3 Node resolution witness ran from the wrong app or package root");

  if (!Array.isArray(value.entries) || value.entries.length !== expectedSpecifiers.length)
    throw new Error("H3 Node resolution witness omitted an exact installed import");

  const entries: { specifier: string; path: string }[] = [];

  for (const [index, entry] of value.entries.entries()) {
    if (typeof entry.specifier !== "string" || entry.specifier !== expectedSpecifiers[index])
      throw new Error("H3 Node resolution witness changed its exact import order");

    if (typeof entry.path !== "string" || !isAbsolute(entry.path))
      throw new Error("H3 Node resolution returned a non-absolute package entry");

    const canonicalEntry = await realpath(entry.path);

    if (canonicalEntry !== entry.path || !isWithinDirectory(canonicalRoot, canonicalEntry))
      throw new Error("H3 Node resolution escaped the admitted node_modules root");

    entries.push({ specifier: entry.specifier, path: canonicalEntry });
  }

  const association = value.providerAssociation;

  if (
    !association ||
    typeof association.root !== "string" ||
    typeof association.h3 !== "string" ||
    typeof association.hosting !== "string"
  )
    throw new Error("H3 Node resolution witness omitted the srvx provider association");

  const providerPaths = [association.root, association.h3, association.hosting];
  const canonicalProviders = await Promise.all(providerPaths.map((provider) => realpath(provider)));

  if (
    canonicalProviders.some((provider, index) => provider !== providerPaths[index]) ||
    canonicalProviders.some((provider) => !isWithinDirectory(canonicalRoot, provider)) ||
    new Set(canonicalProviders).size !== 1
  )
    throw new Error("H3 and Hosting did not resolve the same admitted srvx Node provider");

  return {
    cwd: canonicalCwd,
    nodeModulesRoot: canonicalRoot,
    entries,
    providerAssociation: {
      root: canonicalProviders[0]!,
      h3: canonicalProviders[1]!,
      hosting: canonicalProviders[2]!,
    },
  };
}

async function validateH3BunResolutionWitness(
  cwd: unknown,
  entries: unknown,
  expectedRoot: string,
  expectedCwd: string,
): Promise<{
  readonly cwd: string;
  readonly nodeModulesRoot: string;
  readonly entries: readonly { readonly specifier: string; readonly path: string }[];
}> {
  const canonicalRoot = await realpath(expectedRoot);
  const canonicalCwd = await realpath(expectedCwd);
  const expectedSpecifiers = ["@hesperia/hosting/h3/bun", "h3", "srvx"];

  if (cwd !== canonicalCwd)
    throw new Error("Bun H3 resolution witness ran from the wrong application directory");

  if (!Array.isArray(entries) || entries.length !== expectedSpecifiers.length)
    throw new Error("Bun H3 resolution witness omitted an exact installed import");

  const validated: { specifier: string; path: string }[] = [];

  for (const [index, entry] of entries.entries()) {
    if (
      typeof entry !== "object" ||
      entry === null ||
      !("specifier" in entry) ||
      typeof entry.specifier !== "string" ||
      entry.specifier !== expectedSpecifiers[index] ||
      !("path" in entry) ||
      typeof entry.path !== "string" ||
      !isAbsolute(entry.path)
    )
      throw new Error("Bun H3 resolution witness changed its exact imports or paths");

    const canonicalEntry = await realpath(entry.path);

    if (canonicalEntry !== entry.path || !isWithinDirectory(canonicalRoot, canonicalEntry))
      throw new Error("Bun H3 resolution escaped the admitted node_modules root");

    validated.push({ specifier: entry.specifier, path: canonicalEntry });
  }

  return { cwd: canonicalCwd, nodeModulesRoot: canonicalRoot, entries: validated };
}

afterEach(
  async () => {
    privateTestController?.abort();
    if (privateTestDeadlineTimer !== undefined) clearTimeout(privateTestDeadlineTimer);
    privateTestDeadlineTimer = undefined;

    const setupWasPending = installedWorkspacePromise !== undefined && !setupSettled;

    if (setupWasPending) setupAbortController?.abort();

    const cleanupErrors: unknown[] = [];

    try {
      await stopTrackedProcesses();
    } catch (cause) {
      cleanupErrors.push(cause);
    }

    const activeBody = privateTestBodyPromise;
    let privateBodySettled = activeBody === undefined;

    if (activeBody) {
      privateBodySettled = await waitForPromise(activeBody, setupCleanupTimeoutMs);

      if (!privateBodySettled)
        cleanupErrors.push(
          new Error("Admitted test body did not settle after its cancellation fence"),
        );
    }

    let privateOperationsSettled = true;

    if (admittedConsumer && privateFileOperations.size > 0) {
      privateOperationsSettled = await waitForPromise(
        Promise.allSettled(Array.from(privateFileOperations)),
        setupCleanupTimeoutMs,
      );

      if (!privateOperationsSettled)
        cleanupErrors.push(
          new Error("Admitted filesystem operations did not settle before test cleanup"),
        );
    }

    if (setupWasPending && installedWorkspacePromise) {
      const settled = await waitForPromise(installedWorkspacePromise, setupCleanupTimeoutMs);

      if (!settled)
        cleanupErrors.push(
          new Error(
            `Installed package workspace setup did not settle within ${setupCleanupTimeoutMs} ms after cancellation`,
          ),
        );
    }

    if (admittedConsumer) {
      if (admittedResidentProcesses.size > 0 || !privateOperationsSettled || !privateBodySettled)
        cleanupErrors.push(
          new Error("Admitted application scratch is retained until all owned work settles"),
        );
    } else {
      for (const application of applicationDirectories.splice(0)) {
        try {
          await rm(application, { recursive: true, force: true });
        } catch (cause) {
          cleanupErrors.push(cause);
        }
      }
    }

    if (cleanupErrors.length > 0)
      throw new AggregateError(cleanupErrors, "Installed HTTP test cleanup failed");
  },
  { timeout: 20_000 },
);

afterAll(
  async () => {
    const cleanupDeadlineAt = Date.now() + 55_000;
    const admittedModeRequested = admittedConsumerRequested();

    privateTestController?.abort();
    if (privateTestDeadlineTimer !== undefined) clearTimeout(privateTestDeadlineTimer);
    privateTestDeadlineTimer = undefined;

    if (installedWorkspacePromise !== undefined && !setupSettled) setupAbortController?.abort();

    let cleanupFailure: unknown;
    const retainCleanupFailure = (cause: unknown, message: string) => {
      cleanupFailure =
        cleanupFailure === undefined ? cause : new AggregateError([cleanupFailure, cause], message);
    };

    try {
      await stopTrackedProcesses();
    } catch (cause) {
      retainCleanupFailure(cause, "Installed HTTP process cleanup failed");
    }

    const activeSetup = installedWorkspacePromise;
    let setupPromiseSettled = activeSetup === undefined || setupSettled;

    if (admittedModeRequested && activeSetup !== undefined && !setupPromiseSettled) {
      setupPromiseSettled = await waitForPromise(activeSetup, setupCleanupTimeoutMs);

      if (!setupPromiseSettled)
        retainCleanupFailure(
          new Error(
            "Installed package workspace setup remains unresolved before final evidence cleanup",
          ),
          "Installed HTTP teardown could not settle owned work",
        );
    }

    const activeBody = privateTestBodyPromise;
    let privateBodySettled = activeBody === undefined;

    if (activeBody !== undefined) {
      privateBodySettled = await waitForPromise(activeBody, setupCleanupTimeoutMs);

      if (!privateBodySettled)
        retainCleanupFailure(
          new Error("Admitted test body remains unresolved before scratch cleanup"),
          "Installed HTTP teardown could not settle owned work",
        );
    }

    if (setupPromiseSettled && privateBodySettled && privateFileOperations.size > 0) {
      const settled = await waitForPromise(
        Promise.allSettled(Array.from(privateFileOperations)),
        setupCleanupTimeoutMs,
      );

      if (!settled)
        retainCleanupFailure(
          new Error("Admitted filesystem operations remain unresolved before scratch cleanup"),
          "Installed HTTP teardown could not settle owned work",
        );
    }

    const admission = admittedConsumer;

    if (admission) {
      if (cleanupFailure === undefined) {
        try {
          const remainingMs = cleanupDeadlineAt - Date.now();

          if (remainingMs < 1_000)
            throw new Error(
              "Insufficient afterAll time remains to reverify admitted inputs safely",
            );

          const guard = createSetupGuard(Math.min(45_000, remainingMs));

          await verifyAdmittedConsumer(admission, guard);
          const hostParserEvidence = await verifyAdmittedHostParserEvidence(admission);

          if (cleanupDeadlineAt - Date.now() < 1_000)
            throw new Error(
              "Insufficient afterAll time remains to retain evidence and clean admitted scratch safely",
            );

          await createAdmittedEvidenceFile(
            admission,
            "final-input-verification.json",
            `${JSON.stringify(
              {
                schema: "hesperia-express-admitted-consumer-final-verification-v1",
                verifiedAt: new Date().toISOString(),
                descriptorSha256: admission.descriptorSha256,
                consumerRoot: admission.root,
                nodeModulesRoot: admission.nodeModulesRoot,
                nodeModulesInventorySha256: admission.descriptor.nodeModules.inventorySha256,
                bun: admission.descriptor.tools.bun,
                node: admission.descriptor.tools.node,
                bunConfigPath: admission.bunConfigPath,
                hostParserObservations: hostParserEvidence,
              },
              null,
              2,
            )}\n`,
          );
          await cleanupAdmittedScratch(admission);
        } catch (cause) {
          cleanupFailure = cause;
        }
      }
    } else {
      try {
        if (retainedWorkerdApplications.size > 0)
          throw new Error(
            "Retained installed Workerd applications: " +
              [...retainedWorkerdApplications].join(", "),
          );

        if (retainedWindowsCarrierApplications.size > 0)
          throw new Error(
            "Retained installed Windows carrier applications: " +
              [...retainedWindowsCarrierApplications].join(", "),
          );

        if (installedWorkspace) await rm(installedWorkspace, { recursive: true, force: true });
      } catch (cause) {
        retainCleanupFailure(cause, "Installed HTTP workspace cleanup failed");
      }
    }

    if (cleanupFailure !== undefined) throw cleanupFailure;
  },
  { timeout: 60_000 },
);

function trackTransientProcess(
  process_: ReturnType<typeof Bun.spawn>,
  gracefulStopMs = gracefulTerminationMs,
): Promise<number> {
  const exited = process_.exited;

  transientProcesses.set(process_, { exited, gracefulStopMs });
  void exited.then(
    () => transientProcesses.delete(process_),
    () => transientProcesses.delete(process_),
  );

  return exited;
}

type ProcessOutputCapture = {
  readonly text: Promise<string>;
  readonly partial: () => string;
  readonly progress: { readonly bytes: number; readonly readerSettled: boolean };
  readonly waitForPattern: (
    pattern: RegExp,
  ) => Promise<{ readonly output: string; readonly matched: boolean }>;
  cancel(): Promise<void>;
};

type AdmittedResidentProcess = {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly startedAt: string;
  readonly exited: Promise<number>;
  readonly stdout: ProcessOutputCapture;
  readonly stderr: ProcessOutputCapture;
};

function captureProcessOutput(
  stream: ReadableStream<Uint8Array>,
  maxBytes = Number.POSITIVE_INFINITY,
): ProcessOutputCapture {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let output = "";
  let outputBytes = 0;
  let settled = false;
  const patternWaiters = new Set<{
    readonly pattern: RegExp;
    readonly resolve: (value: { readonly output: string; readonly matched: boolean }) => void;
  }>();

  function matches(pattern: RegExp): boolean {
    pattern.lastIndex = 0;
    return pattern.test(output);
  }

  function notifyPatternWaiters(): void {
    for (const waiter of patternWaiters) {
      const matched = matches(waiter.pattern);

      if (!matched && !settled) continue;
      patternWaiters.delete(waiter);
      waiter.resolve({ output, matched });
    }
  }

  const text = (async () => {
    try {
      while (true) {
        const chunk = await reader.read();

        if (chunk.done) {
          output += decoder.decode();
          notifyPatternWaiters();
          return output;
        }

        outputBytes += chunk.value.byteLength;
        if (outputBytes > maxBytes) throw new Error("Child output exceeded " + maxBytes + " bytes");

        output += decoder.decode(chunk.value, { stream: true });
        notifyPatternWaiters();
      }
    } finally {
      settled = true;
      reader.releaseLock();
      notifyPatternWaiters();
    }
  })();

  return {
    text,
    partial: () => output,
    get progress() {
      return { bytes: outputBytes, readerSettled: settled };
    },
    waitForPattern: (pattern) => {
      if (matches(pattern) || settled)
        return Promise.resolve({ output, matched: matches(pattern) });

      return new Promise((resolve) => {
        patternWaiters.add({ pattern, resolve });
      });
    },
    cancel: () => (settled ? Promise.resolve() : reader.cancel()),
  };
}

async function spawnAdmittedResidentProcess(
  command: readonly string[],
  cwd: string,
  admission: AdmittedConsumer,
): Promise<ReturnType<typeof Bun.spawn>> {
  const guard = privateTestGuard ?? createSetupGuard(10_000);

  assertSetupActive(guard.signal, guard.deadlineAt);
  const executable = command[0];

  if (executable === undefined)
    throw new TypeError("An admitted resident command requires an executable");

  await verifyAdmittedCommandInputs(admission, executable, guard);
  await assertNoScratchNodeModules(admission, guard);
  assertSetupActive(guard.signal, guard.deadlineAt);

  const argv = [executable, ...admittedBunArguments(admission, command.slice(1))];
  const startedAt = new Date().toISOString();
  let process_: Bun.ReadableSubprocess;

  try {
    process_ = Bun.spawn(argv, {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      env: admittedChildEnvironment(),
    });
  } catch (cause) {
    await journalAdmittedCommand(admission, {
      argv,
      cwd,
      pid: null,
      startedAt,
      endedAt: new Date().toISOString(),
      exitCode: null,
      signal: null,
      stdout: "",
      stderr: "",
      failure: errorText(cause),
    });
    throw cause;
  }

  const exited = trackTransientProcess(process_);

  try {
    const observation: AdmittedResidentProcess = {
      argv,
      cwd,
      startedAt,
      exited,
      stdout: captureProcessOutput(process_.stdout),
      stderr: captureProcessOutput(process_.stderr),
    };

    void observation.stdout.text.catch(() => undefined);
    void observation.stderr.text.catch(() => undefined);
    admittedResidentProcesses.set(process_, observation);
    return process_;
  } catch (cause) {
    await stopChild(process_).catch(() => undefined);
    await journalAdmittedCommand(admission, {
      argv,
      cwd,
      pid: process_.pid,
      startedAt,
      endedAt: new Date().toISOString(),
      exitCode: null,
      signal: null,
      stdout: "",
      stderr: "",
      failure: errorText(cause),
    });
    throw cause;
  }
}

async function journalAdmittedResidentProcess(
  admission: AdmittedConsumer,
  process_: ReturnType<typeof Bun.spawn>,
  observation: AdmittedResidentProcess,
): Promise<unknown[]> {
  const failures: unknown[] = [];
  const settledResults = Promise.allSettled([
    observation.exited,
    observation.stdout.text,
    observation.stderr.text,
  ]);
  let settled = await waitForPromise(settledResults, outputDrainTimeoutMs);

  if (!settled) {
    failures.push(
      new Error(
        `Resident child ${process_.pid} did not finish output draining in ${outputDrainTimeoutMs} ms`,
      ),
    );
    failures.push(...(await cancelProcessOutputs(observation.stdout, observation.stderr)));
    settled = await waitForPromise(settledResults, outputCancelTimeoutMs);
  }

  const results = settled ? await settledResults : undefined;

  if (!settled)
    failures.push(
      new Error(`Resident child ${process_.pid} output remained unresolved after cancellation`),
    );

  const exit = results?.[0];
  const stdout = results?.[1];
  const stderr = results?.[2];

  if (exit?.status === "rejected") failures.push(exit.reason);
  if (stdout?.status === "rejected") failures.push(stdout.reason);
  if (stderr?.status === "rejected") failures.push(stderr.reason);

  let journalWritten = false;

  try {
    await journalAdmittedCommand(admission, {
      argv: observation.argv,
      cwd: observation.cwd,
      pid: process_.pid,
      startedAt: observation.startedAt,
      endedAt: new Date().toISOString(),
      exitCode: exit?.status === "fulfilled" ? exit.value : null,
      signal: null,
      stdout: stdout?.status === "fulfilled" ? stdout.value : observation.stdout.partial(),
      stderr: stderr?.status === "fulfilled" ? stderr.value : observation.stderr.partial(),
      ...(failures.length > 0 ? { failure: failures.map(errorText).join("\n") } : {}),
    });
    journalWritten = true;
  } catch (cause) {
    failures.push(cause);
  }

  if (settled && journalWritten) admittedResidentProcesses.delete(process_);
  return failures;
}

async function waitForPromise<T>(promise: Promise<T>, timeoutMs: number): Promise<boolean> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const settled = await Promise.race([
    promise.then(
      () => true,
      () => true,
    ),
    new Promise<boolean>((resolve) => {
      timeout = setTimeout(() => resolve(false), timeoutMs);
    }),
  ]);

  if (timeout !== undefined) clearTimeout(timeout);

  return settled;
}

async function readProcessOutput(
  stdout: ProcessOutputCapture,
  stderr: ProcessOutputCapture,
  timeoutMs: number,
): Promise<
  | { readonly kind: "drained"; readonly stdout: string; readonly stderr: string }
  | { readonly kind: "timeout" }
> {
  let timeout: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      Promise.all([stdout.text, stderr.text]).then(([stdoutText, stderrText]) => ({
        kind: "drained" as const,
        stdout: stdoutText,
        stderr: stderrText,
      })),
      new Promise<{ readonly kind: "timeout" }>((resolve) => {
        timeout = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs);
      }),
    ]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

async function cancelProcessOutput(capture: ProcessOutputCapture): Promise<unknown[]> {
  let cancellation: Promise<void>;

  try {
    cancellation = capture.cancel();
  } catch (cause) {
    return [cause];
  }

  let timeout: ReturnType<typeof setTimeout> | undefined;
  const outcome = await Promise.race([
    cancellation.then(
      () => ({ kind: "cancelled" as const }),
      (cause: unknown) => ({ kind: "rejected" as const, cause }),
    ),
    new Promise<{ readonly kind: "timeout" }>((resolve) => {
      timeout = setTimeout(() => resolve({ kind: "timeout" }), outputCancelTimeoutMs);
    }),
  ]);

  if (timeout !== undefined) clearTimeout(timeout);

  if (outcome.kind === "timeout")
    return [new Error(`Child output reader cancellation exceeded ${outputCancelTimeoutMs} ms`)];

  if (outcome.kind === "rejected") return [outcome.cause];

  return [];
}

async function cancelProcessOutputs(
  stdout: ProcessOutputCapture,
  stderr: ProcessOutputCapture,
): Promise<unknown[]> {
  const failures = (
    await Promise.all([cancelProcessOutput(stdout), cancelProcessOutput(stderr)])
  ).flat();
  const readersSettled = await waitForPromise(
    Promise.allSettled([stdout.text, stderr.text]),
    outputCancelTimeoutMs,
  );

  if (!readersSettled)
    failures.push(
      new Error(
        `Child output readers did not settle within ${outputCancelTimeoutMs} ms after cancellation`,
      ),
    );

  return failures;
}

async function stopChild(process_: ReturnType<typeof Bun.spawn>): Promise<void> {
  const existingStop = childTerminationPromises.get(process_);

  if (existingStop) return existingStop;

  const tracked = transientProcesses.get(process_);
  const exited = tracked?.exited ?? process_.exited;
  const stopping = (async () => {
    if (await waitForPromise(exited, 0)) return;

    try {
      process_.kill();
    } catch {
      // The process may have exited between the status check and kill.
    }

    if (await waitForPromise(exited, tracked?.gracefulStopMs ?? gracefulTerminationMs)) return;

    try {
      process_.kill("SIGKILL");
    } catch {
      // Keep waiting for the observed exit before reporting cleanup failure.
    }

    if (!(await waitForPromise(exited, forcedTerminationMs)))
      throw new Error(`Child process ${process_.pid} did not exit after forced termination`);
  })();

  childTerminationPromises.set(process_, stopping);

  try {
    await stopping;
  } finally {
    childTerminationPromises.delete(process_);
  }
}

async function stopTrackedProcesses(): Promise<void> {
  const processes = new Set([
    ...previews.splice(0),
    ...consumers.splice(0),
    ...transientProcesses.keys(),
    ...admittedResidentProcesses.keys(),
  ]);
  const outcomes = await Promise.allSettled([...processes].map((process_) => stopChild(process_)));
  const failures = outcomes.flatMap((outcome) =>
    outcome.status === "rejected" ? [outcome.reason] : [],
  );

  if (admittedConsumer) {
    for (const [index, process_] of [...processes].entries()) {
      const observation = admittedResidentProcesses.get(process_);

      if (!observation) continue;

      const outcome = outcomes[index];

      if (outcome?.status === "rejected") {
        try {
          await journalAdmittedCommand(admittedConsumer, {
            argv: observation.argv,
            cwd: observation.cwd,
            pid: process_.pid,
            startedAt: observation.startedAt,
            endedAt: new Date().toISOString(),
            exitCode: null,
            signal: null,
            stdout: observation.stdout.partial(),
            stderr: observation.stderr.partial(),
            failure: `Resident process exit was not confirmed; ownership retained for retry: ${errorText(outcome.reason)}`,
          });
        } catch (cause) {
          failures.push(cause);
        }

        continue;
      }

      failures.push(
        ...(await journalAdmittedResidentProcess(admittedConsumer, process_, observation)),
      );
    }
  }

  if (failures.length > 0)
    throw new AggregateError(failures, "One or more child processes did not stop cleanly");
}

function assertSetupActive(signal: AbortSignal, deadlineAt: number): void {
  if (signal.aborted)
    throw new Error("Installed package workspace setup was cancelled during test cleanup");

  if (Date.now() >= deadlineAt)
    throw new Error(`Installed package workspace setup exceeded its ${setupTimeoutMs} ms deadline`);
}

function readInstalledWorkerdBuildPhasePrefix(stderr: string, pid: number): string {
  const phases = ["prepare-entered", "prepare-returned", "write-entered", "write-returned"];
  const lines = stderr.slice(0, 4096).split("\n");

  lines.pop();

  const observed: { phase: string; monotonicMs: number }[] = [];
  let previousTime = -1;

  for (const line of lines) {
    if (!line.startsWith("HESPERIA_WORKERD_BUILD_R40_V1 ")) continue;

    const match = /^HESPERIA_WORKERD_BUILD_R40_V1 ([a-z-]+) ([0-9]{1,10}) ([0-9]{1,12})\r?$/.exec(
      line,
    );
    const phase = phases[observed.length];

    if (!match || phase === undefined || match[1] !== phase || match[2] !== String(pid)) break;

    const monotonicMs = Number(match[3]);

    if (monotonicMs < previousTime) break;

    observed.push({ phase, monotonicMs });
    previousTime = monotonicMs;

    if (observed.length === phases.length) break;
  }

  return `\nInstalled Workerd CLI stderr phase prefix ${JSON.stringify({
    pid,
    state: observed.length === 0 ? "unobserved" : "observed-prefix",
    observed,
  })}`;
}

function readInstalledWorkerdPreparePhasePrefix(
  stderr: string,
  pid: number,
): readonly { phase: string; monotonicMs: number }[] | undefined {
  if (stderr.length > 4096) return undefined;

  const outerPhases = ["prepare-entered", "prepare-returned", "write-entered", "write-returned"];
  const preparePhases = [
    "discovery-entered",
    "discovery-returned",
    "guards-entered",
    "guards-returned",
    "final-configured-entered",
  ];
  const configuredPhases = [
    "checking-entered",
    "checking-returned",
    "browser-entered",
    "browser-returned",
    "native-entered",
    "native-returned",
    "binding-entered",
    "binding-returned",
  ];
  let prepareIndex = 0;
  let configuredIndex = 0;
  let cleanupState = 0;
  let browserOpened = false;
  let bindingBranchObserved = false;
  let capturePhases: string[] | undefined;
  let captureIndex = 0;
  let progressCount = 0;
  let previousProgress = -1;
  let progressLeftSetup = false;
  let captureStartedMs = -1;
  let previousValidationMs = 0;
  let previousOperationMs = 0;
  const namespace = "HESPERIA_WORKERD_";
  const record =
    /^HESPERIA_WORKERD_(BUILD|PREPARE)_R40_V1 (local-workerd-json )?([a-z0-9-]+) ([1-9][0-9]{0,9}) (0|[1-9][0-9]{0,11})\r?$/u;
  const lines = stderr.split("\n");

  if (lines.pop()?.startsWith(namespace)) return undefined;

  const observed: { phase: string; monotonicMs: number }[] = [];
  let outerCount = 0;
  let previousTime = -1;

  for (const line of lines) {
    if (!line.startsWith(namespace)) continue;

    const match = record.exec(line);

    if (!match || match[3] === undefined || match[4] !== String(pid)) return undefined;

    const monotonicMs = Number(match[5]);

    if (monotonicMs < previousTime) return undefined;
    previousTime = monotonicMs;

    if (match[1] === "BUILD") {
      if (match[2] !== undefined || match[3] !== outerPhases[outerCount]) return undefined;

      outerCount += 1;
    } else {
      if (outerCount !== 1 || match[2] === undefined) return undefined;
      let phase: string | undefined;

      if (prepareIndex < preparePhases.length) {
        phase = preparePhases[prepareIndex++];
      } else if (match[3] === "cleanup-entered" && cleanupState === 0) {
        phase = "cleanup-entered";
        cleanupState = 1;
      } else if (cleanupState === 1) {
        phase = "cleanup-attempts-settled";
        cleanupState = 2;
      } else if (
        cleanupState === 0 &&
        configuredIndex === 7 &&
        !bindingBranchObserved &&
        (match[3] === "binding-capture" || match[3] === "binding-fallback")
      ) {
        phase = match[3];
        bindingBranchObserved = true;

        if (phase === "binding-capture") {
          capturePhases = [
            "capture-browser-entered",
            "capture-browser-returned",
            "capture-native-entered",
            "capture-native-returned",
          ];
        }
      } else if (match[3].startsWith("capture-progress-")) {
        const progress =
          /^capture-progress-(0|[1-9][0-9]{0,8})-(setup|pre|await|post|idle)-(0|[1-9][0-9]{0,5})-(0|[1-9][0-9]{0,5})$/u.exec(
            match[3],
          );

        if (
          !progress ||
          cleanupState !== 0 ||
          configuredIndex !== 7 ||
          capturePhases === undefined ||
          captureIndex !== 1 ||
          progressCount >= 11
        ) {
          return undefined;
        }

        const count = Number(progress[1]);
        const validationMs = Number(progress[3]);
        const operationMs = Number(progress[4]);

        if (
          count < previousProgress ||
          validationMs < previousValidationMs ||
          operationMs < previousOperationMs ||
          captureStartedMs < 0 ||
          validationMs + operationMs > monotonicMs - captureStartedMs
        )
          return undefined;

        if (
          progress[2] === "setup" &&
          (progressLeftSetup || count !== 0 || validationMs !== 0 || operationMs !== 0)
        )
          return undefined;

        previousValidationMs = validationMs;
        previousOperationMs = operationMs;
        if (progress[2] !== "setup") progressLeftSetup = true;
        previousProgress = count;
        progressCount += 1;
        phase = match[3];
      } else if (
        cleanupState === 0 &&
        configuredIndex === 7 &&
        capturePhases !== undefined &&
        match[3] !== "binding-returned"
      ) {
        if (captureIndex === 4) {
          capturePhases.push(
            ...(match[3] === "capture-declarations-skipped"
              ? ["capture-declarations-skipped"]
              : ["capture-declarations-entered", "capture-declarations-returned"]),
            "capture-finalize-entered",
            "capture-finalize-returned",
            "capture-validation-returned",
          );
        }

        phase = capturePhases[captureIndex++];
        if (phase === "capture-browser-entered") captureStartedMs = monotonicMs;
      } else if (
        cleanupState === 2 &&
        (configuredIndex === configuredPhases.length ||
          configuredIndex === configuredPhases.length - 2)
      ) {
        phase = "final-configured-returned";
        cleanupState = 3;
      } else if (cleanupState === 0) {
        // A checking session can have no browser options.
        if (configuredIndex === 2 && match[3] === "native-entered") configuredIndex = 4;
        if (configuredIndex === 2 && match[3] === "browser-entered") browserOpened = true;

        if (configuredIndex === 6 && !browserOpened && match[3] === "binding-entered")
          return undefined;

        if (configuredIndex === 7 && match[3] === "binding-returned" && !bindingBranchObserved)
          return undefined;

        phase = configuredPhases[configuredIndex++];
      }

      if (phase === undefined || match[3] !== phase) return undefined;

      observed.push({ phase, monotonicMs });
    }
  }

  return observed.length === 0 ? undefined : observed;
}

test("Workerd prepare observations preserve optional sessions and disposal attempts", () => {
  const prefix = [
    "discovery-entered",
    "discovery-returned",
    "guards-entered",
    "guards-returned",
    "final-configured-entered",
    "checking-entered",
    "checking-returned",
  ];
  const browser = ["browser-entered", "browser-returned"];
  const native = ["native-entered", "native-returned"];
  const capture = [
    "capture-browser-entered",
    "capture-browser-returned",
    "capture-native-entered",
    "capture-native-returned",
  ];
  const finalized = [
    "capture-finalize-entered",
    "capture-finalize-returned",
    "capture-validation-returned",
  ];
  const captureBranches = [
    [...capture, "capture-declarations-entered", "capture-declarations-returned", ...finalized],
    [...capture, "capture-declarations-skipped", ...finalized],
  ];
  const binding = [
    "binding-entered",
    "binding-capture",
    ...captureBranches[0]!,
    "binding-returned",
  ];
  const cleanup = ["cleanup-entered", "cleanup-attempts-settled"];
  const read = (phases: string[]) =>
    readInstalledWorkerdPreparePhasePrefix(
      [
        "HESPERIA_WORKERD_BUILD_R40_V1 prepare-entered 42 0",
        ...phases.map(
          (phase, index) =>
            "HESPERIA_WORKERD_PREPARE_R40_V1 local-workerd-json " + phase + " 42 " + (index + 1),
        ),
        "",
      ].join("\n"),
      42,
    );

  for (const browserPhases of [[], browser]) {
    for (const bindingPhases of [[], binding]) {
      if (bindingPhases.length && !browserPhases.length) continue;
      const phases = [
        ...prefix,
        ...browserPhases,
        ...native,
        ...bindingPhases,
        ...cleanup,
        "final-configured-returned",
      ];

      expect(read(phases)?.map(({ phase }) => phase)).toEqual(phases);
    }
  }

  const interrupted = [...prefix, "browser-entered", ...cleanup];

  for (const branch of ["binding-capture", "binding-fallback"]) {
    const selected = [...prefix, ...browser, ...native, "binding-entered", branch];

    for (const steps of branch === "binding-capture" ? captureBranches : [[]]) {
      const completed = [
        ...selected,
        ...steps,
        "binding-returned",
        ...cleanup,
        "final-configured-returned",
      ];

      expect(read(completed)?.map(({ phase }) => phase)).toEqual(completed);

      for (let index = 0; index < steps.length; index += 1) {
        const partial = [...selected, ...steps.slice(0, index)];

        expect(read(partial)?.map(({ phase }) => phase)).toEqual(partial);
        expect(read([...partial, ...cleanup])?.map(({ phase }) => phase)).toEqual([
          ...partial,
          ...cleanup,
        ]);
        const returned = [...partial, "binding-returned"];

        expect(read(returned)?.map(({ phase }) => phase)).toEqual(returned);
      }
    }

    expect(read([...selected, branch])).toBeUndefined();
    expect(read([...prefix, ...browser, ...native, branch])).toBeUndefined();
  }

  const captureSelected = [...prefix, ...browser, ...native, "binding-entered", "binding-capture"];
  const fallbackSelected = [
    ...prefix,
    ...browser,
    ...native,
    "binding-entered",
    "binding-fallback",
  ];

  expect(read([...fallbackSelected, capture[0]!])).toBeUndefined();
  expect(read([...captureSelected, capture[1]!])).toBeUndefined();
  expect(read([...captureSelected, ...capture, "capture-declarations-returned"])).toBeUndefined();
  expect(
    read([
      ...captureSelected,
      ...capture,
      "capture-declarations-skipped",
      "capture-declarations-entered",
    ]),
  ).toBeUndefined();
  expect(
    read([...captureSelected, ...captureBranches[0]!, "capture-validation-returned"]),
  ).toBeUndefined();

  const browserCapture = [...captureSelected, "capture-browser-entered"];
  const progress = [
    "capture-progress-0-setup-0-0",
    "capture-progress-1-pre-1-0",
    "capture-progress-1-await-1-1",
    "capture-progress-2-post-1-2",
    "capture-progress-2-idle-2-2",
  ];
  const progressed = [...browserCapture, ...progress];
  const sample = "capture-progress-3-await-1234-8766";
  const sampleText = [
    "HESPERIA_WORKERD_BUILD_R40_V1 prepare-entered 42 0",
    ...browserCapture.map(
      (phase) => "HESPERIA_WORKERD_PREPARE_R40_V1 local-workerd-json " + phase + " 42 0",
    ),
    "HESPERIA_WORKERD_PREPARE_R40_V1 local-workerd-json " + sample + " 42 10000",
    "",
  ].join("\n");

  expect(readInstalledWorkerdPreparePhasePrefix(sampleText, 42)?.at(-1)).toEqual({
    phase: sample,
    monotonicMs: 10_000,
  });
  expect(
    readInstalledWorkerdPreparePhasePrefix(sampleText.replace("1234-8766", "1234-8767"), 42),
  ).toBeUndefined();
  expect(readInstalledWorkerdPreparePhasePrefix(sampleText.padEnd(4097, "x"), 42)).toBeUndefined();

  expect(read(progressed)?.map(({ phase }) => phase)).toEqual(progressed);
  expect(read([...progressed, ...captureBranches[0]!.slice(1), "binding-returned"])).toBeDefined();
  expect(read([...progressed, ...cleanup])?.map(({ phase }) => phase)).toEqual([
    ...progressed,
    ...cleanup,
  ]);

  for (const invalid of [
    "capture-progress-01-pre-0-0",
    "capture-progress-1000000000-pre-0-0",
    "capture-progress--1-pre-0-0",
    "capture-progress-3-unknown-0-0",
    "capture-progress-1-idle-2-2",
    "capture-progress-3-idle-1-2",
    "capture-progress-3-idle-2-1",
    "capture-progress-3-idle-3",
    "capture-progress-3-idle-1000000-0",
    "capture-progress-3-idle-2-1000000",
    "capture-progress-3-idle-4-4",
  ]) {
    expect(read([...progressed, invalid])).toBeUndefined();
  }

  expect(read([...captureSelected, progress[0]!])).toBeUndefined();
  expect(
    read([...browserCapture, "capture-progress-0-pre-0-0", "capture-progress-0-setup-0-0"]),
  ).toBeUndefined();
  expect(read([...browserCapture, "capture-progress-1-setup-0-0"])).toBeUndefined();
  expect(read([...fallbackSelected, progress[0]!])).toBeUndefined();
  expect(read([...browserCapture, "capture-browser-returned", progress[0]!])).toBeUndefined();
  const atLimit = [...browserCapture, ...Array<string>(11).fill("capture-progress-0-idle-0-0")];

  expect(read(atLimit)).toBeDefined();
  expect(read([...atLimit, "capture-progress-0-idle-0-0"])).toBeUndefined();

  const pending = [...prefix, ...browser, ...native, "binding-entered"];
  const pendingText = [
    "HESPERIA_WORKERD_BUILD_R40_V1 prepare-entered 42 0",
    ...pending.map(
      (phase, index) =>
        "HESPERIA_WORKERD_PREPARE_R40_V1 local-workerd-json " + phase + " 42 " + (index + 1),
    ),
    "",
  ].join("\n");

  const progressText = [
    "HESPERIA_WORKERD_BUILD_R40_V1 prepare-entered 42 0",
    ...progressed.map(
      (phase, index) =>
        "HESPERIA_WORKERD_PREPARE_R40_V1 local-workerd-json " + phase + " 42 " + (index + 1),
    ),
    "",
  ].join("\n");

  expect(
    readInstalledWorkerdPreparePhasePrefix(progressText, 42)?.map(({ phase }) => phase),
  ).toEqual(progressed);
  expect(
    readInstalledWorkerdPreparePhasePrefix(
      progressText +
        "HESPERIA_WORKERD_PREPARE_R40_V1 local-workerd-json capture-progress-3-pre-2-2",
      42,
    ),
  ).toBeUndefined();
  expect(
    readInstalledWorkerdPreparePhasePrefix(
      progressText +
        "HESPERIA_WORKERD_PREPARE_R40_V1 local-workerd-json capture-progress-3-pre-2-2 43 999\n",
      42,
    ),
  ).toBeUndefined();
  expect(
    readInstalledWorkerdPreparePhasePrefix(
      progressText +
        "HESPERIA_WORKERD_PREPARE_R40_V1 local-workerd-json capture-progress-3-pre-2-2 42 0\n",
      42,
    ),
  ).toBeUndefined();

  expect(readInstalledWorkerdPreparePhasePrefix(pendingText + "HESPERIA_WORK", 42)).toEqual(
    read(pending),
  );
  expect(
    readInstalledWorkerdPreparePhasePrefix(pendingText + "HESPERIA_WORKERD_", 42),
  ).toBeUndefined();
  expect(
    readInstalledWorkerdPreparePhasePrefix(
      pendingText + "HESPERIA_WORKERD_PREPARE_R40_V1 local-workerd-json binding-capture 42 99",
      42,
    ),
  ).toBeUndefined();
  expect(
    readInstalledWorkerdPreparePhasePrefix(pendingText + "x".repeat(4097), 42),
  ).toBeUndefined();

  expect(read(interrupted)?.map(({ phase }) => phase)).toEqual(interrupted);
  expect(read([...prefix, "browser-entered", ...native])).toBeUndefined();
  expect(
    read([...prefix, ...browser, ...native, "binding-entered", "binding-returned"]),
  ).toBeUndefined();
  expect(read([...prefix, ...native, "binding-returned"])).toBeUndefined();
  expect(read([...prefix, ...native, ...binding])).toBeUndefined();
  expect(read([...prefix, ...native, "cleanup-entered", "cleanup-returned"])).toBeUndefined();
  expect(read([...interrupted, "final-configured-returned"])).toBeUndefined();
});

async function runCommand(
  command: readonly string[],
  cwd: string,
  budget:
    | number
    | {
        readonly executionMs: number;
        readonly gracefulStopMs: number;
        readonly reportTimeoutProgress?: boolean;
      } = commandTimeoutMs,
  setup?: { readonly signal: AbortSignal; readonly deadlineAt: number },
  admission?: AdmittedConsumer,
  caseId?: "N22-DRIFT",
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  const timeoutMs = typeof budget === "number" ? budget : budget.executionMs;
  const gracefulStopMs = typeof budget === "number" ? gracefulTerminationMs : budget.gracefulStopMs;

  if (setup) assertSetupActive(setup.signal, setup.deadlineAt);

  if (caseId !== undefined && admission === undefined)
    throw new TypeError("N22-DRIFT execution requires an admitted exact execution receipt");

  const admissionGuard = admission
    ? (setup ?? privateTestGuard ?? createSetupGuard(10_000))
    : undefined;

  if (admission && admissionGuard) {
    assertSetupActive(admissionGuard.signal, admissionGuard.deadlineAt);
    const executable = command[0];

    if (executable === undefined) throw new TypeError("An admitted command requires an executable");
    await verifyAdmittedCommandInputs(admission, executable, admissionGuard, caseId);
    await assertNoScratchNodeModules(admission, admissionGuard);
    assertSetupActive(admissionGuard.signal, admissionGuard.deadlineAt);
  }

  const remainingSetupMs = admissionGuard
    ? admissionGuard.deadlineAt - Date.now()
    : setup
      ? setup.deadlineAt - Date.now()
      : timeoutMs;

  if (remainingSetupMs <= 0)
    throw new Error(`Installed package workspace setup exceeded its ${setupTimeoutMs} ms deadline`);

  const effectiveTimeoutMs = Math.min(timeoutMs, remainingSetupMs);
  const startedAt = new Date().toISOString();
  let process_: Bun.ReadableSubprocess;

  try {
    const inheritedEnv = admission ? admittedChildEnvironment() : undefined;
    const env =
      typeof budget !== "number" && budget.reportTimeoutProgress === true
        ? { ...(inheritedEnv ?? process.env), HESPERIA_INSTALLED_WORKERD_BUILD_TRACE: "r40-v1" }
        : inheritedEnv;

    process_ = Bun.spawn(
      [...command],
      env ? { cwd, stdout: "pipe", stderr: "pipe", env } : { cwd, stdout: "pipe", stderr: "pipe" },
    );
  } catch (cause) {
    if (admission) {
      await journalAdmittedCommand(admission, {
        argv: command,
        cwd,
        pid: null,
        startedAt,
        endedAt: new Date().toISOString(),
        exitCode: null,
        signal: null,
        stdout: "",
        stderr: "",
        failure: errorText(cause),
      });
    }

    throw cause;
  }

  const exited = trackTransientProcess(process_, gracefulStopMs);
  const stdout = captureProcessOutput(process_.stdout);
  const stderr = captureProcessOutput(process_.stderr);
  let timeoutProgress = "";
  let workerdLivePublication: ReturnType<typeof scheduleWorkerdPublicationSample>;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let outcome:
    | {
        readonly kind: "exited";
        readonly status: number;
        readonly stdout: string;
        readonly stderr: string;
      }
    | { readonly kind: "timeout" };

  try {
    outcome = await Promise.race([
      Promise.all([exited, stdout.text, stderr.text]).then(([status, stdoutText, stderrText]) => ({
        kind: "exited" as const,
        status,
        stdout: stdoutText,
        stderr: stderrText,
      })),
      new Promise<{ readonly kind: "timeout" }>((resolve) => {
        let workerdSampleClock: number | undefined;

        try {
          if (typeof budget !== "number" && budget.reportTimeoutProgress)
            workerdSampleClock = performance.now();
        } catch {
          // The optional sample cannot change the command outcome.
        }

        timeout = setTimeout(() => {
          resolve({ kind: "timeout" });

          try {
            if (typeof budget === "number" || !budget.reportTimeoutProgress) return;

            timeoutProgress = `\nInstalled Workerd CLI at timeout ${JSON.stringify({
              cwd,
              pid: process_.pid,
              exitCode: process_.exitCode,
              signalCode: process_.signalCode,
              stdout: stdout.progress,
              stderr: stderr.progress,
            })}`;
          } catch {
            timeoutProgress = "\nInstalled Workerd CLI timeout progress unavailable";
          }
        }, effectiveTimeoutMs);

        try {
          if (workerdSampleClock !== undefined)
            workerdLivePublication = scheduleWorkerdPublicationSample(
              process_,
              cwd,
              workerdSampleClock,
              effectiveTimeoutMs,
            );
        } catch {
          // The optional sample cannot change the command outcome.
        }
      }),
    ]);
  } catch (cause) {
    if (timeout !== undefined) clearTimeout(timeout);
    workerdLivePublication?.cancel();

    const cleanupFailures: unknown[] = [];
    let childStopped = false;

    try {
      await stopChild(process_);
      childStopped = true;
    } catch (stopCause) {
      cleanupFailures.push(stopCause);
    }

    cleanupFailures.push(...(await cancelProcessOutputs(stdout, stderr)));

    if (admission) {
      let exitCode: number | null = null;

      if (childStopped) exitCode = await exited;

      try {
        await journalAdmittedCommand(admission, {
          argv: command,
          cwd,
          pid: process_.pid,
          startedAt,
          endedAt: new Date().toISOString(),
          exitCode,
          signal: null,
          stdout: stdout.partial(),
          stderr: stderr.partial(),
          failure: errorText(cause),
        });
      } catch (journalCause) {
        cleanupFailures.push(journalCause);
      }
    }

    if (cleanupFailures.length > 0)
      throw new AggregateError(
        [cause, ...cleanupFailures],
        `${command.join(" ")} failed and child cleanup did not complete cleanly`,
      );

    throw cause;
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
    workerdLivePublication?.cancel();
  }

  if (outcome.kind === "timeout") {
    const timeoutFailure = new Error(
      `${command.join(" ")} timed out after ${effectiveTimeoutMs} ms`,
    );
    const cleanupFailures: unknown[] = [];
    let childStopped = false;

    try {
      await stopChild(process_);
      childStopped = true;
    } catch (cause) {
      cleanupFailures.push(cause);
    }

    let output: Awaited<ReturnType<typeof readProcessOutput>> | undefined;
    let outputCancellationRequired = false;

    try {
      output = await readProcessOutput(stdout, stderr, outputDrainTimeoutMs);
    } catch (cause) {
      cleanupFailures.push(cause);
      outputCancellationRequired = true;
    }

    if (output?.kind === "timeout") {
      cleanupFailures.push(
        new Error(`Child output pipes did not drain within ${outputDrainTimeoutMs} ms after exit`),
      );
      outputCancellationRequired = true;
    }

    if (outputCancellationRequired)
      cleanupFailures.push(...(await cancelProcessOutputs(stdout, stderr)));

    if (admission) {
      const exitCode = childStopped ? await exited : null;

      try {
        await journalAdmittedCommand(admission, {
          argv: command,
          cwd,
          pid: process_.pid,
          startedAt,
          endedAt: new Date().toISOString(),
          exitCode,
          signal: null,
          stdout: output?.kind === "drained" ? output.stdout : stdout.partial(),
          stderr: output?.kind === "drained" ? output.stderr : stderr.partial(),
          failure: timeoutFailure.message,
        });
      } catch (journalCause) {
        cleanupFailures.push(journalCause);
      }
    }

    let workerdPublication = "";

    try {
      if (typeof budget !== "number" && budget.reportTimeoutProgress) {
        const retiredExitCode = childStopped ? await exited.catch(() => null) : null;
        const afterRetirement = Number.isInteger(retiredExitCode)
          ? await readWorkerdPublication(
              cwd,
              output?.kind === "drained" ? output.stdout : stdout.partial(),
            ).catch(() => ({ state: "readback-unavailable" }))
          : { state: "child-retirement-unobserved" };

        workerdPublication = `\nInstalled Workerd build readback ${JSON.stringify({
          cwd,
          pid: process_.pid,
          beforeDeadline: workerdLivePublication?.observed() ?? { state: "unobserved" },
          retiredExitCode,
          afterRetirement,
        })}`;
      }
    } catch {
      workerdPublication = "\nInstalled Workerd build readback unavailable";
    }

    let workerdPhasePrefix = "";

    if (
      cleanupFailures.length > 0 &&
      typeof budget !== "number" &&
      budget.reportTimeoutProgress === true
    ) {
      try {
        workerdPhasePrefix = readInstalledWorkerdBuildPhasePrefix(
          output?.kind === "drained" ? output.stderr : stderr.partial(),
          process_.pid,
        );
      } catch {
        // The optional report must preserve the timeout and cleanup failures.
      }
    }

    let workerdPreparePhasePrefix = "";

    if (typeof budget !== "number" && budget.reportTimeoutProgress === true) {
      try {
        const observed = readInstalledWorkerdPreparePhasePrefix(
          output?.kind === "drained" ? output.stderr : stderr.partial(),
          process_.pid,
        );

        workerdPreparePhasePrefix = `\nInstalled Workerd local JSON prepare phase prefix ${JSON.stringify(
          {
            pid: process_.pid,
            state: observed === undefined ? "unobserved" : "observed-prefix",
            observed: observed ?? [],
          },
        )}`;
      } catch {
        // The optional report must preserve the timeout and cleanup failures.
      }
    }

    const timeoutDetails =
      timeoutProgress + workerdPublication + workerdPhasePrefix + workerdPreparePhasePrefix;

    timeoutFailure.message += timeoutDetails;

    if (cleanupFailures.length > 0)
      throw new AggregateError(
        [timeoutFailure, ...cleanupFailures],
        `${command.join(" ")} timed out and cleanup was incomplete${timeoutDetails}`,
      );

    const outputText =
      output?.kind === "drained"
        ? `${output.stdout}\n${output.stderr}`
        : `${stdout.partial()}\n${stderr.partial()}`;

    throw new Error(`${timeoutFailure.message}\n${outputText}`, {
      cause: timeoutFailure,
    });
  }

  if (admission) {
    await journalAdmittedCommand(admission, {
      argv: command,
      cwd,
      pid: process_.pid,
      startedAt,
      endedAt: new Date().toISOString(),
      exitCode: outcome.status,
      signal: null,
      stdout: outcome.stdout,
      stderr: outcome.stderr,
      ...(outcome.status === 0 ? {} : { failure: `${command.join(" ")} exited ${outcome.status}` }),
    });
  }

  if (setup) assertSetupActive(setup.signal, setup.deadlineAt);

  if (outcome.status !== 0)
    throw new Error(
      `${command.join(" ")} failed (${outcome.status})\n${outcome.stdout}\n${outcome.stderr}`,
    );

  return { stdout: outcome.stdout, stderr: outcome.stderr };
}

async function run(
  cwd: string,
  args: readonly string[],
  admission?: AdmittedConsumer,
): Promise<string> {
  const command = admission
    ? [process.execPath, ...admittedBunArguments(admission, args)]
    : [process.execPath, ...args];

  return (await runCommand(command, cwd, commandTimeoutMs, undefined, admission)).stdout;
}

async function runSetupCommand(
  cwd: string,
  setup: { readonly signal: AbortSignal; readonly deadlineAt: number },
  ...args: string[]
): Promise<string> {
  return (await runCommand([process.execPath, ...args], cwd, commandTimeoutMs, setup)).stdout;
}

async function runAdmittedSetupCommand(
  cwd: string,
  setup: SetupGuard,
  admission: AdmittedConsumer,
  ...args: string[]
): Promise<string> {
  const command = [process.execPath, ...admittedBunArguments(admission, args)];

  return (await runCommand(command, cwd, commandTimeoutMs, setup, admission)).stdout;
}

async function runExternalCommand(
  command: readonly string[],
  cwd: string,
  timeoutMs: number,
  admission?: AdmittedConsumer,
  caseId?: "N22-DRIFT",
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  return runCommand(command, cwd, timeoutMs, undefined, admission, caseId);
}

interface InstalledHostExecutorCommand {
  readonly argv: readonly string[];
  readonly caseId?: "N22-DRIFT";
}

function buildInstalledHostExecutorCommand(
  executorCase: InstalledHostExecutorCase,
  nodePath: string,
  admission: AdmittedConsumer | undefined,
  fixtureArguments: readonly string[],
): InstalledHostExecutorCommand {
  switch (executorCase.caseId) {
    case "NODE-BASELINE":
      return { argv: [nodePath, ...fixtureArguments] };
    case "BUN-NODE-PRODUCTION":
      if (!admission)
        throw new TypeError("BUN-NODE-PRODUCTION requires the admitted Express executor profile");

      return { argv: [process.execPath, ...admittedBunArguments(admission, fixtureArguments)] };
    case "N22-DRIFT": {
      const executor = admission?.n22DriftExecutor;

      if (!executor || executor.caseId !== "N22-DRIFT")
        throw new TypeError("N22-DRIFT requires its selected exact admitted execution receipt");

      return { argv: [executor.path, ...fixtureArguments], caseId: "N22-DRIFT" };
    }
  }
}

async function expectInstalledHostExecutor(
  observed: InstalledHostExecutorObservation,
  executorCase: InstalledHostExecutorCase,
  admission: AdmittedConsumer | undefined,
  nodePath: string,
): Promise<void> {
  expect(observed.caseId).toBe(executorCase.caseId);

  switch (executorCase.caseId) {
    case "NODE-BASELINE":
      expect(observed.kind).toBe("node");
      expect(observed.executablePath).toBe(await realpath(nodePath));
      expect(observed.version).toBe("22.23.2");
      expect(observed.processVersion).toBe("v22.23.2");
      expect(observed.nodeCompatibilityVersion).toBe("22.23.2");
      expect(observed.bunVersion).toBeNull();
      return;
    case "BUN-NODE-PRODUCTION": {
      const bun = admission?.descriptor.tools.bun;

      if (!admission || !bun)
        throw new TypeError("BUN-NODE-PRODUCTION requires the admitted Bun tool pin");

      expect(observed.kind).toBe("bun");
      expect(observed.executablePath).toBe(bun.path);
      expect(observed.version).toBe(bun.version);
      expect(observed.bunVersion).toBe(bun.version);
      expect(observed.nodeCompatibilityVersion).toEqual(expect.any(String));
      expect(observed.processVersion).toEqual(expect.any(String));
      return;
    }
    case "N22-DRIFT": {
      const executor = admission?.n22DriftExecutor;

      if (!executor || executor.caseId !== "N22-DRIFT")
        throw new TypeError("N22-DRIFT result has no selected exact admitted execution receipt");

      expect(executor.version).not.toBe("22.23.2");
      expect(observed.kind).toBe("node");
      expect(observed.executablePath).toBe(executor.path);
      expect(observed.version).toBe(executor.version);
      expect(observed.nodeCompatibilityVersion).toBe(executor.version);
      expect(observed.processVersion).toBe("v" + executor.version);
      expect(observed.bunVersion).toBeNull();
      return;
    }
  }
}

function registerInstalledHostExecutorTest(
  executorCase: InstalledHostExecutorCase,
  testName: string,
  body: () => Promise<void>,
): void {
  const runTest = withAdmittedTestBody(body);

  if (executorCase.caseId === "N22-DRIFT") {
    const displayName = n22DriftReceiptRequested
      ? testName
      : testName + " (UNSELECTED: N22-DRIFT exact receipt pair absent)";

    test.skipIf(!n22DriftReceiptRequested)(displayName, runTest, 120_000);
    return;
  }

  test(testName, runTest, 120_000);
}

async function pack(
  workspace: string,
  root: string,
  setup: { readonly signal: AbortSignal; readonly deadlineAt: number },
): Promise<string> {
  assertSetupActive(setup.signal, setup.deadlineAt);
  const supplied = await suppliedReleaseArchive(root);

  if (supplied) return supplied;

  const before = new Set(await readdir(workspace));

  await runSetupCommand(
    root,
    setup,
    "pm",
    "pack",
    "--destination",
    workspace,
    "--ignore-scripts",
    "--quiet",
  );

  const [name] = (await readdir(workspace)).filter(
    (item) => item.endsWith(".tgz") && !before.has(item),
  );

  if (!name) throw new Error(`Packing ${root} produced no tarball`);

  return join(workspace, name).replaceAll("\\", "/");
}

async function waitForOutput(
  child: ReturnType<typeof Bun.spawn>,
  pattern: RegExp,
  admittedObservation?: AdmittedResidentProcess,
): Promise<string> {
  if (admittedObservation) {
    const guard = privateTestGuard;
    const result = await waitForGuardedPromise(
      admittedObservation.stdout.waitForPattern(pattern),
      guard,
      "The admitted child did not publish its readiness output before the private test deadline",
    );

    if (result.matched) return result.output;

    await waitForPromise(admittedObservation.exited, 5_000);

    throw new Error(
      `Admitted server exited before readiness output\n${result.output}\n${admittedObservation.stderr.partial()}`,
    );
  }

  const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();

  let output = "";

  try {
    while (true) {
      const chunk = await reader.read();

      if (chunk.done) {
        const [status, errors] = await Promise.all([
          child.exited,
          new Response(child.stderr as ReadableStream<Uint8Array>).text(),
        ]);

        throw new Error(`Installed server exited (${status})\n${output}\n${errors}`);
      }

      output += new TextDecoder().decode(chunk.value);

      if (pattern.test(output)) return output;
    }
  } finally {
    reader.releaseLock();
  }
}

async function waitForGuardedPromise<T>(
  promise: Promise<T>,
  guard: SetupGuard | undefined,
  timeoutMessage: string,
): Promise<T> {
  const activeGuard = guard;

  if (!activeGuard) return promise;

  const signal = activeGuard.signal;
  const deadlineAt = activeGuard.deadlineAt;

  assertSetupActive(signal, deadlineAt);

  const remaining = deadlineAt - Date.now();

  return new Promise<T>((resolvePromise, rejectPromise) => {
    let settled = false;
    const timeout = setTimeout(
      () => finish(() => rejectPromise(new Error(timeoutMessage))),
      remaining,
    );
    const onAbort = () =>
      finish(() =>
        rejectPromise(new Error("Admitted test operation was cancelled during cleanup")),
      );

    function finish(action: () => void): void {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
      action();
    }

    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => finish(() => resolvePromise(value)),
      (cause) => finish(() => rejectPromise(cause)),
    );
  });
}

function sha256(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

function hostParserJsonSubsetMatches(actual: unknown, expected: unknown): boolean {
  if (expected === null || typeof expected !== "object") return Object.is(actual, expected);

  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      expected.every((value, index) => hostParserJsonSubsetMatches(actual[index], value))
    );
  }

  if (!hostParserIsRecord(actual)) return false;

  return Object.entries(expected).every(
    ([key, value]) =>
      Object.prototype.hasOwnProperty.call(actual, key) &&
      hostParserJsonSubsetMatches(actual[key], value),
  );
}

function hostParserIsRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hostParserPosixRelative(root: string, path: string): string {
  return relative(root, path).split(sep).join("/");
}

async function findHostParserCommandJournal(
  admission: AdmittedConsumer,
  command: readonly string[],
  cwd: string,
  stdout: string,
  stderr: string,
): Promise<
  | {
      readonly fileName: string;
      readonly bytes: Uint8Array;
      readonly sha256: string;
      readonly record: {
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
      };
    }
  | undefined
> {
  const files = (await readdir(admission.evidenceDirectory)).filter((name) =>
    /^command-\d{3,}\.json$/.test(name),
  );
  const matches: {
    readonly fileName: string;
    readonly bytes: Uint8Array;
    readonly sha256: string;
    readonly record: {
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
    };
  }[] = [];

  for (const fileName of files) {
    const bytes = await readFile(join(admission.evidenceDirectory, fileName));
    const record = JSON.parse(new TextDecoder().decode(bytes)) as {
      readonly argv?: unknown;
      readonly cwd?: unknown;
      readonly pid?: unknown;
      readonly startedAt?: unknown;
      readonly endedAt?: unknown;
      readonly exitCode?: unknown;
      readonly signal?: unknown;
      readonly stdout?: unknown;
      readonly stderr?: unknown;
      readonly failure?: unknown;
    };

    if (
      !Array.isArray(record.argv) ||
      record.argv.some((item) => typeof item !== "string") ||
      JSON.stringify(record.argv) !== JSON.stringify(command) ||
      record.cwd !== cwd ||
      record.stdout !== stdout ||
      record.stderr !== stderr
    )
      continue;

    if (
      typeof record.startedAt !== "string" ||
      typeof record.endedAt !== "string" ||
      (record.pid !== null && typeof record.pid !== "number") ||
      (record.exitCode !== null && typeof record.exitCode !== "number") ||
      (record.signal !== null && typeof record.signal !== "string")
    )
      continue;

    matches.push({
      fileName,
      bytes,
      sha256: sha256(bytes),
      record: {
        argv: record.argv as string[],
        cwd: record.cwd,
        pid: record.pid as number | null,
        startedAt: record.startedAt,
        endedAt: record.endedAt,
        exitCode: record.exitCode as number | null,
        signal: record.signal as string | null,
        stdout: record.stdout as string,
        stderr: record.stderr as string,
        ...(typeof record.failure === "string" ? { failure: record.failure } : {}),
      },
    });
  }

  return matches.length === 1 ? matches[0] : undefined;
}

function conditionsFromExecArgv(arguments_: readonly string[]): string[] {
  const values: string[] = [];

  for (let index = 0; index < arguments_.length; index++) {
    const argument = arguments_[index] ?? "";

    if (argument.startsWith("--conditions=")) {
      values.push(argument.slice("--conditions=".length));
    } else if (argument === "--conditions" && typeof arguments_[index + 1] === "string") {
      values.push(arguments_[index + 1] as string);
      index++;
    }
  }

  return values.flatMap((value) => value.split(",").filter(Boolean));
}

async function verifyHostParserResolverConfiguration(input: {
  readonly observation: HostParserObservation;
  readonly executorKind: "node" | "bun";
  readonly admission: AdmittedConsumer;
  readonly command: readonly string[];
  readonly expectedAnchors: readonly {
    readonly role: string;
    readonly path: string;
    readonly classification: "observed" | "derived";
  }[];
}): Promise<Record<string, unknown>> {
  const gaps: string[] = [];
  const externalFiles: Record<string, unknown>[] = [];
  const configEffects: Record<string, unknown>[] = [];
  const configNames = ["package.json", "tsconfig.json", "jsconfig.json", "bunfig.toml"] as const;
  const neutralBunfigText = "preload = []\n[install]\nauto = 'disable'\n";
  const neutralBunfigBytes = new TextEncoder().encode(neutralBunfigText);
  const hasNeutralBunfigBytes = (bytes: Uint8Array): boolean =>
    bytes.byteLength === neutralBunfigBytes.byteLength &&
    bytes.every((byte, index) => byte === neutralBunfigBytes[index]);
  const decodeConfig = (bytes: Uint8Array): string =>
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const actual = input.observation.observed.resolverConfiguration;
  const child = input.observation.observed.child;
  const pathKey = (value: string): string => resolve(value);
  const requireThat = (condition: boolean, message: string): void => {
    if (!condition) gaps.push(message);
  };

  let nodeModulesRoot = resolve(input.admission.nodeModulesRoot);
  let scratchRoot = resolve(input.admission.scratchRoot);

  try {
    nodeModulesRoot = await realpath(nodeModulesRoot);
    scratchRoot = await realpath(scratchRoot);
  } catch (cause) {
    gaps.push("Resolver containment roots cannot be canonicalized: " + errorText(cause));
  }

  const expectedAnchors = new Map(input.expectedAnchors.map((anchor) => [anchor.role, anchor]));
  const actualAnchors = new Map(actual.anchors.map((anchor) => [anchor.role, anchor]));

  requireThat(
    expectedAnchors.size === input.expectedAnchors.length,
    "Expected resolver anchors contain duplicate roles",
  );
  requireThat(
    actualAnchors.size === actual.anchors.length,
    "Observed resolver anchors contain duplicate roles",
  );
  requireThat(actualAnchors.size === expectedAnchors.size, "Observed resolver anchor set differs");
  requireThat(
    actual.checkedToFilesystemRoot === true,
    "Resolver census does not cover the filesystem root",
  );
  const selectedBunConfig = actual.selectedBunConfig;
  const observedConfigArguments: {
    optionIndex: number;
    valueIndex: number;
    form: "separate" | "equals";
    argvValue: string;
    pathValue: string;
  }[] = [];

  for (let index = 0; index < child.execArgv.length; index++) {
    const argument = child.execArgv[index] ?? "";

    if (argument.startsWith("--config=")) {
      observedConfigArguments.push({
        optionIndex: index,
        valueIndex: index,
        form: "equals",
        argvValue: argument,
        pathValue: argument.slice("--config=".length),
      });
    } else if (argument === "--config" && typeof child.execArgv[index + 1] === "string") {
      observedConfigArguments.push({
        optionIndex: index,
        valueIndex: index + 1,
        form: "separate",
        argvValue: child.execArgv[index + 1] as string,
        pathValue: child.execArgv[index + 1] as string,
      });
    }
  }

  requireThat(
    JSON.stringify(selectedBunConfig.arguments) === JSON.stringify(observedConfigArguments),
    "Child selected-config argument observation differs from actual process.execArgv",
  );

  const launchedConfigArguments = input.command.filter(
    (argument) => argument.startsWith("--config=") || argument === "--config",
  );

  if (input.executorKind === "bun") {
    requireThat(
      launchedConfigArguments.length === 1,
      "Admitted Bun command does not have one exact --config selection",
    );
    requireThat(
      launchedConfigArguments[0] === "--config=" + input.admission.bunConfigPath,
      "Admitted Bun command does not select the descriptor's exact config path",
    );

    if (observedConfigArguments.length > 0) {
      requireThat(
        observedConfigArguments.length === 1,
        "Bun process.execArgv reports ambiguous config arguments",
      );
      requireThat(
        observedConfigArguments[0]?.pathValue === input.admission.bunConfigPath &&
          observedConfigArguments[0]?.argvValue ===
            child.execArgv[observedConfigArguments[0]?.valueIndex],
        "Bun process.execArgv does not select the admitted config path",
      );
      requireThat(
        selectedBunConfig.status === "explicit-unique",
        "Bun child config observation is not unique",
      );
      requireThat(
        selectedBunConfig.requestedPath === input.admission.bunConfigPath,
        "Bun child requested config path differs from admission",
      );
      requireThat(
        selectedBunConfig.neutralEffect === "selected-neutral",
        "Bun child config effect is not classified neutral",
      );
      requireThat(
        selectedBunConfig.exactNeutralBytes,
        "Bun child config bytes are not the exact admitted neutral content",
      );
      const canonicalConfigPath = await realpath(input.admission.bunConfigPath);

      requireThat(
        pathKey(selectedBunConfig.path ?? "") === pathKey(canonicalConfigPath),
        "Bun child config canonical path differs from admission",
      );
    } else {
      requireThat(
        selectedBunConfig.status === "no-explicit-config",
        "Bun child config observer reports a selection with no argv evidence",
      );
      requireThat(
        selectedBunConfig.neutralEffect === "not-selected",
        "Bun child config observer reports an active config without argv evidence",
      );
    }

    configEffects.push({
      path: input.admission.bunConfigPath,
      runtime: "bun",
      effect: "selected-by-admitted-command-journal",
      sha256: input.admission.bunConfigSha256,
      childExecArgvExposedSelection: observedConfigArguments.length > 0,
    });
  } else {
    requireThat(
      launchedConfigArguments.length === 0,
      "Node command unexpectedly passes a Bun config",
    );
    requireThat(
      observedConfigArguments.length === 0,
      "Node child unexpectedly reports a Bun config flag",
    );
    requireThat(
      selectedBunConfig.status === "no-explicit-config",
      "Node receipt reports an explicit Bun config",
    );
    requireThat(
      selectedBunConfig.neutralEffect === "not-selected",
      "Node receipt does not classify Bun config as inactive",
    );
  }

  requireThat(
    JSON.stringify([...actual.checkedConfigNames]) === JSON.stringify(configNames),
    "Resolver census config-name set differs",
  );

  const expectedDirectoryRoles = new Map<string, { path: string; roles: Set<string> }>();
  const addDirectoryChain = (anchorPath: string, role: string): void => {
    let directory = dirname(resolve(anchorPath));

    while (true) {
      const key = pathKey(directory);
      const row = expectedDirectoryRoles.get(key) ?? { path: directory, roles: new Set<string>() };

      row.roles.add(role);
      expectedDirectoryRoles.set(key, row);
      const parent = dirname(directory);

      if (parent === directory) break;
      directory = parent;
    }
  };

  for (const expected of input.expectedAnchors) {
    const observed = actualAnchors.get(expected.role);

    requireThat(observed !== undefined, "Resolver anchor is missing: " + expected.role);

    if (observed) {
      requireThat(
        pathKey(observed.path) === pathKey(expected.path),
        "Resolver anchor path differs: " + expected.role,
      );
      requireThat(
        observed.classification === expected.classification,
        "Resolver anchor classification differs: " + expected.role,
      );
    }

    const allowedRoot = expected.role === "fixture" ? scratchRoot : nodeModulesRoot;

    if (!isAbsolute(expected.path) || !isWithinDirectory(allowedRoot, resolve(expected.path))) {
      gaps.push("Resolver anchor path is outside its independently derived root: " + expected.role);
      continue;
    }

    let canonicalAnchor: string;

    try {
      canonicalAnchor = await realpath(expected.path);
    } catch (cause) {
      gaps.push(
        "Resolver anchor cannot be canonicalized: " + expected.role + ": " + errorText(cause),
      );
      continue;
    }

    if (!isWithinDirectory(allowedRoot, canonicalAnchor)) {
      gaps.push(
        "Resolver anchor resolves outside its independently derived root: " + expected.role,
      );
      continue;
    }

    addDirectoryChain(expected.path, expected.role);
    addDirectoryChain(canonicalAnchor, expected.role);
  }

  const actualDirectories = new Map(
    actual.directories.map((directory) => [pathKey(directory.path), directory]),
  );

  requireThat(
    actualDirectories.size === actual.directories.length,
    "Resolver directory receipt contains duplicate paths",
  );
  requireThat(
    actualDirectories.size === expectedDirectoryRoles.size,
    "Resolver directory census is incomplete or has extra directories",
  );

  let inventory: {
    readonly entries: readonly {
      readonly path: string;
      readonly kind: string;
      readonly bytes?: number;
      readonly sha256?: string;
    }[];
  } = { entries: [] };

  try {
    const bytes = await readFile(
      join(input.admission.evidenceDirectory, "node-modules-inventory.json"),
    );

    inventory = JSON.parse(new TextDecoder().decode(bytes)) as typeof inventory;
  } catch (cause) {
    gaps.push("Resolver config inventory cannot be read: " + errorText(cause));
  }

  const recordConfigIdentity = async (
    lexicalPath: string,
    canonicalPath: string,
    kind: string,
    bytes: Uint8Array,
  ): Promise<void> => {
    const digest = sha256(bytes);

    if (isWithinDirectory(nodeModulesRoot, canonicalPath)) {
      const relativePath = hostParserPosixRelative(nodeModulesRoot, canonicalPath);
      const entry = inventory.entries.find((row) => row.path === relativePath);

      requireThat(
        entry?.kind === "file",
        "Resolver config is missing from the admitted inventory: " + relativePath,
      );
      requireThat(
        entry?.bytes === bytes.byteLength,
        "Resolver config byte count differs from the admitted inventory: " + relativePath,
      );
      requireThat(
        entry?.sha256 === digest,
        "Resolver config digest differs from the admitted inventory: " + relativePath,
      );
    } else {
      externalFiles.push({
        lexicalPath,
        canonicalPath,
        kind,
        bytes: bytes.byteLength,
        sha256: digest,
        inventoryMembership: "outside-admitted-node-modules",
      });
    }
  };

  const relevantSpecifiers = [
    "@hesperia/hosting",
    "@hesperia/hosting/express/node",
    "@hesperia/hosting/node",
    "express",
    "oxc-parser",
  ];

  const matchesAlias = (pattern: string, specifier: string): boolean => {
    const wildcard = pattern.indexOf("*");

    if (wildcard < 0) return pattern === specifier;
    if (pattern.indexOf("*", wildcard + 1) >= 0) return true;
    return (
      specifier.startsWith(pattern.slice(0, wildcard)) &&
      specifier.endsWith(pattern.slice(wildcard + 1))
    );
  };

  const relevantConfigFields = (
    parsed: Record<string, unknown>,
    kind: string,
  ): Record<string, unknown> => {
    if (kind === "package.json") {
      const fields: Record<string, unknown> = {};

      for (const key of [
        "name",
        "version",
        "type",
        "main",
        "module",
        "exports",
        "imports",
        "conditions",
        "browser",
      ])
        if (Object.prototype.hasOwnProperty.call(parsed, key)) fields[key] = parsed[key];

      return fields;
    }

    const compiler = hostParserIsRecord(parsed.compilerOptions) ? parsed.compilerOptions : {};

    return {
      extends: parsed.extends ?? null,
      compilerOptions: {
        baseUrl: compiler.baseUrl ?? null,
        paths: compiler.paths ?? null,
        customConditions: compiler.customConditions ?? null,
        moduleResolution: compiler.moduleResolution ?? null,
      },
    };
  };

  const reviewCompilerConditions = (parsed: Record<string, unknown>, configPath: string): void => {
    if (parsed.compilerOptions !== undefined && !hostParserIsRecord(parsed.compilerOptions)) {
      gaps.push("Bun compilerOptions has an unsupported shape at " + configPath);
      return;
    }

    const compiler = hostParserIsRecord(parsed.compilerOptions) ? parsed.compilerOptions : {};

    if (compiler.moduleResolution !== undefined) {
      configEffects.push({
        path: configPath,
        runtime: "bun",
        effect: "module-resolution-observed",
        value: compiler.moduleResolution,
      });

      if (typeof compiler.moduleResolution !== "string")
        gaps.push("Bun moduleResolution has an unsupported shape at " + configPath);
      else gaps.push("Bun moduleResolution effect is unresolved at " + configPath);
    }

    if (compiler.customConditions !== undefined) {
      if (
        !Array.isArray(compiler.customConditions) ||
        compiler.customConditions.some((value) => typeof value !== "string")
      ) {
        gaps.push("Bun customConditions has an unsupported shape at " + configPath);
      } else if (compiler.customConditions.length > 0) {
        configEffects.push({
          path: configPath,
          runtime: "bun",
          effect: "custom-conditions-observed",
          values: compiler.customConditions,
        });
        gaps.push("Bun customConditions effect is unresolved at " + configPath);
      }
    }
  };

  const checkBunConfig = async (
    configPath: string,
    configRow: HostParserResolverConfigFile,
    parsed: Record<string, unknown>,
    chain: readonly HostParserResolverConfigFile["extendsChain"]["entries"][number][],
    seen: Set<string>,
  ): Promise<void> => {
    const compiler = hostParserIsRecord(parsed.compilerOptions) ? parsed.compilerOptions : {};
    const rawPaths = compiler.paths;

    if (rawPaths !== undefined && !hostParserIsRecord(rawPaths))
      gaps.push("Bun tsconfig paths value has an unsupported shape at " + configPath);

    const pathAliases = hostParserIsRecord(rawPaths) ? Object.keys(rawPaths) : [];

    for (const alias of pathAliases)
      if (relevantSpecifiers.some((specifier) => matchesAlias(alias, specifier)))
        gaps.push(
          "Bun tsconfig alias may affect the admitted parser or Host graph at " +
            configPath +
            ": " +
            alias,
        );

    if (
      compiler.baseUrl !== undefined &&
      compiler.baseUrl !== null &&
      typeof compiler.baseUrl !== "string"
    )
      gaps.push("Bun tsconfig baseUrl has an unsupported shape at " + configPath);

    if (typeof compiler.baseUrl === "string") {
      gaps.push(
        "Bun baseUrl may affect bare package lookup; effect remains unresolved at " + configPath,
      );
      configEffects.push({
        path: configPath,
        runtime: "bun",
        effect: "unresolved-baseUrl",
        baseUrl: compiler.baseUrl,
      });
    }

    reviewCompilerConditions(parsed, configPath);

    const extendsValue = parsed.extends;

    if (extendsValue === undefined) {
      requireThat(
        configRow.extendsChain.status === "none" && configRow.extendsChain.entries.length === 0,
        "Bun config extends receipt differs from its bytes at " + configPath,
      );
      return;
    }

    if (typeof extendsValue !== "string" || configRow.extendsChain.status !== "resolved") {
      gaps.push("Bun config extends path is unresolved at " + configPath);
      return;
    }

    let currentPath = configPath;
    let current = parsed;

    for (let index = 0; index < chain.length; index++) {
      const entry = chain[index];

      if (!entry) {
        gaps.push("Bun config extends chain entry is missing at index " + index);
        return;
      }

      const literal = current.extends;

      if (typeof literal !== "string" || literal !== entry.literal) {
        gaps.push("Bun config extends chain literal differs at " + currentPath);
        return;
      }

      if (!literal.startsWith(".") || !literal.toLowerCase().endsWith(".json")) {
        gaps.push(
          "Bun config extends target is outside the independently supported relative JSON form: " +
            currentPath +
            " -> " +
            literal,
        );
        return;
      }

      const lexicalNext = resolve(dirname(currentPath), literal);
      let canonicalNext: string;
      let nextBytes: Uint8Array;

      try {
        canonicalNext = await realpath(lexicalNext);
        nextBytes = await readFile(canonicalNext);
      } catch (cause) {
        gaps.push(
          "Bun config extends target cannot be read from its literal: " +
            lexicalNext +
            ": " +
            errorText(cause),
        );
        return;
      }

      if (seen.has(pathKey(canonicalNext))) {
        gaps.push("Bun config extends chain contains a cycle: " + canonicalNext);
        return;
      }

      seen.add(pathKey(canonicalNext));
      requireThat(
        pathKey(entry.path ?? "") === pathKey(canonicalNext),
        "Bun config extends target path differs from its literal: " + lexicalNext,
      );
      requireThat(
        entry.bytes === nextBytes.byteLength,
        "Bun config extends byte count differs: " + canonicalNext,
      );
      requireThat(
        entry.sha256?.toLowerCase() === sha256(nextBytes).toLowerCase(),
        "Bun config extends hash differs: " + canonicalNext,
      );
      requireThat(
        entry.classification === "relative",
        "Bun config extends classification differs: " + canonicalNext,
      );
      requireThat(
        entry.parseStatus === "parsed-json",
        "Bun config extends parse status differs: " + canonicalNext,
      );
      await recordConfigIdentity(lexicalNext, canonicalNext, "extends", nextBytes);
      let nextParsed: Record<string, unknown>;

      try {
        const value: unknown = JSON.parse(decodeConfig(nextBytes).replace(/^\uFEFF/, ""));

        if (!hostParserIsRecord(value)) throw new TypeError("Expected a JSON object");
        nextParsed = value;
      } catch (cause) {
        gaps.push(
          "Bun config extends target is not strict JSON: " +
            canonicalNext +
            ": " +
            errorText(cause),
        );
        return;
      }

      requireThat(
        isDeepStrictEqual(relevantConfigFields(nextParsed, "tsconfig.json"), entry.relevantFields),
        "Bun extended config fields do not match their actual bytes: " + canonicalNext,
      );
      reviewCompilerConditions(nextParsed, canonicalNext);
      const extendedCompiler = hostParserIsRecord(nextParsed.compilerOptions)
        ? nextParsed.compilerOptions
        : {};

      if (
        extendedCompiler.baseUrl !== undefined &&
        extendedCompiler.baseUrl !== null &&
        typeof extendedCompiler.baseUrl !== "string"
      )
        gaps.push("Bun extended config baseUrl has an unsupported shape at " + canonicalNext);

      if (typeof extendedCompiler.baseUrl === "string")
        gaps.push(
          "Bun baseUrl in an extended config may affect bare package lookup; effect remains unresolved at " +
            canonicalNext,
        );

      const extendedPaths = extendedCompiler.paths;

      if (extendedPaths !== undefined && !hostParserIsRecord(extendedPaths))
        gaps.push("Bun extended config paths value has an unsupported shape at " + canonicalNext);

      if (hostParserIsRecord(extendedPaths)) {
        for (const alias of Object.keys(extendedPaths))
          if (relevantSpecifiers.some((specifier) => matchesAlias(alias, specifier)))
            gaps.push(
              "Bun extended config alias may affect the admitted parser or Host graph at " +
                canonicalNext +
                ": " +
                alias,
            );
      }

      currentPath = canonicalNext;
      current = nextParsed;
    }

    if (current.extends !== undefined)
      gaps.push(
        "Bun config extends receipt stops before the actual chain ends or has an unsupported form at " +
          currentPath,
      );

    if (chain.length === 0)
      gaps.push("Bun config reports no independently verifiable extends target at " + configPath);
  };

  try {
    for (const expected of input.expectedAnchors) {
      const observed = actualAnchors.get(expected.role);

      if (observed)
        requireThat(
          pathKey(observed.path) === pathKey(expected.path),
          "Resolver anchor was changed after derivation: " + expected.role,
        );
    }

    for (const [directoryKey, expected] of expectedDirectoryRoles) {
      const observed = actualDirectories.get(directoryKey);

      if (!observed) {
        gaps.push("Resolver census omits independently derived directory " + expected.path);
        continue;
      }

      requireThat(
        pathKey(observed.path) === pathKey(expected.path),
        "Resolver directory path differs: " + expected.path,
      );
      const observedRoles = new Set(observed.anchorRoles);

      requireThat(
        observedRoles.size === expected.roles.size &&
          [...expected.roles].every((role) => observedRoles.has(role)),
        "Resolver directory anchor-role set differs: " + expected.path,
      );

      const presentNames = observed.present.map((row) => row.kind);
      const absentNames = [...observed.absent];

      requireThat(
        new Set(presentNames).size === presentNames.length,
        "Resolver directory repeats a present config name: " + expected.path,
      );
      requireThat(
        new Set(absentNames).size === absentNames.length,
        "Resolver directory repeats an absent config name: " + expected.path,
      );
      requireThat(
        configNames.every((name) => presentNames.includes(name) !== absentNames.includes(name)),
        "Resolver directory does not classify each selected config name once: " + expected.path,
      );

      for (const kind of configNames) {
        const lexicalFilePath = join(expected.path, kind);
        const row = observed.present.find((candidate) => candidate.kind === kind);
        let info;

        try {
          info = await lstat(lexicalFilePath);
        } catch (cause) {
          if (isMissingPath(cause)) {
            requireThat(
              row === undefined && absentNames.includes(kind),
              "Resolver census misreports absent config: " + lexicalFilePath,
            );
            continue;
          }

          gaps.push(
            "Resolver config path cannot be inspected: " +
              lexicalFilePath +
              ": " +
              errorText(cause),
          );
          continue;
        }

        requireThat(
          row !== undefined && !absentNames.includes(kind),
          "Resolver census omits present config: " + lexicalFilePath,
        );
        if (!row) continue;

        if (!info.isFile() && !info.isSymbolicLink()) {
          gaps.push("Resolver config is not a regular file: " + lexicalFilePath);
          continue;
        }

        let canonicalFilePath: string;
        let bytes: Uint8Array;

        try {
          canonicalFilePath = await realpath(lexicalFilePath);
          bytes = await readFile(canonicalFilePath);
        } catch (cause) {
          gaps.push(
            "Resolver config cannot be independently read: " +
              lexicalFilePath +
              ": " +
              errorText(cause),
          );
          continue;
        }

        requireThat(
          pathKey(row.path) === pathKey(canonicalFilePath),
          "Resolver config canonical path differs: " + lexicalFilePath,
        );
        requireThat(
          row.bytes === bytes.byteLength,
          "Resolver config byte count differs: " + lexicalFilePath,
        );
        requireThat(
          row.sha256?.toLowerCase() === sha256(bytes).toLowerCase(),
          "Resolver config digest differs: " + lexicalFilePath,
        );
        await recordConfigIdentity(lexicalFilePath, canonicalFilePath, kind, bytes);

        const expectedNodeEffect =
          kind === "package.json" ? "applies-to-package-resolution" : "not-applied-to-node-esm";
        const expectedBunEffect =
          kind === "package.json"
            ? "applies-to-package-resolution"
            : kind === "bunfig.toml"
              ? "bun-config-raw-hash-and-relevant-lines"
              : "checked-for-bun-path-aliases-and-baseUrl";

        requireThat(
          row.effect.node === expectedNodeEffect,
          "Resolver config Node applicability differs: " + lexicalFilePath,
        );
        requireThat(
          row.effect.bun === expectedBunEffect,
          "Resolver config Bun applicability differs: " + lexicalFilePath,
        );

        if (kind === "package.json") {
          let parsed: Record<string, unknown>;

          try {
            const value: unknown = JSON.parse(decodeConfig(bytes).replace(/^\uFEFF/, ""));

            if (!hostParserIsRecord(value)) throw new TypeError("Expected a JSON object");
            parsed = value;
          } catch (cause) {
            gaps.push(
              "Resolver package manifest is not strict JSON: " +
                lexicalFilePath +
                ": " +
                errorText(cause),
            );
            continue;
          }

          requireThat(
            row.parseStatus === "parsed-json",
            "Resolver package parse status differs: " + lexicalFilePath,
          );
          requireThat(
            isDeepStrictEqual(relevantConfigFields(parsed, kind), row.relevantFields),
            "Resolver package fields differ from actual manifest bytes: " + lexicalFilePath,
          );
          configEffects.push({
            path: canonicalFilePath,
            runtime: input.executorKind,
            effect: "package-resolution-input-recorded",
            sha256: sha256(bytes),
          });
        } else if (kind === "tsconfig.json" || kind === "jsconfig.json") {
          if (input.executorKind === "node") {
            requireThat(
              row.effect.node === "not-applied-to-node-esm",
              "Node tsconfig effect is not classified as unused",
            );
            requireThat(
              row.parseStatus === "not-applicable",
              "Node config parse status differs: " + canonicalFilePath,
            );
            requireThat(
              isDeepStrictEqual(row.relevantFields, { resolverEffect: "not-applied-to-node-esm" }),
              "Node config fields differ: " + canonicalFilePath,
            );
            requireThat(
              row.extendsChain.status === "not-applicable" && row.extendsChain.entries.length === 0,
              "Node config extends classification differs: " + canonicalFilePath,
            );
            configEffects.push({
              path: canonicalFilePath,
              runtime: "node",
              effect: "not-applied-to-node-esm",
              sha256: sha256(bytes),
            });
          } else {
            if (row.parseStatus !== "parsed-json") {
              gaps.push(
                "Bun config alias effect is unresolved for this config file: " + canonicalFilePath,
              );
              configEffects.push({
                path: canonicalFilePath,
                runtime: "bun",
                effect: "unresolved-config-format",
                sha256: sha256(bytes),
              });
              continue;
            }

            let parsed: Record<string, unknown>;

            try {
              const value: unknown = JSON.parse(decodeConfig(bytes).replace(/^\uFEFF/, ""));

              if (!hostParserIsRecord(value)) throw new TypeError("Expected a JSON object");
              parsed = value;
            } catch (cause) {
              gaps.push(
                "Bun config cannot be parsed for resolver effects: " +
                  canonicalFilePath +
                  ": " +
                  errorText(cause),
              );
              continue;
            }

            requireThat(
              isDeepStrictEqual(relevantConfigFields(parsed, kind), row.relevantFields),
              "Bun resolver config fields differ from actual bytes: " + canonicalFilePath,
            );
            const seen = new Set<string>([pathKey(canonicalFilePath)]);

            await checkBunConfig(canonicalFilePath, row, parsed, row.extendsChain.entries, seen);
            configEffects.push({
              path: canonicalFilePath,
              runtime: "bun",
              effect: "path-resolution-fields-reviewed",
              sha256: sha256(bytes),
            });
          }
        } else if (kind === "bunfig.toml") {
          const resolverRelevantLines = decodeConfig(bytes)
            .split(/\r?\n/)
            .map((line) => (line.split("#", 1)[0] ?? "").trim())
            .filter((line) => /conditions|preload|loader|external|paths/i.test(line));
          const preloadLines = resolverRelevantLines.filter((line) => /^preload\s*=/i.test(line));
          const preloadState =
            preloadLines.length === 0
              ? "absent"
              : preloadLines.length === 1 && /^preload\s*=\s*\[\s*\]$/i.test(preloadLines[0] ?? "")
                ? "empty-array"
                : "nonempty-or-unknown";
          const resolverDirectiveNames = ["conditions", "loader", "external", "paths"].filter(
            (name) =>
              resolverRelevantLines.some((line) =>
                new RegExp("\\b" + name + "\\b", "i").test(line),
              ),
          );

          requireThat(
            row.parseStatus === "observed-relevant-lines",
            "Bunfig parse status differs: " + canonicalFilePath,
          );
          requireThat(
            isDeepStrictEqual(row.relevantFields, { preloadState, resolverDirectiveNames }),
            "Bunfig resolver-relevant fields differ from actual bytes: " + canonicalFilePath,
          );
          requireThat(
            row.exactNeutralBytes === hasNeutralBunfigBytes(bytes),
            "Bunfig neutral-byte observation differs: " + canonicalFilePath,
          );

          if (input.executorKind === "node") {
            configEffects.push({
              path: canonicalFilePath,
              runtime: "node",
              effect: "not-applied-to-node",
              sha256: sha256(bytes),
            });
          } else if (pathKey(canonicalFilePath) === pathKey(input.admission.bunConfigPath)) {
            const configHash = sha256(bytes).toLowerCase();

            requireThat(
              configHash === input.admission.bunConfigSha256.toLowerCase(),
              "Selected Bun config differs from admitted config identity",
            );
            requireThat(
              selectedBunConfig.bytes === bytes.byteLength,
              "Selected Bun config byte count differs from child observation",
            );
            requireThat(
              selectedBunConfig.sha256?.toLowerCase() === configHash,
              "Selected Bun config hash differs from child observation",
            );
            requireThat(
              input.command.includes("--config=" + input.admission.bunConfigPath),
              "Bun command does not select the exact admitted config",
            );
            requireThat(
              hasNeutralBunfigBytes(bytes) &&
                JSON.stringify(resolverRelevantLines) === JSON.stringify(["preload = []"]),
              "Selected Bun config differs from the exact admitted neutral config content",
            );
            configEffects.push({
              path: canonicalFilePath,
              runtime: "bun",
              effect: "selected-explicit-neutral-config",
              sha256: configHash,
              resolverRelevantLines,
            });
          } else {
            requireThat(
              input.command.includes("--config=" + input.admission.bunConfigPath),
              "Bun command does not select its explicit config",
            );
            configEffects.push({
              path: canonicalFilePath,
              runtime: "bun",
              effect: "not-selected-by-explicit-config",
              sha256: sha256(bytes),
            });
          }
        }
      }
    }

    if (input.executorKind === "bun") {
      requireThat(
        input.command.includes("--config=" + input.admission.bunConfigPath),
        "Bun command omits exact admitted config path",
      );
      const configBytes = await readFile(input.admission.bunConfigPath);

      requireThat(
        sha256(configBytes).toLowerCase() === input.admission.bunConfigSha256.toLowerCase(),
        "Admitted Bun config bytes changed",
      );
      requireThat(
        hasNeutralBunfigBytes(configBytes),
        "Admitted Bun config does not equal the exact pinned neutral bytes",
      );
    }
  } catch (cause) {
    gaps.push("Resolver config validation failed: " + errorText(cause));
  }

  return {
    status: gaps.length === 0 ? "complete" : "partial",
    gaps,
    anchors: input.expectedAnchors,
    directories: actual.directories,
    configEffects,
    externalFiles,
  };
}

function expectedOxcNativeInventoryPackages(
  platform: string,
  architecture: string,
  shlibSuffix: string | null,
  nodeTargetType: string | null,
): readonly string[] {
  if (platform === "win32" && architecture === "x64")
    return [
      shlibSuffix === "dll.a" || nodeTargetType === "shared_library"
        ? "@oxc-parser/binding-win32-x64-gnu"
        : "@oxc-parser/binding-win32-x64-msvc",
    ];

  if (platform === "win32" && architecture === "ia32")
    return ["@oxc-parser/binding-win32-ia32-msvc"];

  if (platform === "win32" && architecture === "arm64")
    return ["@oxc-parser/binding-win32-arm64-msvc"];

  if (platform === "darwin" && architecture === "x64")
    return ["@oxc-parser/binding-darwin-universal", "@oxc-parser/binding-darwin-x64"];

  if (platform === "darwin" && architecture === "arm64")
    return ["@oxc-parser/binding-darwin-universal", "@oxc-parser/binding-darwin-arm64"];

  if (platform === "linux" && architecture === "x64")
    return ["@oxc-parser/binding-linux-x64-gnu", "@oxc-parser/binding-linux-x64-musl"];

  if (platform === "linux" && architecture === "arm64")
    return ["@oxc-parser/binding-linux-arm64-gnu", "@oxc-parser/binding-linux-arm64-musl"];

  if (platform === "linux" && architecture === "arm")
    return ["@oxc-parser/binding-linux-arm-gnueabihf", "@oxc-parser/binding-linux-arm-musleabihf"];

  if (platform === "linux" && architecture === "ppc64")
    return ["@oxc-parser/binding-linux-ppc64-gnu"];

  if (platform === "linux" && architecture === "riscv64")
    return ["@oxc-parser/binding-linux-riscv64-gnu", "@oxc-parser/binding-linux-riscv64-musl"];

  if (platform === "linux" && architecture === "s390x")
    return ["@oxc-parser/binding-linux-s390x-gnu"];

  if (platform === "android" && architecture === "arm64")
    return ["@oxc-parser/binding-android-arm64"];

  if (platform === "android" && architecture === "arm")
    return ["@oxc-parser/binding-android-arm-eabi"];

  if (platform === "freebsd" && architecture === "x64") return ["@oxc-parser/binding-freebsd-x64"];

  if (platform === "openharmony" && architecture === "arm64")
    return ["@oxc-parser/binding-openharmony-arm64"];

  return [];
}

async function recordInstalledHostParserObservation(input: {
  readonly observation: HostParserObservation | undefined;
  readonly executorCase: InstalledHostExecutorCase;
  readonly executor: InstalledHostExecutorObservation;
  readonly packageResolution: InstalledHostPackageResolution;
  readonly mode: HostParserObservationMode;
  readonly command: readonly string[];
  readonly cwd: string;
  readonly application: string;
  readonly buildDirectory: string;
  readonly stdout: string;
  readonly stderr: string;
  readonly evidencePrefix: string;
  readonly admission: AdmittedConsumer | undefined;
}): Promise<"unadmitted-local-smoke" | "admitted-composite"> {
  const admission = input.admission;

  if (!admission) return "unadmitted-local-smoke";

  const gaps: string[] = [];
  let commandJournal: Awaited<ReturnType<typeof findHostParserCommandJournal>>;
  let executorPinEvidence: {
    readonly caseId: InstalledHostExecutorCaseId;
    readonly path: string;
    readonly version: string;
    readonly sha256: string;
  } | null = null;
  let resolverAnchorInputs: readonly {
    readonly role: string;
    readonly path: string;
    readonly classification: "observed" | "derived";
  }[] = [];
  let installedInventoryBytes = new Uint8Array();
  let inventoryFileSha256: string | null = null;
  let inventory: {
    readonly entries: readonly {
      readonly path: string;
      readonly kind: string;
      readonly bytes?: number;
      readonly sha256?: string;
    }[];
    readonly packages: readonly {
      readonly path: string;
      readonly name: string;
      readonly version: string;
      readonly manifestSha256: string;
    }[];
  } = { entries: [], packages: [] };
  let nodeModulesRoot = resolve(admission.nodeModulesRoot);

  const requireThat = (condition: boolean, message: string): void => {
    if (!condition) gaps.push(message);
  };

  const pathKey = (value: string): string => resolve(value);

  try {
    installedInventoryBytes = await readFile(
      join(admission.evidenceDirectory, "node-modules-inventory.json"),
    );
    inventoryFileSha256 = sha256(installedInventoryBytes);
    inventory = JSON.parse(new TextDecoder().decode(installedInventoryBytes)) as typeof inventory;
    const canonicalInventorySha256 = sha256(
      new TextEncoder().encode(
        JSON.stringify({ entries: inventory.entries, packages: inventory.packages }),
      ),
    );

    requireThat(
      canonicalInventorySha256 === admission.descriptor.nodeModules.inventorySha256.toLowerCase(),
      "The retained node_modules inventory does not match the admitted descriptor",
    );
    nodeModulesRoot = await realpath(admission.nodeModulesRoot);
  } catch (cause) {
    gaps.push("Admitted installed-tree inventory could not be verified: " + errorText(cause));
  }

  const verifyInstalledFile = async (
    candidatePath: string,
    label: string,
    expectedBytes?: number,
    expectedSha256?: string,
  ): Promise<
    { readonly path: string; readonly relativePath: string; readonly bytes: Uint8Array } | undefined
  > => {
    if (!isAbsolute(candidatePath) || !isWithinDirectory(nodeModulesRoot, resolve(candidatePath))) {
      gaps.push(label + " path is not an absolute installed-tree path");
      return undefined;
    }

    let canonicalPath: string;

    try {
      canonicalPath = await realpath(candidatePath);
    } catch (cause) {
      gaps.push(label + " path is unavailable: " + errorText(cause));
      return undefined;
    }

    if (!isWithinDirectory(nodeModulesRoot, canonicalPath)) {
      gaps.push(label + " path is outside the admitted node_modules root");
      return undefined;
    }

    let info;

    try {
      info = await stat(canonicalPath);
    } catch (cause) {
      gaps.push(label + " path cannot be stated: " + errorText(cause));
      return undefined;
    }

    if (!info.isFile()) {
      gaps.push(label + " path is not a regular file");
      return undefined;
    }

    let bytes: Uint8Array;

    try {
      bytes = await readFile(canonicalPath);
    } catch (cause) {
      gaps.push(label + " bytes cannot be read: " + errorText(cause));
      return undefined;
    }

    const actualSha256 = sha256(bytes);
    const relativePath = hostParserPosixRelative(nodeModulesRoot, canonicalPath);
    const row = inventory.entries.find((entry) => entry.path === relativePath);

    requireThat(row?.kind === "file", label + " path is missing from the admitted inventory");
    requireThat(
      row?.bytes === bytes.byteLength,
      label + " byte count differs from the admitted inventory",
    );
    requireThat(
      row?.sha256 === actualSha256,
      label + " digest differs from the admitted inventory",
    );

    if (expectedBytes !== undefined)
      requireThat(
        bytes.byteLength === expectedBytes,
        label + " byte count differs from the child observation",
      );

    if (expectedSha256 !== undefined)
      requireThat(
        actualSha256 === expectedSha256.toLowerCase(),
        label + " digest differs from the child observation",
      );

    return { path: canonicalPath, relativePath, bytes };
  };

  const verifyPackageIdentity = async (
    identity: HostParserPackageIdentity,
    expectedRoot: string,
    expectedName: string,
    label: string,
  ): Promise<{ readonly root: string; readonly manifest: Record<string, unknown> } | undefined> => {
    let canonicalRoot: string;

    try {
      canonicalRoot = await realpath(expectedRoot);
    } catch (cause) {
      gaps.push(label + " package root is unavailable: " + errorText(cause));
      return undefined;
    }

    if (!isWithinDirectory(nodeModulesRoot, canonicalRoot)) {
      gaps.push(label + " package root is outside admitted node_modules");
      return undefined;
    }

    requireThat(
      pathKey(identity.rootPath) === pathKey(canonicalRoot),
      label + " package root differs from the independently derived root",
    );
    const manifestPath = join(canonicalRoot, "package.json");

    requireThat(
      pathKey(identity.manifestPath) === pathKey(manifestPath),
      label + " manifest path differs from its package root",
    );

    const manifestFile = await verifyInstalledFile(
      manifestPath,
      label + " manifest",
      identity.manifestBytes,
      identity.manifestSha256,
    );

    if (!manifestFile) return undefined;

    let manifest: Record<string, unknown>;

    try {
      manifest = JSON.parse(new TextDecoder().decode(manifestFile.bytes)) as Record<
        string,
        unknown
      >;
    } catch (cause) {
      gaps.push(label + " manifest is not valid JSON: " + errorText(cause));
      return undefined;
    }

    requireThat(manifest.name === expectedName, label + " manifest package name differs");
    requireThat(
      manifest.name === identity.manifestName,
      label + " observed package name differs from manifest bytes",
    );
    requireThat(
      manifest.version === identity.manifestVersion,
      label + " observed package version differs from manifest bytes",
    );
    requireThat(
      hostParserJsonSubsetMatches(manifest, identity.relevantFields),
      label + " relevant manifest fields differ from the actual manifest bytes",
    );

    const relativeRoot = hostParserPosixRelative(nodeModulesRoot, canonicalRoot);
    const packageRow = inventory.packages.find((row) => row.path === relativeRoot);

    requireThat(
      packageRow?.name === expectedName,
      label + " package pin is missing from the admitted inventory",
    );
    requireThat(
      packageRow?.version === identity.manifestVersion,
      label + " package pin version differs",
    );
    requireThat(
      packageRow?.manifestSha256 === identity.manifestSha256.toLowerCase(),
      label + " package manifest pin digest differs",
    );

    return { root: canonicalRoot, manifest };
  };

  const findInstalledPackageRoot = async (
    entryPath: string,
    expectedName: string,
    label: string,
  ): Promise<string | undefined> => {
    if (!isAbsolute(entryPath) || !isWithinDirectory(nodeModulesRoot, resolve(entryPath))) {
      gaps.push(label + " entry is not an absolute admitted package path");
      return undefined;
    }

    let canonicalEntry: string;

    try {
      canonicalEntry = await realpath(entryPath);
    } catch (cause) {
      gaps.push(label + " entry is unavailable: " + errorText(cause));
      return undefined;
    }

    if (!isWithinDirectory(nodeModulesRoot, canonicalEntry)) {
      gaps.push(label + " entry is outside the admitted node_modules root");
      return undefined;
    }

    let directory = dirname(canonicalEntry);

    while (isWithinDirectory(nodeModulesRoot, directory)) {
      const manifestPath = join(directory, "package.json");

      try {
        const bytes = await readFile(manifestPath);
        const manifest = JSON.parse(new TextDecoder().decode(bytes)) as { readonly name?: unknown };

        if (manifest.name === expectedName) return directory;
      } catch (cause) {
        if (!isMissingPath(cause)) {
          gaps.push(label + " package ancestry cannot be read: " + errorText(cause));
          return undefined;
        }
      }

      const parent = dirname(directory);

      if (parent === directory) break;
      directory = parent;
    }

    gaps.push(label + " package root could not be reconstructed from its installed entry");
    return undefined;
  };

  const findNearestPackageCandidate = async (
    issuerPath: string,
    packageName: string,
    candidates: readonly HostParserEntryCandidate[],
    label: string,
    nearestDisposition = "selected",
  ): Promise<
    | { readonly root: string; readonly manifest: Record<string, unknown>; readonly rank: number }
    | undefined
  > => {
    if (!/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(packageName)) {
      gaps.push(label + " package specifier is outside the admitted package-name form");
      return undefined;
    }

    if (!isAbsolute(issuerPath) || !isWithinDirectory(nodeModulesRoot, resolve(issuerPath))) {
      gaps.push(label + " issuer path is outside the admitted tree");
      return undefined;
    }

    let issuer: string;

    try {
      issuer = await realpath(issuerPath);
    } catch (cause) {
      gaps.push(label + " issuer path is unavailable: " + errorText(cause));
      return undefined;
    }

    if (!isWithinDirectory(nodeModulesRoot, issuer)) {
      gaps.push(label + " issuer path is outside admitted node_modules");
      return undefined;
    }

    const expectedSearchPaths: { readonly rank: number; readonly path: string }[] = [];
    let directory = dirname(issuer);
    let rank = 0;

    while (true) {
      const segment = basename(directory);
      const nodeModulesSegment = process.platform === "win32" ? segment.toLowerCase() : segment;

      if (nodeModulesSegment !== "node_modules") {
        expectedSearchPaths.push({
          rank,
          path: resolve(directory, "node_modules", ...packageName.split("/")),
        });
      }

      const parent = dirname(directory);

      if (parent === directory) break;
      directory = parent;
      rank++;
    }

    const candidateRanks = new Set<number>();
    let priorRank = -1;

    for (const candidate of candidates) {
      const expected = expectedSearchPaths.find((row) => row.rank === candidate.searchRank);

      requireThat(expected !== undefined, label + " candidate rank is outside the issuer ancestry");
      requireThat(
        candidate.searchRank > priorRank && !candidateRanks.has(candidate.searchRank),
        label + " candidate ranks are duplicated or out of order",
      );
      candidateRanks.add(candidate.searchRank);
      priorRank = candidate.searchRank;
      if (!expected) continue;
      requireThat(
        pathKey(candidate.searchPath) === pathKey(expected.path),
        label + " candidate search path was not independently derived",
      );
      requireThat(
        candidate.disposition === "selected" ||
          candidate.disposition === "shadowed" ||
          candidate.disposition === "unusable" ||
          candidate.disposition === "candidate",
        label + " candidate disposition is invalid",
      );
    }

    let selected:
      | { readonly root: string; readonly manifest: Record<string, unknown>; readonly rank: number }
      | undefined;

    for (const search of expectedSearchPaths) {
      let info;

      try {
        info = await lstat(search.path);
      } catch (cause) {
        if (!isMissingPath(cause))
          gaps.push(label + " candidate path cannot be stated: " + errorText(cause));

        continue;
      }

      const candidate = candidates.find((row) => row.searchRank === search.rank);

      if (!candidate) {
        gaps.push(label + " receipt omits an existing issuer-ancestor candidate");
        return undefined;
      }

      if (!info.isDirectory() && !info.isSymbolicLink()) {
        gaps.push(label + " nearest existing candidate is not a package directory");
        return undefined;
      }

      let canonicalRoot: string;

      try {
        canonicalRoot = await realpath(search.path);
      } catch (cause) {
        gaps.push(label + " nearest candidate cannot be canonicalized: " + errorText(cause));
        return undefined;
      }

      if (!isWithinDirectory(nodeModulesRoot, canonicalRoot)) {
        gaps.push(label + " nearest candidate is outside admitted node_modules");
        return undefined;
      }

      const manifestPath = join(canonicalRoot, "package.json");
      let manifest: Record<string, unknown>;

      try {
        manifest = JSON.parse(new TextDecoder().decode(await readFile(manifestPath))) as Record<
          string,
          unknown
        >;
      } catch (cause) {
        gaps.push(
          label +
            " nearest candidate manifest is unusable and blocks fallback: " +
            errorText(cause),
        );
        return undefined;
      }

      if (manifest.name !== packageName) {
        gaps.push(
          label +
            " nearest existing package has a different or invalid package name and blocks fallback",
        );
        return undefined;
      }

      requireThat(
        candidate.disposition === nearestDisposition,
        label + " nearest existing package disposition differs",
      );
      requireThat(
        candidate.packageRootPath !== null,
        label + " nearest package root is absent from the receipt",
      );

      if (candidate.packageRootPath !== null)
        requireThat(
          pathKey(candidate.packageRootPath) === pathKey(canonicalRoot),
          label + " selected package root differs",
        );

      selected = { root: canonicalRoot, manifest, rank: search.rank };
      break;
    }

    if (!selected) {
      gaps.push(label + " has no existing package candidate on the issuer search path");
      return undefined;
    }

    for (const candidate of candidates) {
      if (candidate.searchRank < selected.rank && candidate.disposition === "selected")
        gaps.push(label + " selects a nearer search location over the first existing package");

      if (candidate.searchRank > selected.rank && candidate.disposition === "selected")
        gaps.push(label + " marks a farther package candidate as selected");
    }

    return selected;
  };

  const packageSearchPathAtRank = (
    issuerPath: string,
    packageName: string,
    requestedRank: number,
  ): string | undefined => {
    let directory = dirname(resolve(issuerPath));
    let rank = 0;

    while (true) {
      const segment = basename(directory);
      const nodeModulesSegment = process.platform === "win32" ? segment.toLowerCase() : segment;

      if (nodeModulesSegment !== "node_modules" && rank === requestedRank)
        return resolve(directory, "node_modules", ...packageName.split("/"));

      const parent = dirname(directory);

      if (parent === directory) break;
      directory = parent;
      rank++;
    }

    return undefined;
  };

  const findNearestOxcAtIssuer = async (
    issuerPath: string,
    label: string,
  ): Promise<
    { readonly root: string; readonly entryPath: string; readonly rank: number } | undefined
  > => {
    let directory = dirname(resolve(issuerPath));
    let rank = 0;

    while (true) {
      const segment = basename(directory);
      const nodeModulesSegment = process.platform === "win32" ? segment.toLowerCase() : segment;

      if (nodeModulesSegment !== "node_modules") {
        const candidatePath = resolve(directory, "node_modules", "oxc-parser");
        let info;

        try {
          info = await lstat(candidatePath);
        } catch (cause) {
          if (!isMissingPath(cause))
            gaps.push(
              label +
                " parser search path cannot be inspected: " +
                candidatePath +
                ": " +
                errorText(cause),
            );
        }

        if (info) {
          if (!info.isDirectory() && !info.isSymbolicLink()) {
            gaps.push(label + " nearest parser search location is not a package directory");
            return undefined;
          }

          let root: string;

          try {
            root = await realpath(candidatePath);
          } catch (cause) {
            gaps.push(
              label + " nearest parser package cannot be canonicalized: " + errorText(cause),
            );
            return undefined;
          }

          if (!isWithinDirectory(nodeModulesRoot, root)) {
            gaps.push(label + " nearest parser package is outside admitted node_modules");
            return undefined;
          }

          const manifestPath = join(root, "package.json");
          let manifestBytes: Uint8Array;
          let manifest: Record<string, unknown>;

          try {
            manifestBytes = await readFile(manifestPath);
            manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as Record<
              string,
              unknown
            >;
          } catch (cause) {
            gaps.push(label + " nearest parser manifest is unreadable: " + errorText(cause));
            return undefined;
          }

          requireThat(
            manifest.name === "oxc-parser",
            label + " nearest parser package name differs",
          );
          requireThat(
            manifest.version === "0.149.0",
            label + " nearest parser package version differs",
          );
          requireThat(manifest.type === "module", label + " nearest parser package is not ESM");
          requireThat(
            manifest.exports === undefined,
            label + " nearest parser package has an unsupported exports map",
          );
          requireThat(
            manifest.main === "src-js/index.js",
            label + " nearest parser main differs from the reviewed shape",
          );
          await verifyInstalledFile(
            manifestPath,
            label + " parser manifest",
            manifestBytes.byteLength,
            sha256(manifestBytes),
          );
          const relativeRoot = hostParserPosixRelative(nodeModulesRoot, root);
          const inventoryPackage = inventory.packages.find((row) => row.path === relativeRoot);

          requireThat(
            inventoryPackage?.name === "oxc-parser",
            label + " parser package is absent from admitted package inventory",
          );
          requireThat(
            inventoryPackage?.version === "0.149.0",
            label + " parser inventory version differs",
          );
          requireThat(
            inventoryPackage?.manifestSha256 === sha256(manifestBytes),
            label + " parser inventory manifest hash differs",
          );
          const entryPath = await realpath(join(root, "src-js", "index.js"));

          requireThat(
            isWithinDirectory(root, entryPath),
            label + " parser entry escapes its package root",
          );
          await verifyInstalledFile(
            entryPath,
            label + " parser main entry",
            3645,
            "164A44660EB797757B760CB945C082FD123A45A33274398EA6490790B2ED3EDE",
          );
          return { root, entryPath, rank };
        }
      }

      const parent = dirname(directory);

      if (parent === directory) break;
      directory = parent;
      rank++;
    }

    gaps.push(label + " has no parser package candidate on its exact issuer ancestry");
    return undefined;
  };

  try {
    const observation = input.observation;

    if (!observation)
      throw new TypeError("Admitted child emitted no passive Host/parser observation");

    const child = observation.observed.child;
    const hostAliasMayAffectResolution =
      input.executor.kind === "bun" ||
      child.execArgv.some(
        (argument) => argument === "--preserve-symlinks" || argument === "--preserve-symlinks-main",
      );

    requireThat(
      observation.schema === "hesperia-host-parser-passive-observation-v1",
      "Receipt schema differs",
    );
    requireThat(observation.caseId === input.executorCase.caseId, "Receipt executor case differs");
    requireThat(observation.mode === input.mode, "Receipt fixture mode differs");
    requireThat(
      child.caseId === input.executorCase.caseId && child.mode === input.mode,
      "Child case/mode differs from this owner",
    );
    requireThat(child.pid > 0, "Child PID is not a positive process id");
    requireThat(
      child.processVersion === input.executor.processVersion,
      "Child process.version differs from the existing executor observation",
    );
    requireThat(
      child.processVersions.bun === input.executor.bunVersion,
      "Child Bun version differs from the existing executor observation",
    );
    requireThat(
      child.processVersions.node === input.executor.nodeCompatibilityVersion,
      "Child Node compatibility version differs",
    );
    requireThat(
      pathKey(child.executablePath) === pathKey(input.executor.executablePath),
      "Child executable differs from the existing executor observation",
    );
    requireThat(
      pathKey(child.cwd) === pathKey(input.cwd),
      "Child working directory differs from the actual launch",
    );
    requireThat(
      child.platform === input.executor.platform,
      "Child platform differs from the existing executor observation",
    );
    requireThat(
      child.architecture === input.executor.architecture,
      "Child architecture differs from the existing executor observation",
    );
    requireThat(
      JSON.stringify(child.execArgv) === JSON.stringify(input.executor.execArgv),
      "Child execArgv differs from the existing executor observation",
    );

    const executorPin =
      input.executorCase.caseId === "BUN-NODE-PRODUCTION"
        ? admission.descriptor.tools.bun
        : input.executorCase.caseId === "N22-DRIFT"
          ? admission.n22DriftExecutor
          : admission.descriptor.tools.node;

    requireThat(executorPin !== undefined, "Admitted descriptor has no selected executor identity");

    if (executorPin) {
      requireThat(
        pathKey(executorPin.path) === pathKey(child.executablePath),
        "Child executable differs from its exact admitted tool path",
      );
      requireThat(
        executorPin.version === input.executor.version,
        "Executor version differs from its admitted tool pin",
      );
      requireThat(
        /^[0-9a-f]{64}$/i.test(executorPin.sha256),
        "Admitted executor SHA-256 is invalid",
      );
      executorPinEvidence = {
        caseId: input.executorCase.caseId,
        path: executorPin.path,
        version: executorPin.version,
        sha256: executorPin.sha256,
      };
    }

    requireThat(
      input.command.length > 0 && pathKey(input.command[0] ?? "") === pathKey(child.executablePath),
      "Command executable differs from the child's actual process.execPath",
    );
    requireThat(
      observation.observed.hostBoundary.operation === "createTargetedHost",
      "Host boundary operation differs",
    );
    requireThat(
      observation.observed.hostBoundary.outcome === "fulfilled",
      "Host creation did not fulfill",
    );
    requireThat(
      observation.observed.hostBoundary.resourceKind === "server",
      "Host creation did not produce a server resource",
    );

    commandJournal = await findHostParserCommandJournal(
      admission,
      input.command,
      input.cwd,
      input.stdout,
      input.stderr,
    );

    requireThat(
      commandJournal !== undefined,
      "No unique admitted child command journal matches the exact launch and raw output",
    );

    if (commandJournal) {
      requireThat(
        commandJournal.record.pid === child.pid,
        "Child PID differs from the parent command journal",
      );
      requireThat(
        commandJournal.record.exitCode === 0,
        "Parent command journal did not record a successful child exit",
      );
      requireThat(
        commandJournal.record.argv[commandJournal.record.argv.length - 2] === input.mode,
        "Journal argv mode differs",
      );
      requireThat(
        commandJournal.record.argv[commandJournal.record.argv.length - 1] ===
          input.executorCase.caseId,
        "Journal argv executor case differs",
      );
      requireThat(
        pathKey(child.cwd) === pathKey(commandJournal.record.cwd),
        "Child cwd differs from the parent command journal",
      );
    }

    const resolverEnvironment = observation.observed.resolverConfiguration.loaderEnvironment;

    requireThat(
      resolverEnvironment.NODE_OPTIONS === "absent",
      "Admitted child reports effective NODE_OPTIONS present",
    );
    requireThat(
      resolverEnvironment.NODE_PATH === "absent",
      "Admitted child reports effective NODE_PATH present",
    );
    requireThat(
      resolverEnvironment.BUN_OPTIONS === "absent",
      "Admitted child reports effective BUN_OPTIONS present",
    );
    requireThat(
      child.loaderInputs.NODE_OPTIONS === "absent",
      "Child effective NODE_OPTIONS state differs",
    );
    requireThat(
      child.loaderInputs.NODE_PATH === "absent",
      "Child effective NODE_PATH state differs",
    );
    requireThat(
      child.loaderInputs.BUN_OPTIONS === "absent",
      "Child effective BUN_OPTIONS state differs",
    );
    requireThat(
      child.loaderInputs.NAPI_RS_NATIVE_LIBRARY_PATH === "absent",
      "NAPI_RS_NATIVE_LIBRARY_PATH override is present",
    );
    requireThat(
      child.processVersions.webcontainer === "absent",
      "Webcontainer fallback input is present",
    );
    requireThat(
      child.loaderInputs.NAPI_RS_FORCE_WASI !== "true" &&
        child.loaderInputs.NAPI_RS_FORCE_WASI !== "error" &&
        !child.loaderInputs.NAPI_RS_WASI_FLAVOR,
      "NAPI WASI inputs request a WASI fallback",
    );
    requireThat(
      observation.observerErrors.length === 0,
      "Fixture recorded one or more passive observer errors",
    );

    const publicImports = observation.observed.publicImports;
    const publicEntryRows = new Map(
      publicImports.hosting.entries.map((entry) => [entry.specifier, entry]),
    );
    const hostingRootEntry = input.packageResolution.hosting.rootEntry;
    const hostingExpressEntry = input.packageResolution.hosting.expressNodeEntry;
    const hostingNodeEntry = input.packageResolution.hosting.nodeEntry;
    const publicRootRow = publicEntryRows.get("@hesperia/hosting");
    const publicExpressNodeRow = publicEntryRows.get("@hesperia/hosting/express/node");
    const publicNodeRow = publicEntryRows.get("@hesperia/hosting/node");
    const expectedPublicEntries = [
      ["@hesperia/hosting", hostingRootEntry, publicRootRow],
      ["@hesperia/hosting/express/node", hostingExpressEntry, publicExpressNodeRow],
      ["@hesperia/hosting/node", hostingNodeEntry, publicNodeRow],
    ] as const;

    requireThat(
      publicImports.hosting.entries.length === expectedPublicEntries.length,
      "Hosting public import receipt does not contain the three existing static imports",
    );

    for (const [specifier, expectedPath, row] of expectedPublicEntries) {
      requireThat(row !== undefined, "Hosting public import receipt omitted " + specifier);
      if (!row) continue;
      requireThat(
        pathKey(row.resolvedPath) === pathKey(expectedPath),
        "Observed Hosting import path differs for " + specifier,
      );
      requireThat(
        isAbsolute(row.resolvedPath) &&
          isWithinDirectory(nodeModulesRoot, resolve(row.resolvedPath)),
        "Resolved Hosting import path is outside admitted node_modules: " + specifier,
      );
      requireThat(
        typeof row.importPath === "string" && isAbsolute(row.importPath),
        "Raw Hosting import path is unavailable: " + specifier,
      );

      if (
        typeof row.importPath === "string" &&
        isAbsolute(row.importPath) &&
        isWithinDirectory(nodeModulesRoot, resolve(row.importPath))
      ) {
        const rawCanonical = await realpath(row.importPath);

        requireThat(
          pathKey(rawCanonical) === pathKey(row.resolvedPath),
          "Raw and canonical Hosting import paths identify different files: " + specifier,
        );
      } else {
        gaps.push("Raw Hosting import path is outside the admitted tree: " + specifier);
      }
    }

    requireThat(
      pathKey(publicImports.express.resolvedPath) ===
        pathKey(input.packageResolution.express.entry),
      "Observed Express import path differs from the existing package-resolution result",
    );
    requireThat(
      isAbsolute(publicImports.express.resolvedPath) &&
        isWithinDirectory(nodeModulesRoot, resolve(publicImports.express.resolvedPath)),
      "Express import path is outside admitted node_modules",
    );

    const hostingRootPath =
      (await findInstalledPackageRoot(
        hostingRootEntry,
        "@hesperia/hosting",
        "Installed Hosting",
      )) ?? "";
    const expressRootPath =
      (await findInstalledPackageRoot(
        input.packageResolution.express.entry,
        "express",
        "Installed Express",
      )) ?? "";

    requireThat(
      pathKey(hostingRootPath) === pathKey(input.packageResolution.hosting.root),
      "Hosting package root differs from the existing package-resolution result",
    );
    requireThat(
      pathKey(expressRootPath) === pathKey(input.packageResolution.express.root),
      "Express package root differs from the existing package-resolution result",
    );
    const verifiedHosting = await verifyPackageIdentity(
      publicImports.hosting.package,
      hostingRootPath,
      "@hesperia/hosting",
      "Installed Hosting",
    );
    const verifiedExpress = await verifyPackageIdentity(
      publicImports.express.package,
      expressRootPath,
      "express",
      "Installed Express",
    );

    requireThat(
      verifiedHosting?.manifest.version === input.packageResolution.hosting.version,
      "Hosting manifest version differs from the existing package-resolution result",
    );
    requireThat(
      verifiedExpress?.manifest.version === input.packageResolution.express.version,
      "Express manifest version differs from the existing package-resolution result",
    );

    requireThat(
      isAbsolute(input.buildDirectory),
      "Completed captured build directory is not absolute",
    );
    requireThat(
      input.command.includes(input.buildDirectory),
      "Command argv does not contain the completed captured build directory",
    );
    const scratchRoot = await realpath(admission.scratchRoot);
    const applicationPath = await realpath(input.application);
    const buildDirectoryPath = await realpath(input.buildDirectory);

    requireThat(
      isWithinDirectory(scratchRoot, applicationPath),
      "Application fixture is outside admitted scratch",
    );
    requireThat(
      isWithinDirectory(scratchRoot, buildDirectoryPath),
      "Captured build directory is outside admitted scratch",
    );
    const applicationEvidenceName =
      input.evidencePrefix === "express"
        ? "express-application-source"
        : input.evidencePrefix + "-application-source";
    const buildEvidenceName =
      input.evidencePrefix === "express"
        ? "completed-node-build"
        : input.evidencePrefix + "-completed-node-build";
    const applicationEvidencePath = join(admission.evidenceDirectory, applicationEvidenceName);
    const buildEvidencePath = join(admission.evidenceDirectory, buildEvidenceName);

    requireThat(
      (await stat(applicationEvidencePath)).isDirectory(),
      "Admitted application source evidence is missing",
    );
    requireThat(
      (await stat(buildEvidencePath)).isDirectory(),
      "Admitted captured build evidence is missing",
    );

    const sourceRoot = await realpath(admission.sourcePackageRoot);

    requireThat(
      pathKey(sourceRoot) === pathKey(packageRoot),
      "Admitted source root differs from the test runner package root",
    );
    const sourceManifestBytes = await readFile(join(sourceRoot, "package.json"));

    requireThat(
      sha256(sourceManifestBytes) === admission.sourcePackageManifestSha256.toLowerCase(),
      "Source package manifest differs from admitted source custody",
    );

    const selectedHostSourcePins = {
      "public-api": {
        relativePath: "packages/hosting/src/index.ts",
        expectedBytes: 22339,
        expectedSha256: "FDA435FBE00D25824169FA2AF88B5043DFA715D2CBF9D200A259F66B18200954",
        relation: "index re-exports createTargetedHost",
      },
      "targeted-host": {
        relativePath: "packages/hosting/src/targeted-host.ts",
        expectedBytes: 11922,
        expectedSha256: "8D38343367E01755C35BCB3789494C4CEE187F51180DE725706C38FFC90A105F",
        relation: "Node server profile dynamically imports the native target host",
      },
      "native-target-host": {
        relativePath: "packages/hosting/src/native-target-host.ts",
        expectedBytes: 45570,
        expectedSha256: "62E807C34D89B846C50093E44C3F0FCD3C30886F8AF31AAB59E3098E456B26DC",
        relation: "native server executor admits the captured closure before entry import",
      },
      "application-host": {
        relativePath: "packages/hosting/src/application-host.ts",
        expectedBytes: 29350,
        expectedSha256: "C00D1D01688987292028680FA8CFF16A2C9D23671C27D0ADE2462EFDF4D5227A",
        relation: "server host awaits its verified entry executor",
      },
      "native-module-closure": {
        relativePath: "packages/hosting/src/native-module-closure.ts",
        expectedBytes: 37866,
        expectedSha256: "E34E476215C2E2F6EB931F605933C8A7F719624715DB9D3E67AE51BDB99DC015",
        relation: "closure inspection calls parseSync for every visited module",
      },
    } as const;
    const expectedRoleOrder = [
      "public-api",
      "targeted-host",
      "native-target-host",
      "application-host",
      "native-module-closure",
    ] as const;

    type HostParseRole = (typeof expectedRoleOrder)[number];
    const hostParsePath = observation.derived.hostParsePath;

    requireThat(
      hostParsePath.classification === "derived-from-emitted-source",
      "Host parse path classification differs",
    );
    requireThat(
      hostParsePath.sourceVerification === "parent-source-root-required",
      "Child incorrectly claims source-checkout verification",
    );
    requireThat(hostParsePath.status === "complete", "Installed emitted Host path is not complete");
    requireThat(
      hostParsePath.steps.length === expectedRoleOrder.length,
      "Host parse path step count differs",
    );
    requireThat(
      observation.observed.emittedHostFiles.length === expectedRoleOrder.length,
      "Emitted Hosting file receipt count differs",
    );

    requireThat(
      hostingRootPath.length > 0 && isWithinDirectory(nodeModulesRoot, hostingRootPath),
      "Hosting package root is outside the admitted tree",
    );
    const hostingRootEntryPath = await verifyInstalledFile(
      hostingRootEntry,
      "Hosting public root entry",
    );
    const hostingOutputDirectory = dirname(hostingRootEntryPath?.path ?? hostingRootEntry);

    const expectedEmittedPathByRole: Readonly<Record<HostParseRole, string>> = {
      "public-api": hostingRootEntryPath?.path ?? hostingRootEntry,
      "targeted-host": join(hostingOutputDirectory, "targeted-host.js"),
      "native-target-host": join(hostingOutputDirectory, "native-target-host.js"),
      "application-host": join(hostingOutputDirectory, "application-host.js"),
      "native-module-closure": join(hostingOutputDirectory, "native-module-closure.js"),
    };

    const expectedRelativeEdges: Readonly<
      Record<
        HostParseRole,
        readonly { readonly kind: "static" | "dynamic"; readonly specifier: string }[]
      >
    > = {
      "public-api": [{ kind: "static", specifier: "./targeted-host.js" }],
      "targeted-host": [{ kind: "dynamic", specifier: "./native-target-host.js" }],
      "native-target-host": [
        { kind: "static", specifier: "./application-host.js" },
        { kind: "dynamic", specifier: "./native-module-closure.js" },
      ],
      "application-host": [],
      "native-module-closure": [],
    };
    const expectedBareImports: Readonly<Record<HostParseRole, readonly string[]>> = {
      "public-api": [],
      "targeted-host": [],
      "native-target-host": [],
      "application-host": [],
      "native-module-closure": ["oxc-parser"],
    };
    const expectedControlFacts: Readonly<Record<HostParseRole, readonly string[]>> = {
      "public-api": ["public index re-exports createTargetedHost"],
      "targeted-host": ["Node production branch calls createNativeTargetedHost"],
      "native-target-host": [
        "server resource executor awaits loadNativeEntry",
        "admit callback invokes validateNativeModuleClosure before staged entry import",
      ],
      "application-host": ["createServerHost awaits executor over verifiedServerFiles"],
      "native-module-closure": [
        "nativeModuleSpecifiers delegates to inspectNativeModule",
        "inspectNativeModule calls parseSync",
      ],
    };

    for (const [index, role] of expectedRoleOrder.entries()) {
      const step = hostParsePath.steps[index];
      const pin = selectedHostSourcePins[role];
      const sourcePath = join(sourceRoot, ...pin.relativePath.split("/"));
      const expectedEmittedPath = expectedEmittedPathByRole[role];

      requireThat(step?.role === role, "Host parse path role order differs at " + role);
      requireThat(
        step?.sourceReference.classification === "selected-source-reference",
        "Source reference classification differs at " + role,
      );
      requireThat(
        step?.sourceReference.relativePath === pin.relativePath,
        "Source reference path differs from the selected source pin at " + role,
      );
      requireThat(
        step?.sourceReference.expectedBytes === pin.expectedBytes,
        "Source reference byte pin differs at " + role,
      );
      requireThat(
        step?.sourceReference.expectedSha256?.toUpperCase() === pin.expectedSha256,
        "Source reference SHA-256 pin differs at " + role,
      );
      requireThat(
        step?.relation === pin.relation,
        "Source-to-emitted relation differs from its selected pin at " + role,
      );

      if (step) {
        const sourceBytes = await readFile(sourcePath);

        requireThat(
          sourceBytes.byteLength === pin.expectedBytes,
          "Selected repository source byte count differs at " + role,
        );
        requireThat(
          sha256(sourceBytes).toUpperCase() === pin.expectedSha256,
          "Selected repository source digest differs at " + role,
        );

        requireThat(
          pathKey(step.emittedPath) === pathKey(expectedEmittedPath),
          "Emitted path is not independently derived for " + role,
        );
        const emittedFile = await verifyInstalledFile(
          expectedEmittedPath,
          "Emitted Hosting file " + role,
          step.emittedBytes ?? undefined,
          step.emittedSha256 ?? undefined,
        );
        const rawHostingRootImport = publicRootRow?.importPath ?? "";

        if (
          hostAliasMayAffectResolution &&
          rawHostingRootImport &&
          pathKey(rawHostingRootImport) !== pathKey(hostingRootEntryPath?.path ?? hostingRootEntry)
        ) {
          const relativeEmittedPath = relative(
            dirname(hostingRootEntryPath?.path ?? hostingRootEntry),
            expectedEmittedPath,
          );
          const aliasEmittedPath = resolve(dirname(rawHostingRootImport), relativeEmittedPath);
          const aliasFile = await verifyInstalledFile(
            aliasEmittedPath,
            "Hosting alias emitted file " + role,
          );

          requireThat(
            aliasFile !== undefined &&
              emittedFile !== undefined &&
              aliasFile.bytes.byteLength === emittedFile.bytes.byteLength &&
              sha256(aliasFile.bytes) === sha256(emittedFile.bytes),
            "Raw Hosting alias does not expose the same source-pinned relative file: " + role,
          );
        }

        const observedFile = observation.observed.emittedHostFiles.find(
          (file) => file.role === role,
        );

        requireThat(
          observedFile?.status === "observed",
          "Emitted Hosting file was not read for " + role,
        );
        requireThat(
          observedFile !== undefined && pathKey(observedFile.path) === pathKey(expectedEmittedPath),
          "Observed emitted path differs for " + role,
        );
        requireThat(
          observedFile?.bytes === step.emittedBytes,
          "Observed emitted byte count differs for " + role,
        );
        requireThat(
          observedFile?.sha256?.toUpperCase() === step.emittedSha256?.toUpperCase(),
          "Observed emitted digest differs for " + role,
        );
        requireThat(
          step.emittedStatus === "observed",
          "Installed emitted file is not available for " + role,
        );

        if (role === "public-api") {
          requireThat(
            step.emittedBytes === 3645,
            "Installed Hosting index.js byte count differs from its selected pin",
          );
          requireThat(
            step.emittedSha256?.toUpperCase() ===
              "164A44660EB797757B760CB945C082FD123A45A33274398EA6490790B2ED3EDE",
            "Installed Hosting index.js digest differs from its selected pin",
          );
        }

        const emittedText = emittedFile ? new TextDecoder().decode(emittedFile.bytes) : "";

        for (const edge of expectedRelativeEdges[role]) {
          const edgePresent =
            edge.kind === "static"
              ? emittedText.includes('from "' + edge.specifier + '"') ||
                emittedText.includes("from '" + edge.specifier + "'")
              : emittedText.includes('import("' + edge.specifier + '")') ||
                emittedText.includes("import('" + edge.specifier + "')");

          requireThat(
            edgePresent,
            "Installed emitted file does not contain expected " +
              edge.kind +
              " edge " +
              role +
              " " +
              edge.specifier,
          );
          requireThat(
            step.relativeEdges.some(
              (row) => row.kind === edge.kind && row.specifier === edge.specifier && row.present,
            ),
            "Child edge observation differs for " + role + " " + edge.specifier,
          );
        }

        for (const specifier of expectedBareImports[role]) {
          const bareImportPresent =
            emittedText.includes('from "' + specifier + '"') ||
            emittedText.includes("from '" + specifier + "'");

          requireThat(
            bareImportPresent,
            "Installed emitted file does not contain the parser import at " + role,
          );
          requireThat(
            step.bareImports.some((row) => row.specifier === specifier && row.present),
            "Child bare-import observation differs at " + role,
          );
        }

        const emittedControls: Readonly<Record<string, boolean>> = {
          "public index re-exports createTargetedHost":
            emittedText.includes('export { createTargetedHost } from "./targeted-host.js";') ||
            emittedText.includes("export { createTargetedHost } from './targeted-host.js';"),
          "Node production branch calls createNativeTargetedHost":
            emittedText.includes("createNativeTargetedHost(") &&
            emittedText.includes("./native-target-host.js"),
          "server resource executor awaits loadNativeEntry": emittedText.includes(
            "loaded = await loadNativeEntry(",
          ),
          "admit callback invokes validateNativeModuleClosure before staged entry import":
            emittedText.includes("validateNativeModuleClosure") &&
            emittedText.includes("await import("),
          "createServerHost awaits executor over verifiedServerFiles":
            emittedText.includes("createServerHost") &&
            emittedText.includes("await executor") &&
            emittedText.includes("verifiedServerFiles"),
          "nativeModuleSpecifiers delegates to inspectNativeModule":
            emittedText.includes("nativeModuleSpecifiers") &&
            emittedText.includes("inspectNativeModule"),
          "inspectNativeModule calls parseSync":
            emittedText.includes("inspectNativeModule") && emittedText.includes("parseSync("),
        };

        for (const fact of expectedControlFacts[role]) {
          requireThat(
            emittedControls[fact] === true,
            "Installed emitted source control-flow marker is absent: " + role + " " + fact,
          );
          requireThat(
            step.controlFacts.some((row) => row.fact === fact && row.present),
            "Child source-control observation differs at " + role + " " + fact,
          );
        }
      }
    }

    const closureStep = hostParsePath.steps.find((step) => step.role === "native-module-closure");
    const parserSelection = observation.derived.parserSelection;
    const bindingsSelection = observation.derived.bindingsLoaderSelection;
    const conditions = parserSelection.conditions;
    const parserAliasMayAffectResolution =
      hostAliasMayAffectResolution &&
      pathKey(parserSelection.issuerAliasPath ?? "") !== pathKey(parserSelection.issuerPath);
    const customConditionsFromChild = conditionsFromExecArgv(child.execArgv);

    requireThat(parserSelection.specifier === "oxc-parser", "Parser import specifier differs");
    requireThat(
      parserSelection.classification === "derived-from-sealed-graph",
      "Parser selection lacks sealed-graph classification",
    );
    requireThat(
      parserSelection.status === "unique" ||
        (parserAliasMayAffectResolution && parserSelection.status === "unresolved"),
      "Parser selection is neither unique nor parent-resolved through the admitted Host alias",
    );
    requireThat(
      conditions.classification === "observed-runtime-condition-inputs",
      "Parser conditions do not report observed runtime inputs",
    );
    requireThat(
      conditions.status === "observed-inputs-active-set-not-derived" ||
        (parserAliasMayAffectResolution && conditions.status === "partial"),
      "Parser condition inputs are partial beyond the exact Host alias case",
    );
    requireThat(
      conditions.applicability.package === "oxc-parser" &&
        conditions.applicability.entry === "main-only-no-exports" &&
        conditions.applicability.effect === "conditions-do-not-select-parser-entry",
      "Parser entry is not classified as main-only without exports",
    );
    requireThat(
      conditions.processVersion === child.processVersion,
      "Parser condition process.version differs from the child observation",
    );
    requireThat(
      conditions.processVersions.bun === child.processVersions.bun,
      "Parser condition Bun version differs from child inputs",
    );
    requireThat(
      conditions.processVersions.node === child.processVersions.node,
      "Parser condition Node version differs from child inputs",
    );
    requireThat(
      JSON.stringify(conditions.execArgv) === JSON.stringify(child.execArgv),
      "Parser conditions execArgv differs from actual child input",
    );
    requireThat(
      JSON.stringify(conditions.customConditionsFromExecArgv) ===
        JSON.stringify(customConditionsFromChild),
      "Custom condition inputs do not match the child's actual execArgv",
    );
    requireThat(
      conditions.loaderInputs.NODE_OPTIONS === child.loaderInputs.NODE_OPTIONS &&
        conditions.loaderInputs.BUN_OPTIONS === child.loaderInputs.BUN_OPTIONS,
      "Parser condition environment inputs differ from child observations",
    );
    requireThat(
      bindingsSelection.conditions.applicability.package === "oxc-parser" &&
        bindingsSelection.conditions.applicability.entry === "main-only-no-exports" &&
        bindingsSelection.conditions.applicability.effect ===
          "conditions-do-not-select-parser-entry",
      "Bindings applicability differs from the reviewed main-only parser shape",
    );
    requireThat(
      bindingsSelection.conditions.processVersion === child.processVersion,
      "Bindings condition process.version differs from the child",
    );
    requireThat(
      bindingsSelection.conditions.processVersions.bun === child.processVersions.bun,
      "Bindings condition Bun version differs from the child",
    );
    requireThat(
      bindingsSelection.conditions.processVersions.node === child.processVersions.node,
      "Bindings condition Node version differs from the child",
    );
    requireThat(
      JSON.stringify(bindingsSelection.conditions.execArgv) === JSON.stringify(child.execArgv),
      "Bindings condition execArgv differs from the child",
    );
    requireThat(
      JSON.stringify(bindingsSelection.conditions.customConditionsFromExecArgv) ===
        JSON.stringify(customConditionsFromChild),
      "Bindings-loader custom condition inputs differ from actual child execArgv",
    );
    requireThat(
      bindingsSelection.conditions.loaderInputs.NODE_OPTIONS === child.loaderInputs.NODE_OPTIONS &&
        bindingsSelection.conditions.loaderInputs.BUN_OPTIONS === child.loaderInputs.BUN_OPTIONS,
      "Bindings condition environment inputs differ from the child",
    );
    requireThat(
      bindingsSelection.classification === "derived-from-sealed-graph",
      "Bindings-loader selection lacks sealed-graph classification",
    );
    requireThat(
      bindingsSelection.status === "unique" ||
        (parserAliasMayAffectResolution && bindingsSelection.status === "unresolved"),
      "Bindings-loader selection is unresolved beyond the exact Host alias case",
    );
    requireThat(
      closureStep !== undefined &&
        pathKey(parserSelection.issuerPath) === pathKey(closureStep.emittedPath),
      "Parser issuer is not the installed Host closure file",
    );

    const expectedParserIssuer = expectedEmittedPathByRole["native-module-closure"];
    const rawHostingRootPath = publicRootRow?.importPath ?? "";
    const expectedParserIssuerAlias = rawHostingRootPath
      ? resolve(
          dirname(rawHostingRootPath),
          relative(dirname(hostingRootEntryPath?.path ?? hostingRootEntry), expectedParserIssuer),
        )
      : "";

    requireThat(
      isAbsolute(expectedParserIssuerAlias),
      "Raw Hosting import path cannot derive the parser issuer alias",
    );
    requireThat(
      pathKey(parserSelection.issuerAliasPath ?? "") === pathKey(expectedParserIssuerAlias),
      "Parser issuer alias is not derived from the raw Hosting import path",
    );

    if (expectedParserIssuerAlias) {
      try {
        const canonicalAlias = await realpath(expectedParserIssuerAlias);

        requireThat(
          pathKey(canonicalAlias) === pathKey(expectedParserIssuer),
          "Parser issuer alias resolves to a different installed file",
        );
      } catch (cause) {
        gaps.push("Parser issuer alias cannot be independently canonicalized: " + errorText(cause));
      }
    }

    const parserSearch = await findNearestPackageCandidate(
      expectedParserIssuer,
      "oxc-parser",
      parserSelection.candidates,
      "oxc-parser",
    );
    let parserManifest: Record<string, unknown> | undefined;
    let parserPackageIdentity: HostParserPackageIdentity | undefined;
    let selectedParserEntryPath: string | undefined;

    if (parserSearch) {
      const selectedCandidate = parserSelection.candidates.find(
        (candidate) =>
          candidate.searchRank === parserSearch.rank &&
          candidate.disposition === "selected" &&
          pathKey(candidate.packageRootPath ?? "") === pathKey(parserSearch.root),
      );

      requireThat(
        selectedCandidate !== undefined,
        "Nearest parser package is not the selected candidate",
      );
      parserPackageIdentity = selectedCandidate?.package ?? undefined;

      if (selectedCandidate?.package) {
        const verifiedParser = await verifyPackageIdentity(
          selectedCandidate.package,
          parserSearch.root,
          "oxc-parser",
          "Selected OXC parser",
        );

        parserManifest = verifiedParser?.manifest;
        const hostingManifest = await verifyPackageIdentity(
          publicImports.hosting.package,
          hostingRootPath,
          "@hesperia/hosting",
          "Installed Hosting",
        );
        const declaredParserVersion =
          hostParserIsRecord(hostingManifest?.manifest.dependencies) &&
          typeof hostingManifest.manifest.dependencies["oxc-parser"] === "string"
            ? hostingManifest.manifest.dependencies["oxc-parser"]
            : undefined;

        requireThat(
          declaredParserVersion === "0.149.0",
          "Installed Hosting does not retain the reviewed OXC parser version",
        );
        requireThat(
          selectedCandidate.package.manifestVersion === "0.149.0",
          "Nearest OXC parser package version differs from the reviewed shape",
        );

        if (hostParserIsRecord(parserManifest)) {
          requireThat(parserManifest.type === "module", "Selected OXC parser package is not ESM");
          requireThat(
            parserManifest.exports === undefined,
            "Selected OXC parser package has an exports map outside the reviewed main-only shape",
          );
          requireThat(
            parserManifest.main === "src-js/index.js",
            "Selected OXC parser main differs from the reviewed main-only shape",
          );
          const lexicalMainPath = resolve(parserSearch.root, "src-js/index.js");

          requireThat(
            isWithinDirectory(nodeModulesRoot, lexicalMainPath),
            "Selected OXC parser main leaves admitted node_modules",
          );
          const mainPath = await realpath(lexicalMainPath);

          selectedParserEntryPath = mainPath;
          requireThat(
            pathKey(parserSelection.entryPath ?? "") === pathKey(mainPath),
            "Selected parser entry differs from nearest package main",
          );
          requireThat(
            selectedCandidate.entrySource === "pinned-main",
            "Parser entry did not use the reviewed main-only resolution",
          );
          requireThat(
            pathKey(selectedCandidate.entryPath ?? "") === pathKey(mainPath),
            "Nearest candidate entry differs from the selected main",
          );
          await verifyInstalledFile(
            mainPath,
            "Selected OXC parser main entry",
            3645,
            "164A44660EB797757B760CB945C082FD123A45A33274398EA6490790B2ED3EDE",
          );
        }
      }
    }

    if (
      hostAliasMayAffectResolution &&
      expectedParserIssuerAlias &&
      pathKey(expectedParserIssuerAlias) !== pathKey(expectedParserIssuer)
    ) {
      const aliasParser = await findNearestOxcAtIssuer(
        expectedParserIssuerAlias,
        "Raw Host parser issuer alias",
      );

      requireThat(
        aliasParser !== undefined &&
          parserSearch !== undefined &&
          selectedParserEntryPath !== undefined &&
          pathKey(aliasParser.root) === pathKey(parserSearch.root) &&
          pathKey(aliasParser.entryPath) === pathKey(selectedParserEntryPath),
        "Raw Host parser issuer alias does not select the same nearest parser package and main",
      );
      gaps.push(
        "Raw Host alias parser-main convergence does not prove alias-relative bindings.js, optional-package, local native, WASI, or applicable resolver-config selection; alias-to-binding receipt remains partial",
      );
    }

    let bindingsPath = "";

    if (selectedParserEntryPath) {
      try {
        bindingsPath = await realpath(join(dirname(selectedParserEntryPath), "bindings.js"));
      } catch (cause) {
        gaps.push("Adjacent OXC bindings.js is unavailable: " + errorText(cause));
      }
    }

    requireThat(bindingsPath.length > 0, "Adjacent OXC bindings.js path is unavailable");
    requireThat(
      pathKey(bindingsSelection.issuerPath) === pathKey(selectedParserEntryPath ?? ""),
      "Bindings issuer differs from selected parser entry",
    );
    requireThat(
      pathKey(bindingsSelection.entryPath ?? "") === pathKey(bindingsPath),
      "Bindings loader is not the exact adjacent bindings.js",
    );

    if (bindingsSelection.candidates.length !== 1)
      gaps.push("Bindings loader does not have one exact adjacent-file candidate");

    for (const candidate of bindingsSelection.candidates) {
      requireThat(
        candidate.disposition === "selected",
        "Adjacent bindings.js candidate is not selected",
      );
      requireThat(candidate.searchRank === 0, "Adjacent bindings.js candidate rank differs");
      requireThat(
        candidate.searchPath === "./bindings.js",
        "Bindings candidate is not the literal relative loader",
      );
      requireThat(
        pathKey(candidate.entryPath ?? "") === pathKey(bindingsPath),
        "Adjacent bindings.js candidate path differs",
      );
      requireThat(
        pathKey(candidate.packageRootPath ?? "") === pathKey(parserSearch?.root ?? ""),
        "Bindings loader package root differs from the selected parser",
      );
    }

    const parserEntryFile = selectedParserEntryPath
      ? await verifyInstalledFile(selectedParserEntryPath, "Selected OXC parser entry")
      : undefined;
    const bindingsLoaderFile = bindingsPath
      ? await verifyInstalledFile(
          bindingsPath,
          "Selected OXC bindings loader",
          29863,
          "8380312050403CB9FACF096ED135D6291316C4F1475092F8092C09A8647985D0",
        )
      : undefined;
    const parserEntryText = parserEntryFile ? new TextDecoder().decode(parserEntryFile.bytes) : "";
    const bindingsLoaderText = bindingsLoaderFile
      ? new TextDecoder().decode(bindingsLoaderFile.bytes)
      : "";

    const expectedLoaderFiles = {
      "parser-entry": {
        path: selectedParserEntryPath ?? "",
        relativePath: "src-js/index.js",
        bytes: 3645,
        sha256: "164A44660EB797757B760CB945C082FD123A45A33274398EA6490790B2ED3EDE",
      },
      "bindings-loader": {
        path: bindingsPath,
        relativePath: "src-js/bindings.js",
        bytes: 29863,
        sha256: "8380312050403CB9FACF096ED135D6291316C4F1475092F8092C09A8647985D0",
      },
    } as const;

    requireThat(
      bindingsSelection.loaderFiles.length === 2,
      "OXC loader receipt has extra or missing source files",
    );

    for (const role of ["parser-entry", "bindings-loader"] as const) {
      const expected = expectedLoaderFiles[role];
      const row = bindingsSelection.loaderFiles.find((file) => file.role === role);

      requireThat(
        row !== undefined && row.status === "observed",
        "Loader source file was not observed: " + role,
      );
      requireThat(
        row?.matchesReviewedSource === true,
        "Loader source did not match the reviewed exact source reference: " + role,
      );
      requireThat(
        pathKey(row?.path ?? "") === pathKey(expected.path),
        "Loader source path differs: " + role,
      );
      requireThat(
        row?.bytes === expected.bytes,
        "Loader source byte count differs from the reviewed pin: " + role,
      );
      requireThat(
        row?.sha256?.toUpperCase() === expected.sha256,
        "Loader source digest differs from the reviewed pin: " + role,
      );
      requireThat(
        row?.sourceReference?.classification === "reviewed-source-reference" &&
          row.sourceReference.relativePath === expected.relativePath &&
          row.sourceReference.expectedBytes === expected.bytes &&
          row.sourceReference.expectedSha256.toUpperCase() === expected.sha256,
        "Loader source reference differs from its fixed reviewed pin: " + role,
      );

      if (expected.path) {
        const checked = await verifyInstalledFile(
          expected.path,
          "OXC loader source " + role,
          expected.bytes,
          expected.sha256,
        );

        requireThat(
          checked !== undefined,
          "Loader source is not bound to the installed inventory: " + role,
        );
      }
    }

    requireThat(
      parserEntryText.includes('from "./bindings.js"') ||
        parserEntryText.includes("from './bindings.js'"),
      "Selected parser entry does not import its adjacent bindings.js",
    );
    requireThat(
      parserEntryText.includes("parseSyncBinding"),
      "Selected parser entry does not bind parseSync from the native loader",
    );

    const actualLoaderMarkers: Readonly<Record<string, boolean>> = {
      nativeOverride: bindingsLoaderText.includes("NAPI_RS_NATIVE_LIBRARY_PATH"),
      forceWasi: bindingsLoaderText.includes("NAPI_RS_FORCE_WASI"),
      wasiFlavor: bindingsLoaderText.includes("NAPI_RS_WASI_FLAVOR"),
      versionCheck: bindingsLoaderText.includes("NAPI_RS_ENFORCE_VERSION_CHECK"),
      versionCheckUsesParserVersion:
        typeof parserPackageIdentity?.manifestVersion === "string" &&
        bindingsLoaderText.includes(
          "bindingPackageVersion !== '" + parserPackageIdentity.manifestVersion + "'",
        ),
      wasiBinding: bindingsLoaderText.includes("@oxc-parser/binding-wasm32-wasi"),
      webcontainerFallback:
        bindingsLoaderText.includes("webcontainer-fallback.cjs") &&
        bindingsLoaderText.includes("webcontainer"),
      parseSyncBinding: parserEntryText.includes("parseSyncBinding"),
    };

    for (const [marker, present] of Object.entries(actualLoaderMarkers))
      requireThat(
        present && bindingsSelection.branchMarkers[marker] === present,
        "Observed loader branch marker differs from installed source: " + marker,
      );

    const expectedNativeInventory = expectedOxcNativeInventoryPackages(
      child.platform,
      child.architecture,
      child.processConfig.variables.shlib_suffix,
      child.processConfig.variables.node_target_type,
    );
    const expectedNativePackages =
      expectedNativeInventory.length === 1 ? expectedNativeInventory : [];
    const expectedNativeCandidateGroups = [
      ...expectedNativeInventory,
      "@oxc-parser/binding-wasm32-wasi",
    ];

    requireThat(
      expectedNativePackages.length === 1,
      "The independently expected native loader branch is not unique",
    );

    const childNativeInputs = child.loaderInputs;

    requireThat(
      childNativeInputs.NAPI_RS_NATIVE_LIBRARY_PATH === "absent",
      "Native-library override is present",
    );
    requireThat(
      child.processVersions.webcontainer === "absent",
      "Webcontainer fallback input is present",
    );
    requireThat(
      childNativeInputs.NAPI_RS_FORCE_WASI !== "true" &&
        childNativeInputs.NAPI_RS_FORCE_WASI !== "error",
      "NAPI_RS_FORCE_WASI selects or forces the WASI branch",
    );
    requireThat(
      !childNativeInputs.NAPI_RS_WASI_FLAVOR,
      "NAPI_RS_WASI_FLAVOR selects a WASI branch",
    );
    requireThat(
      childNativeInputs.NODE_OPTIONS === "absent",
      "Admitted child reports NODE_OPTIONS present",
    );
    requireThat(
      childNativeInputs.NODE_PATH === "absent",
      "Admitted child reports NODE_PATH present",
    );
    requireThat(
      childNativeInputs.BUN_OPTIONS === "absent",
      "Admitted child reports BUN_OPTIONS present",
    );
    const loaderEnvironment = observation.observed.resolverConfiguration.loaderEnvironment;

    requireThat(
      loaderEnvironment.NODE_OPTIONS === "absent",
      "Resolver census reports NODE_OPTIONS present",
    );
    requireThat(
      loaderEnvironment.NODE_PATH === "absent",
      "Resolver census reports NODE_PATH present",
    );
    requireThat(
      loaderEnvironment.BUN_OPTIONS === "absent",
      "Resolver census reports BUN_OPTIONS present",
    );
    requireThat(
      loaderEnvironment.NODE_OPTIONS === childNativeInputs.NODE_OPTIONS &&
        loaderEnvironment.NODE_PATH === childNativeInputs.NODE_PATH &&
        loaderEnvironment.BUN_OPTIONS === childNativeInputs.BUN_OPTIONS,
      "Child loader environment fields disagree across observations",
    );
    requireThat(
      observation.observerErrors.length === 0,
      "Fixture recorded passive observation errors",
    );

    const localNativeFiles = bindingsSelection.localNativeFiles;
    const localNativeFilesByName = new Map<
      string,
      { readonly canonicalPath: string; readonly bytes: number; readonly sha256: string }
    >();
    const localNativeNames = [
      ...new Set(
        expectedNativeInventory
          .map(
            (packageName) => "parser." + packageName.replace("@oxc-parser/binding-", "") + ".node",
          )
          .filter((name) => bindingsLoaderText.includes("./" + name)),
      ),
    ];
    const expectedLocalNames = [
      ...localNativeNames,
      ...(bindingsLoaderText.includes("parser.wasi.cjs") ? ["parser.wasi.cjs"] : []),
    ];

    requireThat(
      localNativeFiles.status === "observed",
      "Parser-local addon census is not complete",
    );
    requireThat(
      localNativeFiles.enumerationComplete,
      "Parser-local addon candidate enumeration did not finish",
    );
    requireThat(
      pathKey(localNativeFiles.directoryPath) === pathKey(dirname(bindingsPath)),
      "Parser-local addon directory is not independently derived from bindings.js",
    );
    requireThat(
      JSON.stringify(bindingsSelection.eligibleLocalNativeNames) ===
        JSON.stringify(localNativeNames),
      "Eligible local native names differ from the exact installed bindings.js source",
    );
    requireThat(
      JSON.stringify(localNativeFiles.candidateNames) === JSON.stringify(expectedLocalNames),
      "Local native and WASI candidates differ from the exact installed bindings.js source",
    );
    requireThat(
      localNativeFiles.entries.length === expectedLocalNames.length,
      "Local file status rows do not cover each source-derived candidate",
    );

    const expectedLocalNameSet = new Set(expectedLocalNames);

    for (const localFile of localNativeFiles.entries) {
      const name = localFile.name;

      requireThat(
        expectedLocalNameSet.has(name),
        "Local observation names a candidate outside the pinned source list",
      );
      requireThat(
        localFile.kind === (name === "parser.wasi.cjs" ? "wasi-fallback" : "native-addon"),
        "Local candidate kind differs from its source-derived name",
      );
      const expectedPath = join(dirname(bindingsPath), name);

      requireThat(
        pathKey(localFile.path) === pathKey(expectedPath),
        "Local candidate path differs from its literal source-derived filename",
      );
      let fileInfo;

      try {
        fileInfo = await lstat(expectedPath);
      } catch (cause) {
        if (!isMissingPath(cause))
          gaps.push(
            "Parser-local candidate cannot be inspected: " + expectedPath + ": " + errorText(cause),
          );
      }

      if (localFile.status === "absent") {
        requireThat(
          fileInfo === undefined,
          "Parser-local candidate is marked absent but exists: " + expectedPath,
        );
        requireThat(
          localFile.canonicalPath === null && localFile.bytes === null && localFile.sha256 === null,
          "Absent local candidate carries a file identity",
        );
        continue;
      }

      if (localFile.status === "error") {
        gaps.push("Parser-local candidate could not be observed: " + expectedPath);
        requireThat(
          localFile.canonicalPath === null,
          "Unreadable local candidate carries a canonical path",
        );
        continue;
      }

      requireThat(
        localFile.status === "observed",
        "Parser-local candidate status is invalid: " + expectedPath,
      );
      requireThat(
        fileInfo !== undefined && (fileInfo.isFile() || fileInfo.isSymbolicLink()),
        "Observed parser-local candidate is not a regular file: " + expectedPath,
      );
      if (!fileInfo || (!fileInfo.isFile() && !fileInfo.isSymbolicLink())) continue;

      let canonicalLocalPath: string;

      try {
        canonicalLocalPath = await realpath(expectedPath);
      } catch (cause) {
        gaps.push(
          "Parser-local candidate cannot be canonicalized: " +
            expectedPath +
            ": " +
            errorText(cause),
        );
        continue;
      }

      requireThat(
        pathKey(localFile.canonicalPath ?? "") === pathKey(canonicalLocalPath),
        "Parser-local canonical path differs: " + expectedPath,
      );
      const localFileBytes = await verifyInstalledFile(
        canonicalLocalPath,
        "Parser-local candidate " + name,
        localFile.bytes ?? undefined,
        localFile.sha256 ?? undefined,
      );

      if (localFileBytes) {
        localNativeFilesByName.set(name, {
          canonicalPath: canonicalLocalPath,
          bytes: localFileBytes.bytes.byteLength,
          sha256: sha256(localFileBytes.bytes),
        });
      }
    }

    const expectedLocalWasiPath = bindingsLoaderText.includes("parser.wasi.cjs")
      ? join(dirname(bindingsPath), "parser.wasi.cjs")
      : null;
    const nativeCacheObservation = observation.observed.nativeAddonCache;

    requireThat(
      (nativeCacheObservation.localWasiPath === null && expectedLocalWasiPath === null) ||
        (nativeCacheObservation.localWasiPath !== null &&
          expectedLocalWasiPath !== null &&
          pathKey(nativeCacheObservation.localWasiPath) === pathKey(expectedLocalWasiPath)),
      "Observed local WASI candidate path differs from the exact bindings.js source",
    );

    const nativeUse = observation.derived.nativeBindingUse;
    const nativeCache = observation.observed.nativeAddonCache;
    const wasiCacheKeys = observation.observed.wasiBindingCacheKeys;
    const wasiGroup = bindingsSelection.nativePackageCandidates.find(
      (group) => group.packageName === "@oxc-parser/binding-wasm32-wasi",
    );

    requireThat(wasiGroup !== undefined, "WASI optional-package group is missing");
    const nearestWasiCandidate = wasiGroup?.candidates[0];

    requireThat(
      wasiGroup?.nearestDisposition === (nearestWasiCandidate?.disposition ?? "absent"),
      "WASI nearest disposition differs from its candidate row",
    );
    const expectedWasiPackageRoots: string[] = [];

    if (wasiGroup && nearestWasiCandidate?.packageRootPath) {
      const expectedWasiSearchPath = packageSearchPathAtRank(
        bindingsPath,
        wasiGroup.packageName,
        nearestWasiCandidate.searchRank,
      );

      requireThat(
        expectedWasiSearchPath !== undefined &&
          pathKey(nearestWasiCandidate.searchPath) === pathKey(expectedWasiSearchPath),
        "WASI candidate search path is not independently derived from bindings.js",
      );

      if (expectedWasiSearchPath) {
        const canonicalWasiRoot = await realpath(expectedWasiSearchPath);

        requireThat(
          pathKey(canonicalWasiRoot) === pathKey(nearestWasiCandidate.packageRootPath),
          "WASI candidate package root differs from its derived search path",
        );
        expectedWasiPackageRoots.push(canonicalWasiRoot, expectedWasiSearchPath);
      }
    }

    requireThat(
      JSON.stringify(nativeCache.wasiPackageRoots) === JSON.stringify(expectedWasiPackageRoots),
      "Native cache WASI scope differs from the independently derived nearest candidate",
    );
    requireThat(
      nativeUse.classification === "derived-from-loader-branch-and-sealed-graph",
      "Native binding-use classification differs",
    );
    requireThat(
      nativeUse.status === "unique" ||
        (parserAliasMayAffectResolution && nativeUse.status === "unproved"),
      "Native binding use is unproved beyond the exact Host alias case",
    );
    requireThat(
      nativeUse.versionCheck === "match",
      "Native binding version check is not known to match",
    );
    requireThat(
      nativeUse.fallbackDisposition === "excluded" ||
        (parserAliasMayAffectResolution && nativeUse.fallbackDisposition === "unknown"),
      "WASI/version-check fallback is not excluded beyond the exact Host alias case",
    );
    requireThat(
      nativeUse.platformBranchStatus === "single-platform-variant",
      "Platform loader branch is not uniquely selected",
    );
    requireThat(
      nativeUse.localNativeInventoryComplete === true,
      "Loader-local native candidate inventory is not complete",
    );
    requireThat(nativeCache.status === "observed", "Same-child native addon cache is unavailable");
    requireThat(
      nativeCache.enumerationComplete,
      "Same-child native addon cache enumeration is incomplete",
    );
    requireThat(
      nativeCache.api === "createRequire(import.meta.url).cache",
      "Native cache API differs",
    );
    requireThat(
      JSON.stringify(nativeCache.wasiBindingCacheKeys) === JSON.stringify(wasiCacheKeys),
      "WASI cache keys differ across observation fields",
    );
    requireThat(
      new Set(wasiCacheKeys).size === wasiCacheKeys.length,
      "WASI cache keys contain duplicates",
    );
    requireThat(
      wasiCacheKeys.length === 0,
      "A WASI binding is present in the same-child require cache",
    );

    for (const key of wasiCacheKeys) {
      const keyPath = resolve(key.split("?")[0] ?? key);
      const scopedToPackage = nativeCache.wasiPackageRoots.some((scopePath) =>
        isWithinDirectory(resolve(scopePath), keyPath),
      );
      const scopedToLocal =
        nativeCache.localWasiPath !== null &&
        pathKey(keyPath) === pathKey(nativeCache.localWasiPath);

      requireThat(
        scopedToPackage || scopedToLocal,
        "WASI cache key is outside its independently recorded package/local scope",
      );
    }

    const selectedNativePackage = nativeUse.package;
    const selectionBasis = nativeUse.selectionBasis;

    if (!selectedNativePackage || !selectionBasis)
      throw new TypeError("Selected native binding cache identity or selection basis is missing");

    const basisPackage = selectionBasis.package;
    const selectionPackageRoot = selectionBasis.packageRootPath;

    if (!basisPackage || !selectionPackageRoot)
      throw new TypeError("Selected native basis has no package manifest identity or root");

    requireThat(
      (expectedNativePackages.includes(selectedNativePackage?.manifestName ?? "") &&
        selectionBasis.kind === "optional-package-main") ||
        (selectedNativePackage?.manifestName === "oxc-parser" &&
          selectionBasis.kind === "loader-relative-local"),
      "Selected binding package does not match the child's platform/config inputs",
    );
    requireThat(
      JSON.stringify(
        bindingsSelection.nativePackageCandidates.map((group) => group.packageName),
      ) === JSON.stringify(expectedNativeCandidateGroups),
      "Native optional-package candidates differ from the exact child platform/loader branches",
    );

    for (const group of bindingsSelection.nativePackageCandidates) {
      requireThat(
        group.nearestDisposition === (group.candidates[0]?.disposition ?? "absent"),
        "Optional-package nearest disposition differs from its ordered candidate rows: " +
          group.packageName,
      );

      for (let index = 1; index < group.candidates.length; index++)
        requireThat(
          group.candidates[index - 1]!.searchRank < group.candidates[index]!.searchRank,
          "Optional-package candidate rows are not in issuer search order: " + group.packageName,
        );
    }

    const selectedNativePath = nativeUse.canonicalNativePath ?? "";

    requireThat(isAbsolute(selectionBasis.path), "Selected native basis path is not absolute");
    requireThat(
      pathKey(selectionBasis.path) === pathKey(selectedNativePath),
      "Selected native basis path differs from the native-use path",
    );
    requireThat(selectionPackageRoot.length > 0, "Selected native basis has no package root");
    requireThat(
      selectedNativePackage !== null &&
        pathKey(selectionPackageRoot) === pathKey(selectedNativePackage.rootPath) &&
        pathKey(basisPackage.rootPath) === pathKey(selectedNativePackage.rootPath) &&
        pathKey(basisPackage.manifestPath) === pathKey(selectedNativePackage.manifestPath) &&
        basisPackage.manifestName === selectedNativePackage.manifestName &&
        basisPackage.manifestVersion === selectedNativePackage.manifestVersion &&
        basisPackage.manifestBytes === selectedNativePackage.manifestBytes &&
        basisPackage.manifestSha256.toLowerCase() ===
          selectedNativePackage.manifestSha256.toLowerCase(),
      "Selected native basis package identity differs from the cache package identity",
    );
    const matchingSelectionCandidates = bindingsSelection.nativeSelectionCandidates.filter(
      (candidate) => {
        const kindSpecificMatch =
          candidate.kind === "optional-package-main" &&
          selectionBasis.kind === "optional-package-main"
            ? candidate.packageName === selectionBasis.packageName &&
              candidate.searchRank === selectionBasis.searchRank &&
              candidate.manifestMain === selectionBasis.manifestMain
            : candidate.kind === "loader-relative-local" &&
                selectionBasis.kind === "loader-relative-local"
              ? candidate.candidateName === selectionBasis.candidateName
              : false;

        return (
          kindSpecificMatch &&
          pathKey(candidate.path) === pathKey(selectionBasis.path) &&
          candidate.packageRootPath !== null &&
          pathKey(candidate.packageRootPath) === pathKey(selectionPackageRoot) &&
          candidate.package !== null &&
          candidate.package !== undefined &&
          candidate.package.manifestName === basisPackage.manifestName &&
          candidate.package.manifestVersion === basisPackage.manifestVersion &&
          candidate.package.manifestBytes === basisPackage.manifestBytes &&
          candidate.package.manifestSha256.toLowerCase() ===
            basisPackage.manifestSha256.toLowerCase()
        );
      },
    );

    requireThat(
      matchingSelectionCandidates.length === 1,
      "Native basis does not match one exact source-derived selection candidate",
    );

    let expectedNativeMainPath = "";
    let selectedNativeRoot = "";
    let selectedNativeName = "";

    if (selectedNativePackage && selectionBasis.kind === "optional-package-main") {
      selectedNativeName = selectionBasis.packageName ?? "";
      requireThat(
        expectedNativePackages.includes(selectedNativeName),
        "Selected optional package name does not match child platform/config inputs",
      );
      requireThat(
        selectedNativePackage.manifestName === selectedNativeName,
        "Selected optional package identity name differs",
      );
      const nativeGroup = bindingsSelection.nativePackageCandidates.find(
        (group) => group.packageName === selectedNativeName,
      );

      requireThat(
        nativeGroup !== undefined,
        "Selected optional package is absent from the exact loader-relative candidate groups",
      );
      const nativeSearch = nativeGroup
        ? await findNearestPackageCandidate(
            bindingsPath,
            nativeGroup.packageName,
            nativeGroup.candidates,
            "Selected native optional package",
            "selected",
          )
        : undefined;

      requireThat(
        nativeSearch !== undefined,
        "Selected optional package was not independently found from bindings.js",
      );

      if (nativeSearch && nativeGroup) {
        selectedNativeRoot = nativeSearch.root;
        requireThat(
          pathKey(nativeSearch.root) === pathKey(selectionPackageRoot),
          "Selected optional package root differs from the nearest candidate",
        );
        requireThat(
          pathKey(nativeSearch.root) === pathKey(selectedNativePackage.rootPath),
          "Selected optional package root differs from cache identity",
        );
        requireThat(
          selectionBasis.searchRank === nativeSearch.rank,
          "Selected optional package search rank differs",
        );
        requireThat(
          nativeGroup.nearestDisposition === "selected",
          "Native package group does not select its nearest candidate",
        );
        const selectedCandidate = nativeGroup.candidates.find(
          (candidate) => candidate.searchRank === nativeSearch.rank,
        );

        requireThat(
          selectedCandidate?.disposition === "selected",
          "Nearest optional package candidate is not selected",
        );
        requireThat(
          selectedCandidate?.package !== null && selectedCandidate?.package !== undefined,
          "Nearest optional package candidate has no manifest identity",
        );

        const verifiedBinding = await verifyPackageIdentity(
          selectedNativePackage,
          nativeSearch.root,
          selectedNativeName,
          "Selected native optional package",
        );

        requireThat(
          basisPackage.manifestName === selectedNativePackage.manifestName &&
            basisPackage.manifestVersion === selectedNativePackage.manifestVersion &&
            basisPackage.manifestSha256.toLowerCase() ===
              selectedNativePackage.manifestSha256.toLowerCase(),
          "Native selection basis manifest differs from the admitted package identity",
        );
        requireThat(
          nativeUse.bindingVersion === selectedNativePackage.manifestVersion,
          "Derived binding version differs from its manifest",
        );
        requireThat(
          nativeUse.parserVersion === parserPackageIdentity?.manifestVersion,
          "Derived parser version differs from nearest parser manifest",
        );
        requireThat(
          nativeUse.bindingVersion === nativeUse.parserVersion,
          "Native binding and parser versions differ",
        );
        requireThat(
          selectedNativePackage.manifestVersion === "0.149.0",
          "Selected optional binding version differs from the reviewed parser version",
        );

        if (
          selectedNativeName === "@oxc-parser/binding-win32-x64-msvc" &&
          child.platform === "win32" &&
          child.architecture === "x64"
        ) {
          requireThat(
            selectedNativePackage.manifestBytes === 820,
            "Windows x64 binding manifest byte count differs from its reviewed pin",
          );
          requireThat(
            selectedNativePackage.manifestSha256.toUpperCase() ===
              "21ECBB0F88AAAD26CD70565A6D7A45A0C46087CADE86D953253789661A241529",
            "Windows x64 binding manifest digest differs from its reviewed pin",
          );
          requireThat(
            verifiedBinding?.manifest.main === "parser.win32-x64-msvc.node",
            "Windows x64 binding manifest main differs from its reviewed pin",
          );
        }

        const bindingMain = verifiedBinding?.manifest.main;

        requireThat(
          typeof bindingMain === "string" && bindingMain.toLowerCase().endsWith(".node"),
          "Selected optional package main is not a direct native addon; wrapper loader shape remains unproved",
        );

        if (typeof bindingMain === "string" && bindingMain.toLowerCase().endsWith(".node")) {
          const lexicalMain = resolve(nativeSearch.root, bindingMain);

          requireThat(
            isWithinDirectory(nodeModulesRoot, lexicalMain),
            "Selected native package main leaves admitted node_modules",
          );
          requireThat(
            isWithinDirectory(nativeSearch.root, lexicalMain),
            "Selected native package main leaves the selected package",
          );
          expectedNativeMainPath = await realpath(lexicalMain);
          requireThat(
            isWithinDirectory(nativeSearch.root, expectedNativeMainPath),
            "Selected native package main escapes its package root",
          );
          requireThat(
            pathKey(selectedCandidate?.entryPath ?? "") === pathKey(expectedNativeMainPath) &&
              selectedCandidate?.manifestMain === bindingMain,
            "Nearest optional package candidate main differs from its actual manifest",
          );
          const exactMainRows = bindingsSelection.nativePackageMainPaths.filter(
            (candidate) =>
              candidate.packageName === selectedNativeName &&
              candidate.searchRank === nativeSearch.rank &&
              pathKey(candidate.path) === pathKey(expectedNativeMainPath) &&
              candidate.searchRank === selectionBasis.searchRank &&
              pathKey(candidate.packageRootPath) === pathKey(nativeSearch.root) &&
              candidate.manifestMain === bindingMain &&
              candidate.manifestMain === selectionBasis.manifestMain &&
              candidate.package.manifestSha256.toLowerCase() ===
                selectedNativePackage.manifestSha256.toLowerCase(),
          );

          requireThat(
            exactMainRows.length === 1,
            "Exact optional package main is missing or ambiguous in the sealed candidate set",
          );
          requireThat(
            pathKey(selectionBasis.path) === pathKey(expectedNativeMainPath),
            "Native selection basis does not equal the canonical manifest main",
          );
          await verifyInstalledFile(
            expectedNativeMainPath,
            "Selected native package manifest main",
          );
        }
      }
    } else if (selectedNativePackage && selectionBasis.kind === "loader-relative-local") {
      selectedNativeRoot = await realpath(parserSearch?.root ?? "");
      selectedNativeName = selectedNativePackage.manifestName;
      requireThat(
        pathKey(selectedNativeRoot) === pathKey(parserSearch?.root ?? ""),
        "Local native package root differs from selected OXC parser",
      );
      requireThat(
        pathKey(selectedNativeRoot) === pathKey(selectionPackageRoot),
        "Local native selection basis root differs",
      );
      requireThat(
        pathKey(selectedNativeRoot) === pathKey(selectedNativePackage.rootPath),
        "Local native package identity differs from OXC parser",
      );
      requireThat(
        pathKey(dirname(selectionBasis.path)) === pathKey(dirname(bindingsPath)),
        "Loader-relative native path is not beside bindings.js",
      );
      const localName = basename(selectionBasis.path);

      requireThat(
        selectionBasis.candidateName === localName,
        "Local native selection basis filename differs",
      );
      requireThat(
        localNativeFiles.candidateNames.includes(localName),
        "Local native selection is outside the pinned loader-relative candidate list",
      );
      requireThat(
        localName.toLowerCase().endsWith(".node"),
        "Loader-relative native selection is not a .node file",
      );
      const localFile = localNativeFilesByName.get(localName);

      requireThat(
        localFile !== undefined,
        "Selected local native file is absent from the independently read local candidate set",
      );

      if (localFile) {
        requireThat(
          pathKey(localFile.canonicalPath) === pathKey(selectionBasis.path),
          "Selected local native candidate path differs",
        );
        expectedNativeMainPath = localFile.canonicalPath;
      }

      requireThat(
        nativeUse.bindingVersion === parserPackageIdentity?.manifestVersion,
        "Local native and parser versions differ",
      );
    } else {
      gaps.push(
        "Native selection basis is outside the reviewed optional-main or loader-local cases",
      );
    }

    requireThat(
      selectedNativePackage !== null &&
        basisPackage.manifestName === selectedNativePackage.manifestName &&
        basisPackage.manifestVersion === selectedNativePackage.manifestVersion,
      "Native selection basis does not retain the selected package manifest identity",
    );

    const nativePath = selectedNativePath;

    requireThat(
      nativePath.length > 0 &&
        isAbsolute(nativePath) &&
        isWithinDirectory(selectedNativeRoot || selectionPackageRoot, resolve(nativePath)),
      "Loaded native addon is outside the exact selected package root",
    );
    const canonicalNativePath = nativePath.length > 0 ? await realpath(nativePath) : "";

    requireThat(
      pathKey(canonicalNativePath) === pathKey(nativePath),
      "Loaded native path is not canonical",
    );
    requireThat(
      expectedNativeMainPath.length > 0 &&
        pathKey(expectedNativeMainPath) === pathKey(canonicalNativePath),
      "Loaded native addon does not equal the selected package main or exact loader-local candidate",
    );

    const cacheMatches = nativeCache.entries.filter(
      (entry) => entry.cacheKey === nativeUse.cacheRecordKey,
    );

    requireThat(
      cacheMatches.length === 1,
      "Native selection key does not identify one same-child cache record",
    );
    const cacheEntry = cacheMatches[0];

    if (cacheEntry) {
      requireThat(cacheEntry.loaded, "Selected native cache record is not loaded");
      requireThat(
        cacheEntry.exportNames.includes("parseSync"),
        "Selected native cache exports do not include parseSync",
      );
      requireThat(
        pathKey(cacheEntry.canonicalFilePath ?? "") === pathKey(canonicalNativePath),
        "Native cache canonical path differs",
      );
      requireThat(
        pathKey(cacheEntry.moduleFilename ?? "") === pathKey(canonicalNativePath),
        "Native cache module filename differs",
      );
      requireThat(
        cacheEntry.fileBytes !== null && cacheEntry.fileBytes > 0,
        "Native addon file has no observed bytes",
      );
      requireThat(
        cacheEntry.package !== null,
        "Selected native cache record lacks a package identity",
      );

      if (cacheEntry.package && selectedNativePackage) {
        requireThat(
          pathKey(cacheEntry.package.rootPath) === pathKey(selectedNativePackage.rootPath) &&
            cacheEntry.package.manifestSha256.toLowerCase() ===
              selectedNativePackage.manifestSha256.toLowerCase(),
          "Same-child cache package identity differs from the exact selected binding package",
        );
        await verifyPackageIdentity(
          cacheEntry.package,
          selectedNativePackage.rootPath,
          selectedNativePackage.manifestName,
          "Native cache package",
        );
      }

      await verifyInstalledFile(
        canonicalNativePath,
        "Selected native addon",
        cacheEntry.fileBytes ?? undefined,
        cacheEntry.fileSha256 ?? undefined,
      );
    }

    const exactSelectionRows = nativeCache.entries.filter(
      (entry) =>
        entry.loaded &&
        pathKey(entry.canonicalFilePath ?? "") === pathKey(canonicalNativePath) &&
        entry.package !== null &&
        selectedNativePackage !== null &&
        pathKey(entry.package.rootPath) === pathKey(selectedNativePackage.rootPath) &&
        entry.package.manifestSha256.toLowerCase() ===
          selectedNativePackage.manifestSha256.toLowerCase(),
    );

    requireThat(
      exactSelectionRows.length === 1,
      "Selected native main has multiple or missing same-child cache records for its exact package identity",
    );

    const allowedWasiRoots = nativeCache.wasiPackageRoots;

    for (const key of wasiCacheKeys) {
      const keyPath = resolve(key.split("?")[0] ?? key);

      requireThat(
        allowedWasiRoots.some((scopePath) => isWithinDirectory(resolve(scopePath), keyPath)) ||
          (nativeCache.localWasiPath !== null &&
            pathKey(keyPath) === pathKey(nativeCache.localWasiPath)),
        "WASI cache key is outside its retained package/local scope",
      );
    }

    requireThat(
      wasiCacheKeys.length === 0,
      "A scoped WASI binding cache record prevents native-only proof",
    );

    resolverAnchorInputs = [
      {
        role: "fixture",
        path: join(input.application, "express-native-runtime.mjs"),
        classification: "observed",
      },
      {
        role: "hosting-public-root-entry",
        path: publicRootRow?.resolvedPath ?? "",
        classification: "observed",
      },
      {
        role: "hosting-public-root-import-path",
        path: publicRootRow?.importPath ?? "",
        classification: "observed",
      },
      {
        role: "hosting-express-node-entry",
        path: publicExpressNodeRow?.resolvedPath ?? "",
        classification: "observed",
      },
      {
        role: "hosting-express-node-import-path",
        path: publicExpressNodeRow?.importPath ?? "",
        classification: "observed",
      },
      {
        role: "hosting-node-entry",
        path: publicNodeRow?.resolvedPath ?? "",
        classification: "observed",
      },
      {
        role: "hosting-node-import-path",
        path: publicNodeRow?.importPath ?? "",
        classification: "observed",
      },
      {
        role: "express-entry",
        path: publicImports.express.resolvedPath,
        classification: "observed",
      },
      { role: "parser-issuer", path: expectedParserIssuer, classification: "derived" },
      {
        role: "parser-issuer-import-alias",
        path: expectedParserIssuerAlias,
        classification: "derived",
      },
      { role: "bindings-loader", path: bindingsPath, classification: "derived" },
    ];
  } catch (cause) {
    gaps.push("Parent receipt validation could not finish: " + errorText(cause));
  }

  let resolverEvidence: unknown = { status: "not-validated" };

  try {
    if (input.observation) {
      resolverEvidence = await verifyHostParserResolverConfiguration({
        observation: input.observation,
        executorKind: input.executor.kind,
        admission,
        command: input.command,
        expectedAnchors: resolverAnchorInputs,
      });
    } else {
      gaps.push("Resolver configuration cannot be qualified without the child observation");
      resolverEvidence = { status: "partial", gaps: ["child observation is missing"] };
    }

    const resolverGaps =
      hostParserIsRecord(resolverEvidence) && Array.isArray(resolverEvidence.gaps)
        ? resolverEvidence.gaps.filter((gap): gap is string => typeof gap === "string")
        : ["Resolver configuration validator returned no structured result"];

    gaps.push(...resolverGaps);
  } catch (cause) {
    gaps.push("Resolver configuration validation could not finish: " + errorText(cause));
  }

  const complete = gaps.length === 0;
  const receiptFileName = input.evidencePrefix + "-host-parser-observation.json";
  const receiptText =
    JSON.stringify(
      {
        schema: "hesperia-host-parser-parent-validation-v1",
        status: complete ? "complete" : "partial",
        scope: "admitted-host-path-resolver-and-native-cache",
        caseId: input.executorCase.caseId,
        mode: input.mode,
        descriptorSha256: admission.descriptorSha256,
        consumerRoot: admission.root,
        nodeModulesRoot: admission.nodeModulesRoot,
        nodeModulesInventorySha256: admission.descriptor.nodeModules.inventorySha256,
        nodeModulesInventoryFileSha256: inventoryFileSha256,
        executorPin: executorPinEvidence,
        sourcePackageRoot: admission.sourcePackageRoot,
        sourcePackageManifestSha256: admission.sourcePackageManifestSha256,
        application: input.application,
        capturedBuildDirectory: input.buildDirectory,
        commandJournal: commandJournal
          ? {
              fileName: commandJournal.fileName,
              bytes: commandJournal.bytes.byteLength,
              sha256: commandJournal.sha256,
              pid: commandJournal.record.pid,
              cwd: commandJournal.record.cwd,
              argv: commandJournal.record.argv,
              exitCode: commandJournal.record.exitCode,
              stdoutSha256: sha256(new TextEncoder().encode(commandJournal.record.stdout)),
              stderrSha256: sha256(new TextEncoder().encode(commandJournal.record.stderr)),
            }
          : null,
        resolverEvidence,
        observation: input.observation,
        gaps,
      },
      null,
      2,
    ) + "\n";
  const receiptBytes = new TextEncoder().encode(receiptText);
  const receiptSha256 = sha256(receiptBytes);

  await guardedOperation(privateTestGuard, () =>
    createAdmittedEvidenceFile(admission, receiptFileName, receiptText),
  );

  admittedHostParserEvidenceFiles.push({
    receiptFileName,
    receiptBytes: receiptBytes.byteLength,
    receiptSha256,
    journalFileName: commandJournal?.fileName ?? null,
    journalBytes: commandJournal?.bytes.byteLength ?? null,
    journalSha256: commandJournal?.sha256 ?? null,
    caseId: input.executorCase.caseId,
    mode: input.mode,
  });

  expect(gaps).toEqual([]);

  return "admitted-composite";
}

async function verifyAdmittedHostParserEvidence(
  admission: AdmittedConsumer,
): Promise<readonly Record<string, unknown>[]> {
  const retained: Record<string, unknown>[] = [];

  for (const entry of admittedHostParserEvidenceFiles) {
    if (!/^[a-z0-9-]+-host-parser-observation\.json$/i.test(entry.receiptFileName))
      throw new Error("Retained Host/parser receipt file name is outside its fixed form");

    const receiptBytes = await readFile(join(admission.evidenceDirectory, entry.receiptFileName));
    const receiptSha256 = sha256(receiptBytes);

    if (receiptBytes.byteLength !== entry.receiptBytes || receiptSha256 !== entry.receiptSha256)
      throw new Error(
        "Retained Host/parser receipt changed before final custody verification: " +
          entry.receiptFileName,
      );

    const receipt = JSON.parse(new TextDecoder().decode(receiptBytes)) as {
      readonly schema?: unknown;
      readonly caseId?: unknown;
      readonly mode?: unknown;
      readonly status?: unknown;
      readonly commandJournal?: {
        readonly fileName?: unknown;
        readonly bytes?: unknown;
        readonly sha256?: unknown;
        readonly pid?: unknown;
        readonly cwd?: unknown;
        readonly argv?: unknown;
        readonly stdoutSha256?: unknown;
        readonly stderrSha256?: unknown;
      } | null;
    };

    if (receipt.schema !== "hesperia-host-parser-parent-validation-v1")
      throw new Error("Retained Host/parser receipt schema changed: " + entry.receiptFileName);

    if (receipt.caseId !== entry.caseId || receipt.mode !== entry.mode)
      throw new Error(
        "Retained Host/parser receipt case or mode changed: " + entry.receiptFileName,
      );

    let journalSummary: Record<string, unknown> | null = null;

    if (entry.journalFileName) {
      if (!/^command-\d{3,}\.json$/.test(entry.journalFileName))
        throw new Error("Retained command journal name is outside its fixed form");

      const receiptJournal = receipt.commandJournal;

      if (!receiptJournal) throw new Error("Host/parser receipt has no command journal identity");
      const journalBytes = await readFile(join(admission.evidenceDirectory, entry.journalFileName));
      const journalSha256 = sha256(journalBytes);

      if (
        journalBytes.byteLength !== entry.journalBytes ||
        journalSha256 !== entry.journalSha256 ||
        receiptJournal.fileName !== entry.journalFileName ||
        receiptJournal.bytes !== journalBytes.byteLength ||
        receiptJournal.sha256 !== journalSha256
      )
        throw new Error(
          "Retained command journal changed before final custody verification: " +
            entry.journalFileName,
        );

      const journal = JSON.parse(new TextDecoder().decode(journalBytes)) as {
        readonly pid?: unknown;
        readonly cwd?: unknown;
        readonly argv?: unknown;
        readonly stdout?: unknown;
        readonly stderr?: unknown;
      };

      if (
        journal.pid !== receiptJournal.pid ||
        journal.cwd !== receiptJournal.cwd ||
        JSON.stringify(journal.argv) !== JSON.stringify(receiptJournal.argv) ||
        typeof journal.stdout !== "string" ||
        typeof journal.stderr !== "string" ||
        sha256(new TextEncoder().encode(journal.stdout)) !== receiptJournal.stdoutSha256 ||
        sha256(new TextEncoder().encode(journal.stderr)) !== receiptJournal.stderrSha256
      )
        throw new Error("Final command journal content no longer matches its Host/parser receipt");

      journalSummary = {
        fileName: entry.journalFileName,
        bytes: journalBytes.byteLength,
        sha256: journalSha256,
        pid: journal.pid,
      };
    } else if (entry.journalBytes !== null || entry.journalSha256 !== null) {
      throw new Error("Host/parser evidence ledger has a partial command journal identity");
    }

    retained.push({
      receiptFileName: entry.receiptFileName,
      receiptBytes: receiptBytes.byteLength,
      receiptSha256,
      status: receipt.status,
      caseId: entry.caseId,
      mode: entry.mode,
      commandJournal: journalSummary,
    });
  }

  return retained;
}

async function readAeoliaInstallSpec(): Promise<{
  readonly dependency: string;
  readonly override: string;
}> {
  const dependency = await readPinnedAeoliaVersion(packageRoot);
  const manifestSource = await readFile(join(packageRoot, "package.json"), "utf8");
  const manifest = JSON.parse(manifestSource) as {
    readonly overrides?: Readonly<Record<string, unknown>>;
  };
  const override = manifest.overrides?.aeolia;

  if (override === undefined || override === dependency)
    return { dependency, override: dependency };

  if (typeof override !== "string" || !override.startsWith("file:"))
    throw new TypeError(
      "The root Aeolia override must be its exact version or a local file archive",
    );

  const configuredPath = override.slice("file:".length);

  if (configuredPath.length === 0 || configuredPath.includes("*") || configuredPath.includes("?"))
    throw new TypeError("The root Aeolia file override must name one local file");

  const localPath = override.startsWith("file://")
    ? fileURLToPath(override)
    : isAbsolute(configuredPath)
      ? configuredPath
      : resolve(packageRoot, configuredPath);
  const archivePath = await realpath(localPath);

  if (!(await stat(archivePath)).isFile())
    throw new TypeError("The root Aeolia file override must resolve to a regular file");

  if (!archivePath.toLowerCase().endsWith(".tgz"))
    throw new TypeError("The root Aeolia local override must name a tarball archive");

  return { dependency, override: pathToFileURL(archivePath).href };
}

async function prepareNodeFrameworkTypes(
  workspace: string,
  setup: SetupGuard,
  admission?: AdmittedConsumer,
): Promise<void> {
  const config = JSON.parse(
    await readFile(
      join(import.meta.dir, "fixtures", "express-native-consumer-tsconfig.json"),
      "utf8",
    ),
  ) as { readonly compilerOptions: Record<string, unknown>; files: string[] };

  if (usesNodeFrameworkProfile(admission)) {
    for (const fixture of nodeFrameworkFixtureFiles) {
      await guardedOperation(setup, () =>
        copyFile(join(import.meta.dir, "fixtures", fixture), join(workspace, fixture)),
      );
    }
  } else {
    config.files = ["express-native-consumer-types.ts", "hosting-node-build.ts"];
  }

  await guardedOperation(setup, () =>
    writeFile(
      join(workspace, "tsconfig.express-native-consumer.json"),
      JSON.stringify(config, null, 2) + "\n",
    ),
  );
}

async function prepareH3ConsumerTypes(
  workspace: string,
  setup: SetupGuard,
  profiles: readonly ("node" | "bun")[],
): Promise<void> {
  const fixtureRoot = join(import.meta.dir, "fixtures");

  await guardedOperation(setup, () =>
    copyFile(join(fixtureRoot, "hosting-h3-build.ts"), join(workspace, "hosting-h3-build.ts")),
  );

  for (const profile of profiles) {
    for (const fixture of [
      "h3-" + profile + "-consumer-types.ts",
      "h3-" + profile + "-native-runtime.mjs",
      "h3-" + profile + "-native-consumer-tsconfig.json",
    ])
      await guardedOperation(setup, () =>
        copyFile(join(fixtureRoot, fixture), join(workspace, fixture)),
      );
  }
}

async function prepareElysiaTypes(
  workspace: string,
  setup: SetupGuard,
  admission?: AdmittedConsumer,
): Promise<void> {
  if (!usesElysiaProfile(admission)) return;

  const inherited = JSON.parse(
    await readFile(
      join(import.meta.dir, "fixtures", "express-native-consumer-tsconfig.json"),
      "utf8",
    ),
  ) as { readonly compilerOptions: Readonly<Record<string, unknown>> };

  for (const fixture of elysiaFixtureFiles) {
    await guardedOperation(setup, () =>
      copyFile(join(import.meta.dir, "fixtures", fixture), join(workspace, fixture)),
    );
  }

  await guardedOperation(setup, () =>
    writeFile(
      join(workspace, "tsconfig.elysia-consumer.json"),
      JSON.stringify(
        {
          compilerOptions: { ...inherited.compilerOptions, types: ["node", "bun"] },
          files: elysiaFixtureFiles,
        },
        null,
        2,
      ) + "\n",
    ),
  );
}

async function createInstalledWorkspace(setup: {
  readonly signal: AbortSignal;
  readonly deadlineAt: number;
}): Promise<string> {
  assertSetupActive(setup.signal, setup.deadlineAt);

  const n22DriftReceipt = selectedN22DriftReceipt();

  const descriptorEntries: {
    readonly profile: "Express" | "H3 Node" | "H3 Bun";
    readonly path: string | undefined;
    readonly sha256: string | undefined;
  }[] = [
    {
      profile: "Express",
      path: process.env.HESPERIA_EXPRESS_ADMITTED_CONSUMER,
      sha256: process.env.HESPERIA_EXPRESS_ADMITTED_CONSUMER_SHA256,
    },
    {
      profile: "H3 Node",
      path: process.env.HESPERIA_H3_NODE_ADMITTED_CONSUMER,
      sha256: process.env.HESPERIA_H3_NODE_ADMITTED_CONSUMER_SHA256,
    },
    {
      profile: "H3 Bun",
      path: process.env.HESPERIA_H3_BUN_ADMITTED_CONSUMER,
      sha256: process.env.HESPERIA_H3_BUN_ADMITTED_CONSUMER_SHA256,
    },
  ];

  const descriptorSelections = descriptorEntries.filter(
    (selection) => selection.path !== undefined || selection.sha256 !== undefined,
  );

  if (descriptorSelections.length > 1)
    throw new Error("Select one admitted-consumer profile for the installed HTTP owner");

  const descriptorSelection = descriptorSelections[0];

  if (descriptorSelection) {
    if (descriptorSelection.path === undefined || descriptorSelection.sha256 === undefined)
      throw new Error(
        descriptorSelection.profile + " admission requires both descriptor path and SHA-256 values",
      );

    return createAdmittedWorkspace(
      setup,
      descriptorSelection.path,
      descriptorSelection.sha256,
      descriptorSelection.profile,
      n22DriftReceipt,
    );
  }

  const workspace = await mkdtemp(join(tmpdir(), "hesperia-hosting-installed-http-"));

  installedWorkspace = workspace;
  installedModuleRoot = workspace;

  try {
    const tarballs = {
      hesperia: await pack(workspace, resolve(packageRoot, "packages/hesperia"), setup),
      compiler: await pack(workspace, resolve(packageRoot, "packages/compiler"), setup),
      grpc: await pack(workspace, resolve(packageRoot, "packages/grpc"), setup),
      hosting: await pack(workspace, resolve(packageRoot, "packages/hosting"), setup),
      tooling: await pack(workspace, resolve(packageRoot, "packages/tooling"), setup),
    };
    const carrierArchives =
      process.platform === "win32"
        ? await guardedOperation(setup, () =>
            Promise.all(
              (
                [
                  ["hesperia", tarballs.hesperia],
                  ["@hesperia/hosting", tarballs.hosting],
                ] as const
              ).map(async ([packagePath, archive]) => ({
                packagePath,
                archive,
                sha256: sha256(await readFile(archive)),
              })),
            ),
          )
        : undefined;
    const grpcArchive =
      process.platform === "win32"
        ? {
            packagePath: "@hesperia/grpc",
            archive: tarballs.grpc,
            sha256: await guardedOperation(setup, async () =>
              sha256(await readFile(tarballs.grpc)),
            ),
          }
        : undefined;
    const aeolia = await readAeoliaInstallSpec();
    const reviewed = await guardedOperation(setup, async () =>
      realpath(await previewArchive(packageRoot, aeolia.dependency)),
    );

    expect(aeolia.override).toBe(pathToFileURL(reviewed).href);
    const aeoliaArchive =
      process.platform === "win32"
        ? {
            packagePath: "aeolia",
            archive: reviewed,
            sha256: await guardedOperation(setup, async () => sha256(await readFile(reviewed))),
          }
        : undefined;

    await writeFile(
      join(workspace, "package.json"),
      JSON.stringify(
        {
          name: "hesperia-hosting-installed-http-consumer",
          private: true,
          type: "module",
          dependencies: {
            aeolia: aeolia.dependency,
            hesperia: tarballs.hesperia,
            "@hesperia/compiler": tarballs.compiler,
            "@hesperia/grpc": tarballs.grpc,
            "@connectrpc/connect": "2.2.0",
            "@bufbuild/protobuf": "2.16.0",
            "@hesperia/hosting": tarballs.hosting,
            "@hesperia/tooling": tarballs.tooling,
            express: expressVersions.express,
            ...nodeFrameworkVersions,
            ...h3RuntimeVersions,
            ...elysiaVersions,
            hono: installedHonoVersion,
          },
          devDependencies: {
            "@types/express": expressVersions["@types/express"],
            ...h3BunTypes,
            "bun-types": elysiaDeclarationVersions["bun-types"],
          },
          overrides: {
            // Bun resolves the archive override as a filesystem path on Windows.
            aeolia: reviewed.replaceAll("\\", "/"),
            hesperia: tarballs.hesperia,
            "@hesperia/compiler": tarballs.compiler,
            "@hesperia/grpc": tarballs.grpc,
            "@hesperia/hosting": tarballs.hosting,
            "@hesperia/tooling": tarballs.tooling,
            ...expressVersions,
            ...nodeFrameworkVersions,
            ...h3RuntimeVersions,
            ...h3BunTypes,
            ...elysiaVersions,
            hono: installedHonoVersion,
            "bun-types": elysiaDeclarationVersions["bun-types"],
          },
        },
        null,
        2,
      ),
    );

    await runSetupCommand(workspace, setup, "install", "--ignore-scripts");
    await guardedOperation(setup, () => verifyPreviewInstall(workspace));

    const require = createRequire(join(workspace, "package.json"));

    for (const packageName of ["@hesperia/hosting", "@hesperia/tooling"]) {
      expect(require.resolve(packageName)).toContain(
        join("node_modules", ...packageName.split("/")),
      );
    }

    await verifyInstalledWorkerRuntime(workspace, workspace, setup);

    await copyFile(
      join(hostingFixtures, "http-consumer-types.ts"),
      join(workspace, "consumer-types.ts"),
    );
    await writeFile(
      join(workspace, "tsconfig.consumer.json"),
      JSON.stringify({
        compilerOptions: {
          lib: ["ESNext", "DOM"],
          module: "ESNext",
          moduleResolution: "Bundler",
          noEmit: true,
          skipLibCheck: true,
          strict: true,
          types: [],
        },
        files: ["consumer-types.ts"],
      }),
    );

    await copyFile(
      join(
        import.meta.dir,
        "fixtures",
        "applications",
        "hosting-node-consumer",
        "consumer-types.ts",
      ),
      join(workspace, "express-native-consumer-types.ts"),
    );
    await copyFile(
      join(import.meta.dir, "fixtures", "hosting-node-build.ts"),
      join(workspace, "hosting-node-build.ts"),
    );
    await prepareNodeFrameworkTypes(workspace, setup);
    await prepareH3ConsumerTypes(workspace, setup, ["node", "bun"]);
    await prepareElysiaTypes(workspace, setup);

    const drivers = Object.values(bunHonoDrivers);

    for (const driver of drivers)
      await guardedOperation(setup, () =>
        copyFile(join(import.meta.dir, "fixtures", driver), join(workspace, driver)),
      );

    // Keep the H3 Bun files and check the Hono drivers against the same installed packages.
    await guardedOperation(setup, () =>
      writeFile(
        join(workspace, "tsconfig.bun-consumers.json"),
        JSON.stringify({ extends: "./h3-bun-native-consumer-tsconfig.json", include: drivers }),
      ),
    );

    const tscPath = join(workspace, "node_modules", "typescript", "bin", "tsc");

    await runSetupCommand(workspace, setup, tscPath, "--project", "tsconfig.consumer.json");
    await runSetupCommand(
      workspace,
      setup,
      tscPath,
      "--project",
      "tsconfig.express-native-consumer.json",
    );
    await runSetupCommand(
      workspace,
      setup,
      tscPath,
      "--project",
      "h3-node-native-consumer-tsconfig.json",
    );
    await runSetupCommand(workspace, setup, tscPath, "--project", "tsconfig.bun-consumers.json");
    await runSetupCommand(workspace, setup, tscPath, "--project", "tsconfig.elysia-consumer.json");

    assertSetupActive(setup.signal, setup.deadlineAt);

    windowsCarrierArchives = carrierArchives;
    windowsAeoliaArchive = aeoliaArchive;
    windowsGrpcArchive = grpcArchive;
    return workspace;
  } catch (cause) {
    windowsCarrierArchives = undefined;
    windowsAeoliaArchive = undefined;
    windowsGrpcArchive = undefined;
    installedWorkspace = undefined;
    installedModuleRoot = undefined;
    await rm(workspace, { recursive: true, force: true });

    throw cause;
  }
}

async function createAdmittedWorkspace(
  setup: { readonly signal: AbortSignal; readonly deadlineAt: number },
  descriptorPath: string,
  descriptorSha256: string,
  expectedProfile: "Express" | "H3 Node" | "H3 Bun",
  n22DriftReceipt: N22DriftReceiptSelection | undefined,
): Promise<string> {
  const aeolia = await readAeoliaInstallSpec();
  const context = await createAdmittedConsumer({
    descriptorPath,
    expectedDescriptorSha256: descriptorSha256,
    candidateDirectory: process.env.HESPERIA_RELEASE_CANDIDATE_DIR,
    packageRoot,
    aeolia,
    setup,
    ...(n22DriftReceipt === undefined ? {} : { n22DriftReceipt }),
  });

  admittedConsumer = context;
  installedModuleRoot = context.root;
  installedWorkspace = context.scratchRoot;

  if (
    (expectedProfile === "H3 Node" && !isH3NodeProfile(context)) ||
    (expectedProfile === "H3 Bun" && !isH3BunProfile(context)) ||
    (expectedProfile === "Express" && isH3Profile(context))
  )
    throw new Error("Admitted-consumer descriptor schema differs from its environment profile");

  const workspace = context.scratchRoot;

  await guardedOperation(setup, () =>
    copyFile(join(hostingFixtures, "http-consumer-types.ts"), join(workspace, "consumer-types.ts")),
  );
  await guardedOperation(setup, () =>
    writeFile(
      join(workspace, "tsconfig.consumer.json"),
      JSON.stringify({
        compilerOptions: {
          lib: ["ESNext", "DOM"],
          module: "ESNext",
          moduleResolution: "Bundler",
          noEmit: true,
          skipLibCheck: true,
          strict: true,
          types: [],
        },
        files: ["consumer-types.ts"],
      }),
    ),
  );

  if (isH3Profile(context)) {
    const profile = isH3NodeProfile(context) ? "node" : "bun";

    await prepareH3ConsumerTypes(workspace, setup, [profile]);
  } else {
    await guardedOperation(setup, () =>
      copyFile(
        join(
          import.meta.dir,
          "fixtures",
          "applications",
          "hosting-node-consumer",
          "consumer-types.ts",
        ),
        join(workspace, "express-native-consumer-types.ts"),
      ),
    );
    await guardedOperation(setup, () =>
      copyFile(
        join(import.meta.dir, "fixtures", "hosting-node-build.ts"),
        join(workspace, "hosting-node-build.ts"),
      ),
    );
    await prepareNodeFrameworkTypes(workspace, setup, context);
  }

  await prepareElysiaTypes(workspace, setup, context);
  await assertNoLocalNodeModules(workspace);

  const tscPath = join(context.root, "node_modules", "typescript", "bin", "tsc");

  await runAdmittedSetupCommand(
    context.root,
    setup,
    context,
    tscPath,
    "--project",
    join(workspace, "tsconfig.consumer.json"),
  );
  const nativeConsumerProject = isH3NodeProfile(context)
    ? "h3-node-native-consumer-tsconfig.json"
    : isH3BunProfile(context)
      ? "h3-bun-native-consumer-tsconfig.json"
      : "tsconfig.express-native-consumer.json";

  await runAdmittedSetupCommand(
    context.root,
    setup,
    context,
    tscPath,
    "--project",
    join(workspace, nativeConsumerProject),
  );

  if (usesElysiaProfile(context))
    await runAdmittedSetupCommand(
      context.root,
      setup,
      context,
      tscPath,
      "--project",
      join(workspace, "tsconfig.elysia-consumer.json"),
    );

  await verifyInstalledWorkerRuntime(workspace, context.root, setup, context);

  return workspace;
}

async function verifyInstalledWorkerRuntime(
  workspace: string,
  moduleRoot: string,
  setup: SetupGuard,
  admission?: AdmittedConsumer,
): Promise<void> {
  if (admission) await assertNoLocalNodeModules(workspace);

  const require = createRequire(join(moduleRoot, "package.json"));

  for (const packageName of ["@hesperia/hosting", "@hesperia/tooling"]) {
    expect(require.resolve(packageName)).toContain(join("node_modules", ...packageName.split("/")));
  }

  await stat(join(moduleRoot, "node_modules", "@hesperia", "hosting", "dist", "index.js"));
  await stat(
    join(moduleRoot, "node_modules", "@hesperia", "hosting", "dist", "adapters", "express-node.js"),
  );
  await stat(join(moduleRoot, "node_modules", "@hesperia", "tooling", "dist", "project.js"));

  if (usesNodeFrameworkProfile(admission)) {
    for (const file of ["fastify-node.js", "nest-express-node.js", "nest-fastify-node.js"]) {
      await stat(
        join(moduleRoot, "node_modules", "@hesperia", "hosting", "dist", "adapters", file),
      );
    }
  }

  if (isH3Profile(admission)) {
    for (const file of ["h3-node.js", "h3-bun.js"])
      await stat(
        join(moduleRoot, "node_modules", "@hesperia", "hosting", "dist", "adapters", file),
      );
  }

  if (usesElysiaProfile(admission))
    await stat(
      join(moduleRoot, "node_modules", "@hesperia", "hosting", "dist", "adapters", "elysia-bun.js"),
    );

  const args = [
    "--eval",
    [
      'import { createWorkerBrowserHost, decodeWorkerCaptureDataV2 } from "@hesperia/hosting/worker-runtime";',
      'import { readResolvedGeneratedAssets } from "hesperia/runtime/generated-assets";',
      'const generatedAssets = readResolvedGeneratedAssets({ root: { kind: "url", href: "https://assets.example.test/worker/" }, moduleCredentials: "use-credentials", credentials: "include" });',
      'if (!generatedAssets) throw new Error("Installed generated-assets reader rejected the worker binding");',
      "const bytes = Uint8Array.of(0, 128, 255);",
      'const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");',
      'const decoded = await decodeWorkerCaptureDataV2({ version: 2, productionTarget: { version: 1, declaration: { version: 1, runtime: "workerd", profile: "module-worker" }, descriptorIdentity: "hesperia.target/workerd-module-worker/1", descriptorRevision: 1 }, hosting: { version: 1, mode: "production", standaloneMountURL: "/saved", startupAsset: "/assets/startup.js", assets: [{ path: "/assets/startup.js", sha256, contentType: "application/octet-stream" }] }, deployment: { version: 1, mountPathname: "/worker", generatedAssets }, managed: [{ path: "/assets/startup.js", contentType: "application/octet-stream", sha256, bytesBase64: "AID/" }], public: [], serverModules: [] });',
      "const host = createWorkerBrowserHost(decoded);",
      'const response = host.handle(new Request("https://app.test/worker/_hesperia/assets/startup.js"));',
      'if (!response) throw new Error("Installed worker host did not claim its startup asset");',
      "console.log(JSON.stringify({ mount: host.mount.pathname, credentials: host.generatedAssets.credentials, bytes: Array.from(new Uint8Array(await response.arrayBuffer())) }));",
    ].join("\n"),
  ];
  const output = admission
    ? await runAdmittedSetupCommand(workspace, setup, admission, ...args)
    : await runSetupCommand(workspace, setup, ...args);

  expect(JSON.parse(output)).toEqual({
    mount: "/worker",
    credentials: "include",
    bytes: [0, 128, 255],
  });

  if (admission) {
    const witnessPath = join(workspace, "bun-esm-resolution-witness.mjs");

    await guardedOperation(setup, () => writeFile(witnessPath, esmResolutionWitnessSource));
    const witnessOutput = await runAdmittedSetupCommand(
      workspace,
      setup,
      admission,
      witnessPath,
      admission.nodeModulesRoot,
      usesElysiaProfile(admission)
        ? "elysia"
        : usesNodeFrameworkProfile(admission)
          ? "node-frameworks"
          : "express",
    );
    const witnesses = await validateResolutionWitness(
      witnessOutput,
      admission.nodeModulesRoot,
      "Bun",
      workspace,
      usesNodeFrameworkProfile(admission),
      usesElysiaProfile(admission),
    );

    await guardedOperation(setup, () =>
      createAdmittedEvidenceFile(
        admission,
        "bun-esm-resolution-witness.json",
        `${JSON.stringify(witnesses, null, 2)}\n`,
      ),
    );
  }
}

function getInstalledWorkspace(): Promise<string> {
  if (installedWorkspacePromise === undefined) {
    const controller = new AbortController();
    const deadlineAt = Math.min(
      Date.now() + setupTimeoutMs,
      privateTestGuard?.deadlineAt ?? Number.POSITIVE_INFINITY,
    );
    const setup = { signal: controller.signal, deadlineAt };
    const deadlineTimer = setTimeout(() => controller.abort(), deadlineAt - Date.now());

    setupAbortController = controller;
    setupSettled = false;
    installedWorkspacePromise = createInstalledWorkspace(setup).finally(() => {
      setupSettled = true;
      clearTimeout(deadlineTimer);
    });
    void installedWorkspacePromise.catch(() => {});
  }

  const controller = setupAbortController;

  if (!controller)
    throw new Error("Installed package workspace setup has no cancellation controller");

  if (controller.signal.aborted)
    return Promise.reject(
      new Error("Installed package workspace setup was cancelled during test cleanup"),
    );

  return new Promise((resolve, reject) => {
    const abort = () =>
      reject(new Error("Installed package workspace setup was cancelled during test cleanup"));

    controller.signal.addEventListener("abort", abort, { once: true });
    void installedWorkspacePromise!.then(
      (workspace) => {
        controller.signal.removeEventListener("abort", abort);
        resolve(workspace);
      },
      (cause: unknown) => {
        controller.signal.removeEventListener("abort", abort);
        reject(cause);
      },
    );
  });
}

function getInstalledModuleRoot(): string {
  const root = installedModuleRoot ?? installedWorkspace;

  if (!root) throw new Error("Installed package workspace has no module root");
  return root;
}

test(
  "packed tooling and hosting serve captured assets at root and a nested mount",
  withAdmittedTestBody(async () => {
    const workspace = await getInstalledWorkspace();

    assertPrivateTestActive();
    const application = join(workspace, "external hosted app");

    applicationDirectories.push(application);

    await createTestDirectory(application);

    await createTestDirectory(join(application, "src", "routes", "early"));

    await writeTestFile(
      join(application, "hesperia.config.json"),
      JSON.stringify({
        mountURL: "/dashboard",
        target: { version: 1, runtime: "browser", profile: "static" },
      }),
    );

    for (const path of [
      "app.tsx",
      "app.css",
      "src/routes/+route.ts",
      "src/routes/+page.tsx",
      "src/routes/home.css",
      "src/routes/early/early.css",
    ]) {
      await copyTestFile(join(hostingFixtures, path), join(application, path));
    }

    await copyTestFile(
      join(hostingFixtures, "src/routes/early/http-page.tsx"),
      join(application, "src/routes/early/+page.tsx"),
    );

    await guardedOperation(privateTestGuard, () =>
      cp(join(hostingFixtures, "v1-capture-http"), join(application, ".hesperia", "build"), {
        recursive: true,
      }),
    );

    await writeTestFile(
      join(application, "serve-build.ts"),
      await readFile(join(import.meta.dir, "fixtures", "hosting-consumer-server.ts"), "utf8"),
    );

    const consumerCommand = [process.execPath, join(application, "serve-build.ts")];

    if (admittedConsumer) await assertNoLocalNodeModules(workspace, application);
    const consumer = admittedConsumer
      ? await spawnAdmittedResidentProcess(consumerCommand, application, admittedConsumer)
      : Bun.spawn(consumerCommand, { cwd: application, stdout: "pipe", stderr: "pipe" });

    consumers.push(consumer);

    const output = await waitForOutput(
      consumer,
      /\{"rootURL":"http:\/\/127\.0\.0\.1:\d+\//u,
      admittedConsumer ? admittedResidentProcesses.get(consumer) : undefined,
    );

    const serving = JSON.parse(output.trim().split(/\r?\n/u)[0]!) as {
      readonly rootURL: string;
      readonly dashboardURL: string;
      readonly hosting: {
        readonly mode: "production";
        readonly standaloneMountURL: string;
        readonly assets: readonly {
          readonly path: string;
          readonly sha256: string;
          readonly contentType: string;
        }[];
      };
    };

    expect(serving.hosting.mode).toBe("production");

    expect(serving.hosting.standaloneMountURL).toBe("/dashboard");

    const recordPath = join(application, ".hesperia", "build", "hesperia-build.json");
    const legacyRecord = await guardedOperation(privateTestGuard, () => readFile(recordPath));
    const { assetDirectory } = JSON.parse(legacyRecord.toString("utf8")) as {
      readonly assetDirectory: string;
    };
    const preloadBytes = await guardedOperation(privateTestGuard, () =>
      readFile(
        join(hostingFixtures, "v1-capture-http", assetDirectory, "browser-module-preloads.json"),
      ),
    );
    const preload = serving.hosting.assets.find(
      (asset) => asset.path === "/assets/browser-module-preloads.json",
    );

    expect(preload?.sha256).toBe(sha256(preloadBytes));

    const manifest = JSON.parse(preloadBytes.toString("utf8")) as {
      readonly version: number;
      readonly imports: Readonly<Record<string, readonly string[]>>;
    };

    expect(manifest.version).toBe(2);
    expect(manifest.imports).toBeDefined();

    const mounts = [
      { url: serving.rootURL, mount: "", path: "/early" },
      { url: serving.dashboardURL, mount: "/dashboard", path: "/dashboard/early" },
    ];

    for (const fixture of mounts) {
      const assetBase = fixture.mount + "/_hesperia";

      const document = await fetch(new URL(fixture.path, fixture.url), {
        headers: { accept: "text/html" },
      });

      expect(document.status).toBe(200);

      expect(await document.text()).toContain(
        `<script type="module" crossorigin="anonymous" src="${assetBase}/startup.js">`,
      );

      const wrapper = await fetch(new URL(assetBase + "/startup.js", fixture.url));

      expect(wrapper.status).toBe(200);

      const generatedAssets = {
        root: { kind: "path", pathname: `${assetBase}/` },
        moduleCredentials: "anonymous",
        credentials: "same-origin",
      };

      expect(await wrapper.text()).toContain(
        `await start(${JSON.stringify(fixture.mount || "/")}, ${JSON.stringify(generatedAssets)}, ${JSON.stringify(manifest.imports)});`,
      );

      for (const asset of serving.hosting.assets) {
        const response = await fetch(new URL(assetBase + asset.path, fixture.url));

        expect(response.status).toBe(200);

        expect(response.headers.get("content-type")).toBe(asset.contentType);

        const bytes = new Uint8Array(await response.arrayBuffer());

        expect(sha256(bytes)).toBe(asset.sha256);

        if (!asset.contentType.startsWith("text/javascript")) continue;

        const source = new TextDecoder().decode(bytes);

        const moduleUrl = new URL(assetBase + asset.path, fixture.url);

        const specifiers = [
          ...source.matchAll(/(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)["'](\.{1,2}\/[^"']+)["']/gu),
        ].map((match) => match[1]!);

        for (const specifier of specifiers) {
          const importedUrl = new URL(specifier, moduleUrl);

          expect(importedUrl.pathname.startsWith(assetBase + "/assets/")).toBe(true);

          expect(importedUrl.pathname).not.toContain("/assets/assets/");

          expect((await fetch(importedUrl)).status).toBe(200);
        }
      }

      const guard = serving.hosting.assets.find((asset) =>
        asset.path.includes("/assets/routes/guard-"),
      );

      expect(guard).toBeDefined();

      const guardResponse = await fetch(new URL(assetBase + guard!.path, fixture.url));

      expect(guardResponse.status).toBe(200);

      expect(await guardResponse.text()).not.toContain("INSTALLED_SERVER_ROUTE_MARKER");

      expect((await fetch(new URL(assetBase + "/assets/missing.js", fixture.url))).status).toBe(
        404,
      );

      for (const path of ["/hesperia-build.json", "/src/routes/+route.ts", "/package.json"]) {
        expect(
          (
            await fetch(new URL(path, fixture.url), {
              headers: { accept: "application/json" },
            })
          ).status,
        ).toBe(404);
      }

      if (fixture.mount) {
        for (const path of [
          "/hesperia-build.json",
          "/src/routes/+route.ts",
          "/package.json",
          "/.hesperia/build/hesperia-build.json",
        ]) {
          expect(
            (
              await fetch(new URL(fixture.mount + path, fixture.url), {
                headers: { accept: "application/json" },
              })
            ).status,
          ).toBe(404);
        }
      }
    }

    const cli = join(
      getInstalledModuleRoot(),
      "node_modules",
      "@hesperia",
      "tooling",
      "dist",
      "cli.js",
    );
    const previewCommand = [process.execPath, cli, "preview", "--port", "0"];

    if (admittedConsumer) await assertNoLocalNodeModules(workspace, application);
    await expect(
      run(application, [cli, "preview", "--port", "0"], admittedConsumer),
    ).rejects.toThrow(
      "failed (1)\n\nmissing-production-target: This legacy targetless build requires an explicit production target and a rebuild before preview.",
    );
    const afterRefusal = await guardedOperation(privateTestGuard, () => readFile(recordPath));

    expect(afterRefusal).toEqual(legacyRecord);

    await writeTestFile(
      join(application, "src/routes/+route.ts"),
      `import { route } from "hesperia/routing";
const guard = () => true;
export default route({ guard, render: {
  clientRender: "required", ssr: "forbidden", stream: "forbidden",
  ssg: "forbidden", hydration: "forbidden",
} });`,
    );
    await expect(run(application, [cli, "build"], admittedConsumer)).rejects.toThrow(
      "failed (1)\n\nThe legacy production record cannot be retained by this publication format; replacement was refused",
    );

    const retained = await guardedOperation(privateTestGuard, () => readFile(recordPath));

    expect(retained).toEqual(legacyRecord);

    const legacyAssets = join(application, ".hesperia", "build", assetDirectory);

    for (const asset of serving.hosting.assets) {
      const bytes = await guardedOperation(privateTestGuard, () =>
        readFile(join(legacyAssets, asset.path.slice("/assets/".length))),
      );

      expect(sha256(bytes)).toBe(asset.sha256);
    }

    const targeted = join(workspace, "targeted hosted app");

    applicationDirectories.push(targeted);
    await createTestDirectory(targeted);

    for (const path of ["app.tsx", "app.css", "hesperia.config.json"]) {
      await copyTestFile(join(application, path), join(targeted, path));
    }

    await guardedOperation(privateTestGuard, () =>
      cp(join(application, "src"), join(targeted, "src"), { recursive: true }),
    );

    if (admittedConsumer) await assertNoLocalNodeModules(workspace, targeted);
    await run(targeted, [cli, "build"], admittedConsumer);

    if (admittedConsumer) await assertNoLocalNodeModules(workspace, targeted);
    const preview = admittedConsumer
      ? await spawnAdmittedResidentProcess(previewCommand, targeted, admittedConsumer)
      : Bun.spawn(previewCommand, { cwd: targeted, stdout: "pipe", stderr: "pipe" });

    previews.push(preview);

    const previewOutput = await waitForOutput(
      preview,
      /Hesperia preview: http:\/\/127\.0\.0\.1:\d+\//u,
      admittedConsumer ? admittedResidentProcesses.get(preview) : undefined,
    );

    const previewURL = previewOutput.match(/Hesperia preview: (http:\/\/127\.0\.0\.1:\d+\/)/u)?.[1];

    expect(previewURL).toBeDefined();

    const previewDocument = await fetch(new URL("/dashboard/early", previewURL!), {
      headers: { accept: "text/html" },
    });

    expect(previewDocument.status).toBe(200);

    expect(await previewDocument.text()).toContain(
      '<script type="module" crossorigin="anonymous" src="/dashboard/_hesperia/startup.js">',
    );

    for (const path of ["/hesperia-build.json", "/src/routes/+route.ts", "/package.json"]) {
      expect(
        (
          await fetch(new URL(path, previewURL!), {
            headers: { accept: "application/json" },
          })
        ).status,
      ).toBe(404);
    }

    for (const path of [
      "/dashboard/hesperia-build.json",
      "/dashboard/src/routes/+route.ts",
      "/dashboard/package.json",
      "/dashboard/.hesperia/build/hesperia-build.json",
    ]) {
      expect(
        (
          await fetch(new URL(path, previewURL!), {
            headers: { accept: "application/json" },
          })
        ).status,
      ).toBe(404);
    }
  }),
  120_000,
);

async function prepareInstalledElysiaBuild(delivery: "complete" | "progressive"): Promise<{
  readonly application: string;
  readonly admission: AdmittedConsumer | undefined;
  readonly buildDirectory: string;
  readonly hostingVersion: string;
}> {
  const workspace = await getInstalledWorkspace();

  assertPrivateTestActive();
  const admission = admittedConsumer;

  if (!usesElysiaProfile(admission))
    throw new Error("The Elysia case requires the reviewed Elysia admitted-consumer profile");

  const application = join(workspace, `external Elysia ${delivery} app`);
  const evidencePrefix = `elysia-${delivery}`;

  applicationDirectories.push(application);

  await guardedOperation(privateTestGuard, () =>
    cp(expressFixtures, application, { recursive: true }),
  );
  await copyTestFile(
    join(import.meta.dir, "fixtures", "applications", "hosting-elysia", "hesperia.config.json"),
    join(application, "hesperia.config.json"),
  );

  if (delivery === "progressive") {
    const authoredProgressive = join(
      packageRoot,
      "tests",
      "tooling",
      "fixtures",
      "applications",
      "progressive-application-routing",
    );

    await copyTestFile(
      join(authoredProgressive, "src", "routes", "+route.ts"),
      join(application, "src", "routes", "+route.ts"),
    );
    await copyTestFile(join(authoredProgressive, "api-base.ts"), join(application, "api-base.ts"));
  }

  if (admission) {
    await assertNoLocalNodeModules(workspace, application);
    const witnessPath = join(application, "elysia-bun-esm-resolution-witness.mjs");

    await guardedOperation(privateTestGuard, () =>
      writeFile(witnessPath, esmResolutionWitnessSource),
    );
    const output = await run(
      application,
      [witnessPath, admission.nodeModulesRoot, "elysia"],
      admission,
    );
    const witnesses = await validateResolutionWitness(
      output,
      admission.nodeModulesRoot,
      "Bun",
      application,
      false,
      true,
    );

    await guardedOperation(privateTestGuard, () =>
      createAdmittedEvidenceFile(
        admission,
        evidencePrefix + "-resolution.json",
        JSON.stringify(witnesses, null, 2) + "\n",
      ),
    );
    await guardedOperation(privateTestGuard, () =>
      copyAdmittedEvidenceTree(
        admission,
        application,
        evidencePrefix + "-application-source",
        privateOperationGuard(15_000),
      ),
    );
  }

  const producerOutput = await run(
    workspace,
    [join(workspace, "hosting-elysia-build.ts"), application, delivery],
    admission,
  );
  const produced = JSON.parse(producerOutput.trim()) as {
    readonly buildDirectory: string;
    readonly descriptorIdentity: string;
    readonly target: {
      readonly version: number;
      readonly runtime: string;
      readonly profile: string;
    };
    readonly moduleABI: string;
    readonly pageCount: number;
    readonly delivery: string;
  };

  expect(produced.descriptorIdentity).toBe("hesperia.target/bun-elysia/1");
  expect(produced.target).toEqual({ version: 1, runtime: "bun", profile: "elysia" });
  expect(produced.moduleABI).toBe("bun-captured-esm-v1");
  expect(produced.pageCount).toBeGreaterThan(0);
  expect(produced.delivery).toBe(delivery);

  if (admission) {
    await assertNoLocalNodeModules(workspace, application);
    await guardedOperation(privateTestGuard, () =>
      createAdmittedEvidenceFile(
        admission,
        evidencePrefix + "-producer-output.json",
        producerOutput,
      ),
    );
    await guardedOperation(privateTestGuard, () =>
      copyAdmittedEvidenceTree(
        admission,
        produced.buildDirectory,
        evidencePrefix + "-completed-build",
        privateOperationGuard(15_000),
      ),
    );
  }

  const manifest = JSON.parse(
    await readFile(
      join(getInstalledModuleRoot(), "node_modules", "@hesperia", "hosting", "package.json"),
      "utf8",
    ),
  ) as { readonly name?: unknown; readonly version?: unknown };

  if (manifest.name !== "@hesperia/hosting" || typeof manifest.version !== "string")
    throw new TypeError("The installed Hosting manifest must declare its package name and version");

  await copyTestFile(
    join(import.meta.dir, "fixtures", "elysia-native-runtime.mjs"),
    join(application, "elysia-native-runtime.mjs"),
  );
  return {
    application,
    admission,
    buildDirectory: produced.buildDirectory,
    hostingVersion: manifest.version,
  };
}

async function prepareInstalledNodeBuild(
  applicationName: string,
  evidencePrefix: string,
  fixtureName:
    | (typeof nodeFrameworkFixtureFiles)[number]
    | "express-native-runtime.mjs" = "express-native-runtime.mjs",
): Promise<{
  readonly application: string;
  readonly admission: AdmittedConsumer | undefined;
  readonly buildDirectory: string;
  readonly hostingVersion: string;
  readonly nodePath: string;
}> {
  const workspace = await getInstalledWorkspace();

  assertPrivateTestActive();

  const admission = admittedConsumer;
  const application = join(workspace, applicationName);

  applicationDirectories.push(application);

  await guardedOperation(privateTestGuard, () =>
    cp(expressFixtures, application, { recursive: true }),
  );

  if (fixtureName === "nest-fastify-native-runtime.mjs")
    await copyTestFile(
      join(
        import.meta.dir,
        "fixtures",
        "applications",
        "hosting-node-consumer",
        "nest-fastify-route.ts",
      ),
      join(application, "src", "routes", "+route.ts"),
    );

  await guardedOperation(privateTestGuard, () =>
    mkdir(join(application, "public"), { recursive: true }),
  );
  await guardedOperation(privateTestGuard, () =>
    writeFile(
      join(application, "public", "native-response.bin"),
      Uint8Array.of(0, 127, 128, 255, 13, 10),
    ),
  );

  if (admission) {
    await assertNoLocalNodeModules(workspace, application);
    const nodeResolutionPath = join(application, "node-esm-resolution-witness.mjs");

    await guardedOperation(privateTestGuard, () =>
      writeFile(nodeResolutionPath, esmResolutionWitnessSource),
    );
    const nodeResolutionOutput = await runExternalCommand(
      [
        admission.nodeExecutable,
        nodeResolutionPath,
        admission.nodeModulesRoot,
        usesNodeFrameworkProfile(admission) ? "node-frameworks" : "express",
      ],
      application,
      commandTimeoutMs,
      admission,
    );
    const witnesses = await validateResolutionWitness(
      nodeResolutionOutput.stdout,
      admission.nodeModulesRoot,
      "Node",
      application,
      usesNodeFrameworkProfile(admission),
    );

    await guardedOperation(privateTestGuard, () =>
      createAdmittedEvidenceFile(
        admission,
        evidencePrefix === "express"
          ? "node-esm-resolution-witness.json"
          : `${evidencePrefix}-node-esm-resolution-witness.json`,
        `${JSON.stringify(witnesses, null, 2)}\n`,
      ),
    );
  }

  if (admission) {
    await guardedOperation(privateTestGuard, () =>
      copyAdmittedEvidenceTree(
        admission,
        application,
        evidencePrefix === "express"
          ? "express-application-source"
          : `${evidencePrefix}-application-source`,
        privateOperationGuard(15_000),
      ),
    );
  }

  const producerOutput = await run(
    workspace,
    [join(workspace, "hosting-node-build.ts"), application],
    admission,
  );

  if (admission) {
    await guardedOperation(privateTestGuard, () =>
      createAdmittedEvidenceFile(
        admission,
        evidencePrefix === "express"
          ? "producer-output.json"
          : `${evidencePrefix}-producer-output.json`,
        producerOutput,
      ),
    );
  }

  const produced = JSON.parse(producerOutput.trim()) as {
    readonly buildDirectory: string;
    readonly descriptorIdentity: string;
    readonly target: {
      readonly version: number;
      readonly runtime: string;
      readonly profile: string;
    };
    readonly pageCount: number;
  };

  expect(produced.descriptorIdentity).toBe("hesperia.target/node-fetch/1");
  expect(produced.target).toEqual({ version: 1, runtime: "node", profile: "fetch" });
  expect(produced.pageCount).toBeGreaterThan(0);

  if (admission) {
    await assertNoLocalNodeModules(workspace, application);
    await guardedOperation(privateTestGuard, () =>
      copyAdmittedEvidenceTree(
        admission,
        produced.buildDirectory,
        evidencePrefix === "express"
          ? "completed-node-build"
          : `${evidencePrefix}-completed-node-build`,
        privateOperationGuard(15_000),
      ),
    );
  }

  const hostingManifest = JSON.parse(
    await readFile(
      join(getInstalledModuleRoot(), "node_modules", "@hesperia", "hosting", "package.json"),
      "utf8",
    ),
  ) as { readonly name?: unknown; readonly version?: unknown };

  expect(hostingManifest.name).toBe("@hesperia/hosting");

  const hostingVersion = hostingManifest.version;

  expect(typeof hostingVersion).toBe("string");

  if (typeof hostingVersion !== "string")
    throw new Error("The installed Hosting manifest must declare a string version");

  expect(hostingVersion).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u);

  const nodeOverride = process.env.HESPERIA_EXPRESS_NODE;

  if (!admission && nodeOverride !== undefined && !isAbsolute(nodeOverride))
    throw new Error("HESPERIA_EXPRESS_NODE must be an absolute Node 22.23.2 executable path");

  const nodePath = admission?.nodeExecutable ?? nodeOverride ?? Bun.which("node");

  if (!nodePath)
    throw new Error(
      "Node 22.23.2 was not found on PATH; install it or set HESPERIA_EXPRESS_NODE to its absolute executable path",
    );

  await copyTestFile(
    join(import.meta.dir, "fixtures", fixtureName),
    join(application, fixtureName),
  );

  if (admission) await assertNoLocalNodeModules(workspace, application);

  return {
    application,
    admission,
    buildDirectory: produced.buildDirectory,
    hostingVersion,
    nodePath,
  };
}

interface ElysiaNativeCloseResult {
  readonly pendingBeforeRelease: boolean;
  readonly returnedObserved: boolean;
  readonly heldStatus: number | null;
  readonly heldIncludesMarker: boolean;
  readonly heldFailure?: {
    readonly outcome: string;
    readonly status: number | null;
    readonly contentType: string | null;
    readonly bodyPrefix: string | null;
    readonly messages: readonly string[];
    readonly nativeErrors: readonly string[];
  };
  readonly stopStatus?: string;
  readonly closeStatus?: string;
  readonly cachedClosePromise?: boolean;
  readonly serverStopped: boolean;
  readonly onStopObserved: boolean;
  readonly freshConnectionRefused: boolean;
}

interface ElysiaFailureReport {
  readonly status: number;
  readonly contentType: string | null;
  readonly nativeErrorCount: number;
  readonly cachedClosePromise: boolean;
  readonly closeStatus: "fulfilled" | "rejected" | "pending";
  readonly closeMessages: readonly string[];
  readonly serverStopped: boolean;
  readonly onStopObserved: boolean;
  readonly applicationServerCleared: boolean;
  readonly freshConnectionRefused: boolean;
}

interface ElysiaNativeResult {
  readonly framework: string;
  readonly bunVersion: string;
  readonly hostingVersion: string;
  readonly versions: { readonly elysia: string; readonly eden: string };
  readonly target: { readonly version: number; readonly runtime: string; readonly profile: string };
  readonly progressiveTarget: {
    readonly version: number;
    readonly runtime: string;
    readonly profile: string;
  };
  readonly frontend: { readonly status: number; readonly includesMarker: boolean };
  readonly backend: {
    readonly status: number | null;
    readonly outcomeStatus: string;
    readonly body: { readonly source: string; readonly count: number };
    readonly contentType: string | null;
    readonly routeHeader: string | null;
    readonly sameRequest: boolean;
    readonly sameMappedResponse: boolean;
    readonly projected?: {
      readonly distinctResponse: boolean;
      readonly distinctBody: boolean;
      readonly status: number;
      readonly contentType: string | null;
      readonly routeHeader: string | null;
    };
  };
  readonly applicationClose: ElysiaNativeCloseResult;
  readonly hostingClose: ElysiaNativeCloseResult;
  readonly authoredFailure: ElysiaFailureReport & {
    readonly genericErrorBody: boolean;
    readonly authoredCauseLeaked: boolean;
  };
  readonly hostFailure: ElysiaFailureReport & {
    readonly nativeHandlerObserved: boolean;
    readonly responseIncludesCause: boolean;
  };
  readonly cleanupFailure: ElysiaFailureReport & {
    readonly nativeHandlerObserved: boolean;
    readonly cleanupFailureRetained: boolean;
    readonly responseIncludesCause: boolean;
  };
  readonly progressive: {
    readonly status: number;
    readonly hasProgressiveRecord: boolean;
    readonly includesMarker: boolean;
    readonly selectedPlanDelivery: string;
    readonly frame: {
      readonly hasProgressiveRecord: boolean;
      readonly matchingCommit: boolean;
      readonly kind: string | null;
    };
    readonly closeStatus: string;
    readonly serverStopped: boolean;
  };
  readonly cancellation: {
    readonly pendingBeforeRelease: boolean;
    readonly clientCloseObserved: boolean;
    readonly requestSignalAborted: boolean;
    readonly returnedObserved: boolean;
    readonly closeStatus: string;
    readonly closeMessages: readonly string[];
    readonly serverStopped: boolean;
    readonly onStopObserved: boolean;
    readonly freshConnectionRefused: boolean;
  };
}

test(
  "installed Elysia preserves native mapping, progressive delivery and producer retirement",
  withAdmittedTestBody(async () => {
    await getInstalledWorkspace();

    if (!usesElysiaProfile(admittedConsumer)) return;

    const complete = await prepareInstalledElysiaBuild("complete");
    const progressive = await prepareInstalledElysiaBuild("progressive");
    const { application, admission, buildDirectory, hostingVersion } = complete;
    const moduleRoot =
      admission?.nodeModulesRoot ??
      (await realpath(join(getInstalledModuleRoot(), "node_modules")));
    const args = [
      join(application, "elysia-native-runtime.mjs"),
      buildDirectory,
      hostingVersion,
      moduleRoot,
      progressive.buildDirectory,
    ];
    const nativeResult = await runExternalCommand(
      [process.execPath, ...(admission ? admittedBunArguments(admission, args) : args)],
      application,
      90_000,
      admission,
    );
    const result = JSON.parse(nativeResult.stdout.trim()) as ElysiaNativeResult;

    expect(result.framework).toBe("elysia");
    expect(result.bunVersion).toBe("1.4.4");
    expect(result.hostingVersion).toBe(hostingVersion);
    expect(result.versions).toEqual({ elysia: "2.0.0-rc.1", eden: "2.0.0-rc.1" });
    expect(result.target).toEqual({ version: 1, runtime: "bun", profile: "elysia" });
    expect(result.progressiveTarget).toEqual(result.target);
    expect(result.frontend).toEqual({ status: 200, includesMarker: true });
    expect(result.backend).toMatchObject({
      status: 200,
      outcomeStatus: "fulfilled",
      body: { source: "native-framework-body", count: 7 },
      contentType: "application/json",
      routeHeader: "route",
      sameRequest: true,
      sameMappedResponse: true,
      projected: {
        distinctResponse: true,
        distinctBody: true,
        status: 200,
        contentType: "application/json",
        routeHeader: "route",
      },
    });

    if (result.hostingClose.heldFailure) {
      console.error(
        "Installed Elysia held response during Hosting close",
        JSON.stringify({
          held: result.hostingClose.heldFailure,
          progressive: {
            status: result.progressive.status,
            frame: result.progressive.frame,
            closeStatus: result.progressive.closeStatus,
          },
          cancellation: {
            returnedObserved: result.cancellation.returnedObserved,
            requestSignalAborted: result.cancellation.requestSignalAborted,
            closeStatus: result.cancellation.closeStatus,
          },
        }),
      );
    }

    for (const close of [result.applicationClose, result.hostingClose]) {
      expect(close).toMatchObject({
        pendingBeforeRelease: true,
        returnedObserved: true,
        heldStatus: 200,
        heldIncludesMarker: true,
        serverStopped: true,
        onStopObserved: true,
        freshConnectionRefused: true,
      });
    }

    expect(result.applicationClose.stopStatus).toBe("fulfilled");
    expect(result.hostingClose.closeStatus).toBe("fulfilled");
    expect(result.hostingClose.cachedClosePromise).toBe(true);

    const failureServerStop = {
      cachedClosePromise: true,
      serverStopped: true,
      onStopObserved: true,
      applicationServerCleared: true,
      freshConnectionRefused: true,
    };

    expect(result.authoredFailure).toMatchObject({
      ...failureServerStop,
      status: 500,
      contentType: "text/html",
      genericErrorBody: true,
      authoredCauseLeaked: false,
      nativeErrorCount: 0,
      closeStatus: "fulfilled",
      closeMessages: [],
    });
    expect(result.hostFailure).toMatchObject({
      ...failureServerStop,
      status: 500,
      contentType: "application/json",
      nativeErrorCount: 1,
      nativeHandlerObserved: true,
      responseIncludesCause: true,
      closeStatus: "fulfilled",
      closeMessages: [],
    });
    expect(result.cleanupFailure).toMatchObject({
      ...failureServerStop,
      status: 500,
      contentType: "application/json",
      nativeErrorCount: 1,
      nativeHandlerObserved: true,
      cleanupFailureRetained: true,
      responseIncludesCause: true,
      closeStatus: "rejected",
    });
    expect(result.progressive).toMatchObject({
      status: 200,
      hasProgressiveRecord: true,
      includesMarker: true,
      selectedPlanDelivery: "progressive",
      frame: { hasProgressiveRecord: true, matchingCommit: true, kind: "shell" },
      closeStatus: "fulfilled",
      serverStopped: true,
    });
    expect(result.cancellation).toMatchObject({
      pendingBeforeRelease: true,
      clientCloseObserved: true,
      requestSignalAborted: true,
      returnedObserved: true,
      serverStopped: true,
      onStopObserved: true,
      freshConnectionRefused: true,
    });
    expect(["fulfilled", "rejected"]).toContain(result.cancellation.closeStatus);

    if (result.cancellation.closeStatus === "rejected")
      expect(result.cancellation.closeMessages.length).toBeGreaterThan(0);

    if (admission) {
      await guardedOperation(privateTestGuard, () =>
        createAdmittedEvidenceFile(
          admission,
          "elysia-native-result.json",
          JSON.stringify({ ...nativeResult, parsed: result }, null, 2) + "\n",
        ),
      );
    }
  }),
  120_000,
);

function installedH3NodePath(admission: AdmittedConsumer | undefined): string {
  const nodeOverride = process.env.HESPERIA_H3_NODE ?? process.env.HESPERIA_EXPRESS_NODE;

  if (!admission && nodeOverride !== undefined && !isAbsolute(nodeOverride))
    throw new Error("HESPERIA_H3_NODE must be an absolute Node 22.23.2 executable path");

  const nodePath = admission?.nodeExecutable ?? nodeOverride ?? Bun.which("node");

  if (!nodePath)
    throw new Error(
      "Node 22.23.2 was not found on PATH; install it or set HESPERIA_H3_NODE to its absolute executable path",
    );

  return nodePath;
}

async function prepareInstalledH3Build(
  profile: "node" | "bun",
  applicationName: string,
  evidencePrefix: string,
): Promise<{
  readonly application: string;
  readonly admission: AdmittedConsumer | undefined;
  readonly buildDirectory: string;
  readonly hostingVersion: string;
  readonly runtimePath: string;
}> {
  const workspace = await getInstalledWorkspace();

  assertPrivateTestActive();

  const admission = admittedConsumer;

  if (admission && (profile === "node" ? !isH3NodeProfile(admission) : !isH3BunProfile(admission)))
    throw new Error("The H3 runtime case does not match its admitted profile");

  const application = join(workspace, applicationName);

  applicationDirectories.push(application);

  await guardedOperation(privateTestGuard, () =>
    cp(expressFixtures, application, { recursive: true }),
  );
  await guardedOperation(privateTestGuard, async () => {
    const configPath = join(application, "hesperia.config.json");
    const config = JSON.parse(await readFile(configPath, "utf8")) as {
      readonly mountURL: string;
      readonly serverDataBinding: string;
      target: { readonly version: number; readonly runtime: string; readonly profile: string };
    };

    config.target =
      profile === "node"
        ? { version: 1, runtime: "node", profile: "fetch" }
        : { version: 1, runtime: "bun", profile: "h3" };
    await writeFile(configPath, JSON.stringify(config, null, 2) + "\n");
  });

  const childRoute = join(application, "src", "routes", "child");

  await guardedOperation(privateTestGuard, () => mkdir(childRoute, { recursive: true }));
  await guardedOperation(privateTestGuard, () =>
    writeFile(join(application, "src", "routes", "+route.ts"), h3RootRouteSource),
  );
  await guardedOperation(privateTestGuard, () =>
    writeFile(join(childRoute, "+route.ts"), h3ChildRouteSource),
  );
  await guardedOperation(privateTestGuard, () =>
    writeFile(join(childRoute, "+page.tsx"), h3ChildPageSource),
  );

  await guardedOperation(privateTestGuard, () =>
    writeFile(
      join(application, "src", "routes", "+not-found.tsx"),
      "export default function NotFound() {\n  return <main>H3_NOT_FOUND</main>;\n}\n",
    ),
  );

  if (admission) {
    await assertNoLocalNodeModules(workspace, application);
    await guardedOperation(privateTestGuard, () =>
      copyAdmittedEvidenceTree(
        admission,
        application,
        evidencePrefix + "-application-source",
        privateOperationGuard(15_000),
      ),
    );
    const producerSource = await guardedOperation(privateTestGuard, () =>
      readFile(join(import.meta.dir, "fixtures", "hosting-h3-build.ts"), "utf8"),
    );

    await guardedOperation(privateTestGuard, () =>
      createAdmittedEvidenceFile(admission, evidencePrefix + "-producer-input.ts", producerSource),
    );
  }

  const producerOutput = await run(
    workspace,
    [join(workspace, "hosting-h3-build.ts"), application, profile, "--observe-h3-producer"],
    admission,
  );

  if (admission)
    await guardedOperation(privateTestGuard, () =>
      createAdmittedEvidenceFile(
        admission,
        evidencePrefix + "-producer-output.json",
        producerOutput,
      ),
    );

  const produced = JSON.parse(producerOutput.trim()) as {
    readonly buildDirectory: string;
    readonly descriptorIdentity: string;
    readonly target: {
      readonly version: number;
      readonly runtime: string;
      readonly profile: string;
    };
    readonly pageCount: number;
  };
  const expectedTarget =
    profile === "node"
      ? { version: 1, runtime: "node", profile: "fetch" }
      : { version: 1, runtime: "bun", profile: "h3" };

  expect(produced.descriptorIdentity).toBe(
    profile === "node" ? "hesperia.target/node-fetch/1" : "hesperia.target/bun-h3/1",
  );
  expect(produced.target).toEqual(expectedTarget);
  expect(produced.pageCount).toBeGreaterThan(0);

  if (admission) {
    await assertNoLocalNodeModules(workspace, application);
    await guardedOperation(privateTestGuard, () =>
      copyAdmittedEvidenceTree(
        admission,
        produced.buildDirectory,
        evidencePrefix + "-completed-build",
        privateOperationGuard(15_000),
      ),
    );
  }

  const runtimeFilename = "h3-" + profile + "-native-runtime.mjs";
  const runtimeSource = await guardedOperation(privateTestGuard, () =>
    readFile(join(import.meta.dir, "fixtures", runtimeFilename), "utf8"),
  );

  await copyTestFile(
    join(import.meta.dir, "fixtures", runtimeFilename),
    join(application, runtimeFilename),
  );

  if (admission)
    await guardedOperation(privateTestGuard, () =>
      createAdmittedEvidenceFile(admission, evidencePrefix + "-runtime-input.mjs", runtimeSource),
    );

  const hostingManifest = JSON.parse(
    await readFile(
      join(getInstalledModuleRoot(), "node_modules", "@hesperia", "hosting", "package.json"),
      "utf8",
    ),
  ) as { readonly name?: unknown; readonly version?: unknown };

  expect(hostingManifest.name).toBe("@hesperia/hosting");

  if (typeof hostingManifest.version !== "string")
    throw new Error("The installed Hosting manifest must declare a string version");

  expect(hostingManifest.version).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u);

  const runtimePath = profile === "node" ? installedH3NodePath(admission) : process.execPath;

  if (profile === "node") {
    const resolverPath = join(application, "h3-node-resolution-witness.mjs");

    await guardedOperation(privateTestGuard, () =>
      writeFile(resolverPath, h3NodeResolutionWitnessSource),
    );

    if (admission)
      await guardedOperation(privateTestGuard, () =>
        createAdmittedEvidenceFile(
          admission,
          evidencePrefix + "-node-esm-resolution-witness-source.mjs",
          h3NodeResolutionWitnessSource,
        ),
      );

    const moduleRoot =
      admission?.nodeModulesRoot ??
      (await realpath(join(getInstalledModuleRoot(), "node_modules")));
    const resolverOutput = await runExternalCommand(
      [runtimePath, "--experimental-import-meta-resolve", resolverPath, moduleRoot],
      application,
      commandTimeoutMs,
      admission,
    );
    const resolver = await validateH3NodeResolutionWitness(
      resolverOutput.stdout,
      moduleRoot,
      application,
    );

    if (admission)
      await guardedOperation(privateTestGuard, () =>
        createAdmittedEvidenceFile(
          admission,
          evidencePrefix + "-node-esm-resolution-witness.json",
          JSON.stringify({ ...resolverOutput, parsed: resolver }, null, 2) + "\n",
        ),
      );
  }

  if (admission) await assertNoLocalNodeModules(workspace, application);

  return {
    application,
    admission,
    buildDirectory: produced.buildDirectory,
    hostingVersion: hostingManifest.version,
    runtimePath,
  };
}

if (!h3AdmissionRequested) {
  // A failed page is a completed Hosting document, even when the backend has an error handler.
  const errorDocument =
    "<!doctype html><html><head></head><body><h1>Internal Server Error</h1><pre>" +
    "{\n  &quot;status&quot;: 500,\n  &quot;message&quot;: &quot;Internal Server Error&quot;\n}" +
    "</pre></body></html>";
  const expectedFaultDocument = {
    status: 500,
    contentType: "text/html; charset=utf-8",
    bodySha256: sha256(new TextEncoder().encode(errorDocument)),
    nativeHandlerObserved: false,
    redirected: false,
  };

  for (const executorCase of installedHostExecutorCases) {
    registerInstalledHostExecutorTest(executorCase, executorCase.normalTestName, async () => {
      const applicationName =
        executorCase.caseId === "NODE-BASELINE"
          ? "external Node Express app"
          : "external " + executorCase.caseId + " Express app";
      const evidencePrefix =
        executorCase.caseId === "NODE-BASELINE"
          ? "express"
          : "express-" + executorCase.caseId.toLowerCase();
      const { application, admission, buildDirectory, hostingVersion, nodePath } =
        await prepareInstalledNodeBuild(applicationName, evidencePrefix);

      const fixtureArguments = [
        join(application, "express-native-runtime.mjs"),
        buildDirectory,
        hostingVersion,
        "express",
        executorCase.caseId,
      ];
      const launch = buildInstalledHostExecutorCommand(
        executorCase,
        nodePath,
        admission,
        fixtureArguments,
      );
      const nodeResult = await runExternalCommand(
        launch.argv,
        application,
        90_000,
        admission,
        launch.caseId,
      );

      const result = JSON.parse(nodeResult.stdout.trim()) as {
        readonly nodeVersion: string;
        readonly executor: InstalledHostExecutorObservation;
        readonly hostParserObservation?: HostParserObservation;
        readonly packageResolution: InstalledHostPackageResolution;
        readonly hostingVersion: string;
        readonly expressVersion: string;
        readonly target: {
          readonly version: number;
          readonly runtime: string;
          readonly profile: string;
        };
        readonly frontend: { readonly status: number; readonly includesMarker: boolean };
        readonly faultDocument: typeof expectedFaultDocument;
        readonly binary: {
          readonly getStatus: number;
          readonly getBytes: number[];
          readonly headStatus: number;
          readonly headContentLength: string | null;
          readonly headBytes: number;
        };
        readonly backendBody: {
          readonly status: number;
          readonly body: { readonly source: string; readonly count: number };
          readonly sameRequest: boolean;
          readonly sameResponse: boolean;
          readonly transferEncoding: string | null;
        };
        readonly unreadPost: {
          readonly method: string;
          readonly path: string;
          readonly contentLength: string | null;
          readonly completeAtRouteEntry: boolean;
          readonly readableEndedAtRouteEntry: boolean;
          readonly readableLengthAtRouteEntry: number;
          readonly readableHighWaterMark: number;
          readonly readZeroReturnedNull: boolean;
          readonly continueObserved: boolean;
          readonly completeAtEofOffer: boolean;
          readonly readableEndedAtEofOffer: boolean;
          readonly readableLengthAtEofOffer: number;
          readonly abortedAtEofOffer: boolean;
          readonly expectedBodyLength: number;
          readonly responseStatus: number;
          readonly responseBody: string;
          readonly incomingEndObserved: boolean;
          readonly readableEndedAfterClose: boolean;
          readonly readableLengthAfterClose: number;
          readonly abortedAfterClose: boolean;
          readonly incomingClosed: boolean;
          readonly incomingAborted: boolean;
          readonly incomingSocketClosed: boolean;
          readonly incomingSocketCloseHadError: boolean;
          readonly clientClosed: boolean;
          readonly clientSocketClosed: boolean;
          readonly clientSocketCloseHadError: boolean;
          readonly serverClosed: boolean;
          readonly closeSnapshot: {
            readonly incomingEndObserved: boolean;
            readonly incomingClosed: boolean;
            readonly incomingSocketClosed: boolean;
            readonly serverClosed: boolean;
          };
          readonly responseArrivedBeforeRelease: boolean;
          readonly hostCloseStatus: string;
        };
        readonly backendError: {
          readonly status: number;
          readonly handledBy: string;
          readonly message: string;
        };
        readonly hostError: {
          readonly sameDispatchError: boolean;
          readonly status: number;
          readonly handledBy: string;
          readonly message: string;
          readonly messages: string[];
          readonly closeStatus: string;
          readonly closeMessages: string[];
          readonly nativeServerClosed: boolean;
        };
        readonly close: {
          readonly heldStatus: number;
          readonly cachedClosePromise: boolean;
          readonly settledBeforeRelease: boolean;
          readonly status: string;
          readonly nativeServerClosed: boolean;
        };
        readonly incompleteUpload: {
          readonly method: string;
          readonly path: string;
          readonly contentLength: string;
          readonly clientBytesSubmitted: number;
          readonly completeAtAdmission: boolean;
          readonly clientDestroyedAfterAdmission: boolean;
          readonly aborted: boolean;
          readonly incomingClosed: boolean;
          readonly completeAtClose: boolean;
          readonly clientClosed: boolean;
          readonly clientSocketClosed: boolean;
          readonly clientSocketCloseHadError: boolean;
          readonly closeSettledBeforeIncomingClose: boolean;
          readonly closeSettledBeforeIncomingSocketClose: boolean;
          readonly closeSettledBeforeServerClose: boolean;
          readonly responseStatus: number | null;
          readonly closeStatus: "fulfilled" | "rejected";
          readonly closeCauseRetained: boolean;
          readonly closeMessages: string[];
          readonly incomingSocketClosed: boolean;
          readonly incomingSocketCloseHadError: boolean;
          readonly incomingSocketErrors: unknown[];
          readonly serverClosed: boolean;
        };
        readonly postClose: {
          readonly rejectedResource: boolean;
          readonly status: number;
          readonly body: string;
        };
      };

      await expectInstalledHostExecutor(result.executor, executorCase, admission, nodePath);
      if (executorCase.caseId === "NODE-BASELINE") expect(result.nodeVersion).toBe("v22.23.2");
      expect(result.packageResolution).toMatchObject({
        hosting: {
          root: expect.any(String),
          version: hostingVersion,
          rootEntry: expect.any(String),
          expressNodeEntry: expect.any(String),
          nodeEntry: expect.any(String),
        },
        express: { root: expect.any(String), version: "5.2.1", entry: expect.any(String) },
      });
      expect(result.hostingVersion).toBe(hostingVersion);
      expect(result.expressVersion).toBe("5.2.1");
      expect(result.target).toEqual({ version: 1, runtime: "node", profile: "fetch" });
      expect(result.frontend).toEqual({ status: 200, includesMarker: true });
      expect(result.faultDocument).toEqual(expectedFaultDocument);
      expect(result.binary).toEqual({
        getStatus: 200,
        getBytes: [0, 127, 128, 255, 13, 10],
        headStatus: 200,
        headContentLength: "6",
        headBytes: 0,
      });
      expect(result.backendBody).toEqual({
        status: 200,
        body: { source: "chunked-request-body-crossed-hosting", count: 7 },
        sameRequest: true,
        sameResponse: true,
        transferEncoding: "chunked",
      });
      const expectedUnreadPostBody = "unread-request-body-remains-buffered";

      expect(result.unreadPost).toEqual({
        method: "POST",
        path: "/__hesperia_express_fixture/unread-post",
        contentLength: String(expectedUnreadPostBody.length),
        completeAtRouteEntry: false,
        readableEndedAtRouteEntry: false,
        readableLengthAtRouteEntry: 0,
        readableHighWaterMark: expect.any(Number),
        readZeroReturnedNull: true,
        continueObserved: true,
        completeAtEofOffer: true,
        readableEndedAtEofOffer: false,
        readableLengthAtEofOffer: expectedUnreadPostBody.length,
        abortedAtEofOffer: false,
        expectedBodyLength: expectedUnreadPostBody.length,
        responseStatus: 200,
        responseBody: "unread POST response completed after Host close",
        incomingEndObserved: true,
        readableEndedAfterClose: true,
        readableLengthAfterClose: 0,
        abortedAfterClose: false,
        incomingClosed: true,
        incomingAborted: false,
        incomingSocketClosed: true,
        incomingSocketCloseHadError: false,
        clientClosed: true,
        clientSocketClosed: true,
        clientSocketCloseHadError: false,
        serverClosed: true,
        closeSnapshot: {
          incomingEndObserved: true,
          incomingClosed: true,
          incomingSocketClosed: true,
          serverClosed: true,
        },
        responseArrivedBeforeRelease: false,
        hostCloseStatus: "fulfilled",
      });
      expect(result.unreadPost.readableHighWaterMark).toBeGreaterThan(
        expectedUnreadPostBody.length,
      );
      expect(result.backendError).toEqual({
        status: 500,
        handledBy: "express-error-middleware",
        message: "Express backend failure",
      });
      expect(result.hostError.status).toBe(500);
      expect(result.hostError.sameDispatchError).toBe(true);
      expect(result.hostError.handledBy).toBe("express-error-middleware");
      expect(result.hostError.messages).toContain(
        "The supplier control must use an exact loopback HTTP origin",
      );
      expect(result.hostError.closeStatus).toBe("rejected");
      expect(result.hostError.closeMessages).toContain(
        "The supplier control must use an exact loopback HTTP origin",
      );
      expect(result.hostError.nativeServerClosed).toBe(true);
      expect(result.close).toEqual({
        heldStatus: 200,
        cachedClosePromise: true,
        settledBeforeRelease: false,
        status: "fulfilled",
        nativeServerClosed: true,
      });
      expect(result.incompleteUpload).toMatchObject({
        method: "POST",
        path: "/app/",
        contentLength: "4096",
        clientBytesSubmitted: Buffer.byteLength("partial-upload-before-disconnect"),
        completeAtAdmission: false,
        clientDestroyedAfterAdmission: true,
        aborted: true,
        incomingClosed: true,
        completeAtClose: false,
        clientClosed: true,
        clientSocketClosed: true,
        closeSettledBeforeIncomingClose: false,
        closeSettledBeforeIncomingSocketClose: false,
        closeSettledBeforeServerClose: false,
        incomingSocketClosed: true,
        serverClosed: true,
      });
      expect(["fulfilled", "rejected"]).toContain(result.incompleteUpload.closeStatus);
      expect(result.incompleteUpload.closeCauseRetained).toBe(
        result.incompleteUpload.closeStatus === "rejected",
      );
      expect(result.incompleteUpload.clientBytesSubmitted).toBeGreaterThan(0);
      expect(result.incompleteUpload.clientBytesSubmitted).toBeLessThan(4096);
      expect(result.postClose).toEqual({
        rejectedResource: true,
        status: 200,
        body: "app-unchanged-after-closed-resource-rejection",
      });
      await recordInstalledHostParserObservation({
        observation: result.hostParserObservation,
        executorCase,
        executor: result.executor,
        packageResolution: result.packageResolution,
        mode: "express",
        command: launch.argv,
        cwd: application,
        application,
        buildDirectory,
        stdout: nodeResult.stdout,
        stderr: nodeResult.stderr,
        evidencePrefix,
        admission,
      });
    });
  }

  const nodeFrameworkCases = [
    {
      framework: "fastify",
      label: "Fastify",
      fixture: "fastify-native-runtime.mjs",
      versions: {
        fastify: "5.12.4",
      },
    },
    {
      framework: "nest-express",
      label: "Nest Express",
      fixture: "nest-express-native-runtime.mjs",
      versions: {
        "@nestjs/common": "12.0.3",
        "@nestjs/core": "12.0.3",
        "@nestjs/platform-express": "12.0.3",
        express: "5.2.1",
      },
    },
    {
      framework: "nest-fastify",
      label: "Nest Fastify",
      fixture: "nest-fastify-native-runtime.mjs",
      versions: {
        "@nestjs/common": "12.0.3",
        "@nestjs/core": "12.0.3",
        "@nestjs/platform-fastify": "12.0.3",
        fastify: "5.12.4",
      },
    },
  ] as const;

  interface NodeFrameworkResult {
    readonly framework: string;
    readonly nodeVersion: string;
    readonly hostingVersion: string;
    readonly versions: Readonly<Record<string, string>>;
    readonly target: {
      readonly version: number;
      readonly runtime: string;
      readonly profile: string;
    };
    readonly frontend: { readonly status: number; readonly includesMarker: boolean };
    readonly faultDocument: typeof expectedFaultDocument;
    readonly backend: {
      readonly status: number;
      readonly body: { readonly source: string; readonly count: number };
      readonly sameRequest: boolean;
      readonly sameResponse: boolean;
    };
    readonly applicationClose: {
      readonly pendingBeforeRelease: boolean;
      readonly returnedObserved: boolean;
      readonly serverClosed: boolean;
    };
    readonly hostingClose: {
      readonly cachedClosePromise: boolean;
      readonly pendingBeforeRelease: boolean;
      readonly returnedObserved: boolean;
      readonly serverClosed: boolean;
    };
    readonly hostFailure: {
      readonly status: number;
      readonly nativeHandlerObserved: boolean;
      readonly cleanupFailureRetained: boolean;
      readonly serverClosed: boolean;
    };
  }

  for (const frameworkCase of nodeFrameworkCases) {
    test(
      `installed ${frameworkCase.label} preserves native request and shutdown ownership`,
      withAdmittedTestBody(async () => {
        await getInstalledWorkspace();

        if (!usesNodeFrameworkProfile(admittedConsumer)) return;

        const { application, admission, buildDirectory, hostingVersion, nodePath } =
          await prepareInstalledNodeBuild(
            `external ${frameworkCase.framework} app`,
            frameworkCase.framework,
            frameworkCase.fixture,
          );

        if (!usesNodeFrameworkProfile(admission))
          throw new Error(
            "Native framework cases require the reviewed Node framework admitted-consumer profile",
          );

        const moduleRoot =
          admission?.nodeModulesRoot ??
          (await realpath(join(getInstalledModuleRoot(), "node_modules")));
        const nativeResult = await runExternalCommand(
          [
            nodePath,
            join(application, frameworkCase.fixture),
            buildDirectory,
            hostingVersion,
            moduleRoot,
          ],
          application,
          90_000,
          admission,
        );
        const result = JSON.parse(nativeResult.stdout.trim()) as NodeFrameworkResult;

        expect(result.framework).toBe(frameworkCase.framework);
        expect(result.nodeVersion).toBe("v22.23.2");
        expect(result.hostingVersion).toBe(hostingVersion);
        expect(result.versions).toMatchObject(frameworkCase.versions);
        expect(result.target).toEqual({ version: 1, runtime: "node", profile: "fetch" });
        expect(result.frontend).toEqual({ status: 200, includesMarker: true });
        expect(result.faultDocument).toEqual(expectedFaultDocument);
        expect(result.backend).toEqual({
          status: 200,
          body: { source: "native-framework-body", count: 7 },
          sameRequest: true,
          sameResponse: true,
        });
        expect(result.applicationClose).toEqual({
          pendingBeforeRelease: true,
          returnedObserved: true,
          serverClosed: true,
        });
        expect(result.hostingClose).toEqual({
          cachedClosePromise: true,
          pendingBeforeRelease: true,
          returnedObserved: true,
          serverClosed: true,
        });
        expect(result.hostFailure).toEqual({
          status: 500,
          nativeHandlerObserved: true,
          cleanupFailureRetained: true,
          serverClosed: true,
        });

        if (admission) {
          await guardedOperation(privateTestGuard, () =>
            createAdmittedEvidenceFile(
              admission,
              `${frameworkCase.framework}-native-result.json`,
              JSON.stringify({ ...nativeResult, parsed: result }, null, 2) + "\n",
            ),
          );
        }
      }),
      120_000,
    );
  }

  for (const executorCase of installedHostExecutorCases) {
    registerInstalledHostExecutorTest(executorCase, executorCase.retirementTestName, async () => {
      const applicationName =
        executorCase.caseId === "NODE-BASELINE"
          ? "external Node supplier-retirement app"
          : "external " + executorCase.caseId + " supplier-retirement app";
      const evidencePrefix =
        executorCase.caseId === "NODE-BASELINE"
          ? "supplier-retirement"
          : executorCase.caseId.toLowerCase() + "-supplier-retirement";
      const { application, admission, buildDirectory, hostingVersion, nodePath } =
        await prepareInstalledNodeBuild(applicationName, evidencePrefix);

      const fixtureArguments = [
        join(application, "express-native-runtime.mjs"),
        buildDirectory,
        hostingVersion,
        "supplier-retirement",
        executorCase.caseId,
      ];
      const launch = buildInstalledHostExecutorCommand(
        executorCase,
        nodePath,
        admission,
        fixtureArguments,
      );
      const supplierOutput = await runExternalCommand(
        launch.argv,
        application,
        90_000,
        admission,
        launch.caseId,
      );

      if (admission)
        await guardedOperation(privateTestGuard, () =>
          createAdmittedEvidenceFile(
            admission,
            executorCase.caseId === "NODE-BASELINE"
              ? "supplier-retirement-output.json"
              : executorCase.caseId.toLowerCase() + "-supplier-retirement-output.json",
            `${JSON.stringify(supplierOutput, null, 2)}\n`,
          ),
        );

      const supplierResult = JSON.parse(supplierOutput.stdout.trim()) as {
        readonly nodeVersion: string;
        readonly executor: InstalledHostExecutorObservation;
        readonly hostParserObservation?: HostParserObservation;
        readonly packageResolution: InstalledHostPackageResolution;
        readonly hostingVersion: string;
        readonly expressVersion: string;
        readonly target: {
          readonly version: number;
          readonly runtime: string;
          readonly profile: string;
        };
        readonly supplierRetirement: {
          readonly originalRequest: {
            readonly method: string;
            readonly url: string;
            readonly accept: string;
          };
          readonly supplierEntry: {
            readonly method: string;
            readonly path: string;
            readonly originalMethod: string | null;
            readonly originalUrl: string | null;
          };
          readonly hostAbort: { readonly status: string; readonly sameReason: boolean };
          readonly close: {
            readonly cachedPromise: boolean;
            readonly settledBeforeRelease: boolean;
            readonly status: string;
            readonly errorTree: unknown;
            readonly deliveryReferences: number;
            readonly failureNodes: readonly { readonly name: string; readonly message: string }[];
          };
          readonly supplierReturn: {
            readonly method: string;
            readonly path: string;
            readonly originalMethod: string | null;
            readonly originalUrl: string | null;
            readonly release: string | null;
          };
          readonly controlService: {
            readonly errors: readonly unknown[];
            readonly closed: boolean;
            readonly openSockets: number;
          };
        };
      };

      await expectInstalledHostExecutor(supplierResult.executor, executorCase, admission, nodePath);

      if (executorCase.caseId === "NODE-BASELINE")
        expect(supplierResult.nodeVersion).toBe("v22.23.2");

      expect(supplierResult.packageResolution).toMatchObject({
        hosting: {
          root: expect.any(String),
          version: hostingVersion,
          rootEntry: expect.any(String),
          expressNodeEntry: expect.any(String),
          nodeEntry: expect.any(String),
        },
        express: { root: expect.any(String), version: "5.2.1", entry: expect.any(String) },
      });
      expect(supplierResult.hostingVersion).toBe(hostingVersion);
      expect(supplierResult.expressVersion).toBe("5.2.1");
      expect(supplierResult.target).toEqual({ version: 1, runtime: "node", profile: "fetch" });
      expect(supplierResult.supplierRetirement.originalRequest).toEqual({
        method: "GET",
        url: "http://hesperia.test/app/",
        accept: "text/html",
      });
      expect(supplierResult.supplierRetirement.supplierEntry).toEqual({
        method: "POST",
        path: "/supplier/hold",
        originalMethod: "GET",
        originalUrl: "http://hesperia.test/app/",
      });
      expect(supplierResult.supplierRetirement.hostAbort).toEqual({
        status: "rejected",
        sameReason: true,
      });
      expect(supplierResult.supplierRetirement.close.cachedPromise).toBe(true);
      expect(supplierResult.supplierRetirement.close.settledBeforeRelease).toBe(false);
      expect(supplierResult.supplierRetirement.close.status).toBe("rejected");
      expect(supplierResult.supplierRetirement.close.errorTree).toEqual(expect.any(Object));

      const expectedSupplierCloseFailures = [
        {
          name: "TypeError",
          message: "Ordinary Host.handle has no observed native delivery operation",
        },
        {
          name: "NativeModuleLifetimeError",
          message: "Captured native module ownership is incomplete; staging is retained",
        },
      ];

      expect(supplierResult.supplierRetirement.close.deliveryReferences).toBe(2);
      expect(supplierResult.supplierRetirement.close.failureNodes).toHaveLength(
        expectedSupplierCloseFailures.length,
      );

      for (const failure of expectedSupplierCloseFailures)
        expect(supplierResult.supplierRetirement.close.failureNodes).toContainEqual(failure);

      expect(supplierResult.supplierRetirement.supplierReturn).toEqual({
        method: "POST",
        path: "/supplier/returned",
        originalMethod: "GET",
        originalUrl: "http://hesperia.test/app/",
        release: "hesperia-supplier-release-confirmed",
      });
      expect(supplierResult.supplierRetirement.controlService).toEqual({
        errors: [],
        closed: true,
        openSockets: 0,
      });
      await recordInstalledHostParserObservation({
        observation: supplierResult.hostParserObservation,
        executorCase,
        executor: supplierResult.executor,
        packageResolution: supplierResult.packageResolution,
        mode: "supplier-retirement",
        command: launch.argv,
        cwd: application,
        application,
        buildDirectory,
        stdout: supplierOutput.stdout,
        stderr: supplierOutput.stderr,
        evidencePrefix,
        admission,
      });
    });
  }
}

if (runH3NodeCase) {
  test(
    "installed Node H3 preserves the native pair and H3 final response lifecycle",
    withAdmittedTestBody(async () => {
      const { application, admission, buildDirectory, hostingVersion, runtimePath } =
        await prepareInstalledH3Build("node", "external Node H3 app", "h3-node");
      const runtimeOutput = await runExternalCommand(
        [
          runtimePath,
          join(application, "h3-node-native-runtime.mjs"),
          buildDirectory,
          hostingVersion,
        ],
        application,
        90_000,
        admission,
      );
      const result = JSON.parse(runtimeOutput.stdout.trim()) as {
        readonly nodeVersion: string;
        readonly hostingVersion: string;
        readonly h3Version: string;
        readonly srvxVersion: string;
        readonly target: {
          readonly version: number;
          readonly runtime: string;
          readonly profile: string;
        };
        readonly same: {
          readonly status: number;
          readonly headers: Readonly<Record<string, string | null>>;
          readonly cookies: readonly string[];
          readonly body: string;
        };
        readonly onResponseGate: {
          readonly completedBeforeRelease: boolean;
          readonly returnedBeforeRelease: boolean;
          readonly finalHeader: string;
        };
        readonly transformed: {
          readonly status: number;
          readonly includesUppercaseMarker: boolean;
        };
        readonly nodeResponse: {
          readonly status: number;
          readonly bodyIncludesLoaderState: boolean;
          readonly header: string;
        };
        readonly replaced: { readonly status: number; readonly body: string };
        readonly consumed: { readonly status: number; readonly body: string };
        readonly head: { readonly status: number; readonly bodyBytes: number };
        readonly unreadPost: { readonly status: number; readonly body: string };
        readonly claimedNotFound: {
          readonly status: number;
          readonly headers: Readonly<Record<string, string | null>>;
          readonly cookies: readonly string[];
        };
        readonly preClaimError: {
          readonly status: number;
          readonly headers: Readonly<Record<string, string | null>>;
          readonly cookies: readonly string[];
        };
        readonly postClaimError: {
          readonly status: number;
          readonly headers: Readonly<Record<string, string | null>>;
          readonly cookies: readonly string[];
        };
        readonly close: {
          readonly cachedPromise: boolean;
          readonly settledBeforeHostEntry: boolean;
          readonly settledBeforeHostFinalResponse: boolean;
          readonly settledBeforeLoaderRelease: boolean;
          readonly settledBeforeFinalSelection: boolean;
          readonly status: string;
          readonly nativeServerClosed: boolean;
          readonly lateFinalObserved: boolean;
          readonly originalBodyPullStarted: boolean;
          readonly originalBodyCompleted: boolean;
          readonly originalBodyCancelled: boolean;
          readonly beforeHostFinalCompleted: boolean;
          readonly afterSelectionCompleted: boolean;
        };
        readonly beforeHostRequestOutcome: string;
        readonly afterSelectionRequestOutcome: string;
        readonly lateRequestOutcome: string;
      };

      expect(result.nodeVersion).toBe("v22.23.2");
      expect(result.hostingVersion).toBe(hostingVersion);
      expect(result.h3Version).toBe("2.0.8");
      expect(result.srvxVersion).toBe("1.0.6");
      expect(result.target).toEqual({ version: 1, runtime: "node", profile: "fetch" });
      expect(result.same.status).toBe(200);
      expect(result.same.headers).toEqual({
        afterNext: "ran",
        eventRequestKind: "node-wrapper",
        eventUrlPath: "/app/child",
        nodeResponse: null,
        onResponse: "awaited",
        preparedSuccess: "success-view",
        preparedError: null,
        errorHook: null,
      });
      expect(result.same.body).toContain("/app/child|true|set-value|first, second|true|true");
      expect(result.same.cookies).toContain("h3-success-prepared=1; Path=/; HttpOnly");
      expect(result.same.cookies).toContain("h3-after-next=1; Path=/; HttpOnly");
      expect(result.same.cookies).toContain("h3-terminal=awaited; Path=/; HttpOnly");
      expect(result.onResponseGate).toEqual({
        completedBeforeRelease: false,
        returnedBeforeRelease: false,
        finalHeader: "awaited",
      });
      expect(result.transformed).toEqual({ status: 200, includesUppercaseMarker: true });
      expect(result.nodeResponse).toEqual({
        status: 200,
        bodyIncludesLoaderState: true,
        header: "srvx-node-response",
      });
      expect(result.replaced).toMatchObject({ status: 200, body: "H3_REPLACED_RESPONSE" });
      expect(result.consumed).toMatchObject({ status: 200, body: "H3_CONSUMED_RESPONSE" });
      expect(result.head).toEqual({ status: 200, bodyBytes: 0 });
      expect(result.unreadPost).toEqual({ status: 200, body: "fallthrough:unread-post-body" });
      expect(result.claimedNotFound.status).toBe(404);
      expect(result.claimedNotFound.headers.preparedError).toBe("error-view");
      expect(result.claimedNotFound.headers.preparedSuccess).toBeNull();
      expect(result.claimedNotFound.cookies).toContain("h3-error-prepared=1; Path=/; HttpOnly");
      expect(result.preClaimError.status).toBe(500);
      expect(result.preClaimError.headers.errorHook).toBe("handled");
      expect(result.postClaimError.status).toBe(500);
      expect(result.postClaimError.headers.preparedSuccess).toBeNull();
      expect(result.postClaimError.cookies).toContain("h3-error-hook=1; Path=/; HttpOnly");
      expect(result.postClaimError.cookies).not.toContain(
        "h3-success-prepared=1; Path=/; HttpOnly",
      );
      expect(result.close).toMatchObject({
        cachedPromise: true,
        settledBeforeHostEntry: false,
        settledBeforeHostFinalResponse: false,
        settledBeforeLoaderRelease: false,
        settledBeforeFinalSelection: false,
        nativeServerClosed: true,
        lateFinalObserved: true,
        beforeHostFinalCompleted: true,
        afterSelectionCompleted: true,
      });
      expect(result.close.originalBodyCompleted || result.close.originalBodyCancelled).toBe(true);
      expect(result.beforeHostRequestOutcome).toBe("AbortError");
      expect(result.afterSelectionRequestOutcome).toBe("AbortError");
      expect(result.lateRequestOutcome).toBe("AbortError");

      if (admission)
        await guardedOperation(privateTestGuard, () =>
          createAdmittedEvidenceFile(
            admission,
            "h3-node-native-runtime-output.json",
            JSON.stringify({ ...runtimeOutput, parsed: result }, null, 2) + "\n",
          ),
        );
    }),
    120_000,
  );
}

if (!anyAdmissionRequested) {
  const bunHonoPageCases = [
    {
      name: "packed Bun Hono middleware serves a mounted typed Page loader and falls through on a miss",
      applicationDirectory: "external Bun Hono Page app",
      driverFilename: bunHonoDrivers.page,
    },
    {
      name: "packed Bun Hono serves native HTML and Data-only loader data from one build",
      applicationDirectory: "external Bun Hono mixed route app",
      driverFilename: bunHonoDrivers.mixed,
    },
  ];

  for (const { name, applicationDirectory, driverFilename } of bunHonoPageCases) {
    test(
      name,
      async () => {
        const workspace = await getInstalledWorkspace();
        const application = join(workspace, applicationDirectory);
        const driver = join(application, driverFilename);
        const honoPackage = JSON.parse(
          await readFile(join(workspace, "node_modules", "hono", "package.json"), "utf8"),
        ) as { readonly version?: unknown };

        expect(honoPackage.version).toBe(installedHonoVersion);

        applicationDirectories.push(application);
        await createTestDirectory(application);
        await copyTestFile(join(workspace, driverFilename), driver);
        await runExternalCommand([process.execPath, driver], application, 90_000);
      },
      120_000,
    );
  }
}

async function stageDistinctWindowsCarrierPackage(
  workspace: string,
  consumer: string,
  pin: WindowsCarrierArchive,
  setup: SetupGuard,
  archiveDirectory = consumer,
): Promise<void> {
  const original = join(workspace, "node_modules", pin.packagePath);
  const destination = join(consumer, "node_modules", pin.packagePath);
  const originalArchive = await guardedOperation(setup, () => readFile(pin.archive));

  expect(sha256(originalArchive)).toBe(pin.sha256);
  const archive = join(archiveDirectory, basename(pin.archive));

  await guardedOperation(setup, () => mkdir(archiveDirectory, { recursive: true }));
  await guardedOperation(setup, () => writeFile(archive, originalArchive, { flag: "wx" }));
  const archiveArgument = "./" + basename(archive);
  const runTar = (...args: string[]) =>
    runCommand(["tar", ...args], dirname(archive), commandTimeoutMs, setup);
  const archiveDigest = async () => sha256(await guardedOperation(setup, () => readFile(archive)));

  expect(await archiveDigest()).toBe(pin.sha256);
  const listing = await runTar("-tvf", archiveArgument);
  const files = new Set<string>();
  const entries = new Set<string>();

  for (const line of listing.stdout.trimEnd().split(/\r?\n/u)) {
    const member = /^([-d])\S+.* (package\/[\w./-]*)$/u.exec(line);

    if (!member) throw new Error("Windows carrier archive contains a nonregular member");

    const relativePath = member[2]!.slice("package/".length).replace(/\/$/u, "");

    if (!relativePath && member[1] === "d") continue;

    const segments = relativePath.split("/");
    const key = relativePath.toLowerCase();

    if (
      entries.has(key) ||
      segments.some(
        (segment) =>
          !segment ||
          segment.endsWith(".") ||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(segment),
      )
    )
      throw new Error("Windows carrier archive contains an ambiguous package path");

    entries.add(key);
    if (member[1] === "-") files.add(relativePath);
  }

  if (!files.has("package.json")) throw new Error("Windows carrier archive has no manifest");

  const extraction = await guardedOperation(setup, async () => {
    await mkdir(destination, { recursive: true });
    const directory = await lstat(destination);
    const cwd = realpathSync.native(destination);
    const relativeArchive = relative(cwd, archive).replaceAll("\\", "/");

    if (
      !directory.isDirectory() ||
      directory.isSymbolicLink() ||
      cwd.toLowerCase() !== resolve(destination).toLowerCase() ||
      !relativeArchive ||
      isAbsolute(relativeArchive) ||
      realpathSync.native(resolve(cwd, relativeArchive)) !== realpathSync.native(archive)
    )
      throw new Error("Windows carrier extraction escaped its verified directory or archive");

    return { cwd, archive: "./" + relativeArchive };
  });

  await runCommand(
    ["tar", "-xf", extraction.archive, "--strip-components", "1"],
    extraction.cwd,
    commandTimeoutMs,
    setup,
  );
  expect(await archiveDigest()).toBe(pin.sha256);

  let found = 0;

  async function compareDirectory(source: string, target: string): Promise<void> {
    const sourceInfo = await guardedOperation(setup, () => lstat(source, { bigint: true }));
    const targetInfo = await guardedOperation(setup, () => lstat(target, { bigint: true }));

    if (
      !sourceInfo.isDirectory() ||
      !targetInfo.isDirectory() ||
      sourceInfo.ino <= 0n ||
      targetInfo.ino <= 0n ||
      (sourceInfo.dev === targetInfo.dev && sourceInfo.ino === targetInfo.ino)
    )
      throw new Error("Windows carrier packages do not have distinct physical directories");

    const names = await guardedOperation(setup, () => readdir(source));
    const installTag = names.indexOf(".bun-tag");

    if (source === original && installTag >= 0 && !entries.has(".bun-tag")) {
      const tag = await guardedOperation(setup, () => lstat(join(source, ".bun-tag")));

      if (!tag.isFile())
        throw new Error("Windows carrier installation metadata is not a regular file");

      names.splice(installTag, 1);
    }

    expect((await guardedOperation(setup, () => readdir(target))).sort()).toEqual(names.sort());

    for (const name of names) {
      const sourcePath = join(source, name);
      const targetPath = join(target, name);
      const [sourceFile, targetFile] = await guardedOperation(setup, () =>
        Promise.all([lstat(sourcePath, { bigint: true }), lstat(targetPath, { bigint: true })]),
      );

      if (sourceFile.isDirectory() && targetFile.isDirectory()) {
        await compareDirectory(sourcePath, targetPath);
        continue;
      }

      if (
        !sourceFile.isFile() ||
        !targetFile.isFile() ||
        sourceFile.ino <= 0n ||
        targetFile.ino <= 0n ||
        (sourceFile.dev === targetFile.dev && sourceFile.ino === targetFile.ino) ||
        !files.has(relative(original, sourcePath).replaceAll("\\", "/"))
      )
        throw new Error("Windows carrier archives do not match distinct physical installed files");

      const [sourceBytes, targetBytes] = await guardedOperation(setup, () =>
        Promise.all([readFile(sourcePath), readFile(targetPath)]),
      );

      expect(sourceBytes.equals(targetBytes)).toBe(true);
      found++;
    }
  }

  await compareDirectory(original, destination);
  expect(found).toBe(files.size);
}

if (!anyAdmissionRequested) {
  test.skipIf(process.platform !== "win32")(
    "packed Windows carrier admits the same installation and refuses a distinct byte-identical installation",
    async () => {
      const setup = createSetupGuard(210_000);
      const workspace = await getInstalledWorkspace();

      if (!windowsCarrierArchives)
        throw new Error("The packed Windows carrier control requires its original archive pins");

      const scratch = await guardedOperation(setup, async () => {
        const directory = await mkdtemp(join(workspace, "carrier-proof-"));

        retainedWindowsCarrierApplications.add(directory);
        return directory;
      });
      const canonicalScratch = realpathSync.native(scratch);
      const secondConsumer = join(canonicalScratch, "distinct-consumer");
      const canonicalDriver = join(canonicalScratch, windowsCarrierDriver);
      const secondDriver = join(secondConsumer, windowsCarrierDriver);
      const build = join(canonicalScratch, "application", ".hesperia", "build");
      const invoke = async (
        driver: string,
        mode: string,
        argument: string,
        installedRoot = workspace,
        stagingParent?: string,
      ) => {
        const command = [process.execPath, driver, mode, argument, installedRoot];

        if (stagingParent) command.push(stagingParent);

        const result = await runCommand(command, dirname(driver), 90_000, setup);
        const lines = result.stdout.trimEnd().split(/\r?\n/u);
        const receipt = lines.at(-1);

        if (!receipt) throw new Error("The Windows carrier control returned no receipt");

        return JSON.parse(receipt) as {
          readonly windowsCarrier: string;
          readonly samePhysicalPackage?: boolean;
          readonly privateIssuerRefused?: boolean;
          readonly styleIssuerRefused?: boolean;
          readonly parserImportsVerified?: boolean;
          readonly buildIdentity?: string;
          readonly alternateScratch?: string;
        };
      };

      await guardedOperation(setup, () =>
        copyFile(join(import.meta.dir, "fixtures", windowsCarrierDriver), canonicalDriver),
      );
      const tsconfig = join(scratch, "tsconfig.carrier-control.json");

      await guardedOperation(setup, () =>
        writeFile(
          tsconfig,
          JSON.stringify({
            extends: join(workspace, "h3-bun-native-consumer-tsconfig.json"),
            files: [windowsCarrierDriver],
          }),
          { flag: "wx" },
        ),
      );
      await runCommand(
        [
          process.execPath,
          join(workspace, "node_modules", "typescript", "bin", "tsc"),
          "--project",
          tsconfig,
        ],
        scratch,
        commandTimeoutMs,
        setup,
      );

      const alias = await invoke(canonicalDriver, "locate-alias", canonicalScratch);

      if (alias.windowsCarrier !== "explicit-short-path" || !alias.alternateScratch)
        throw new Error("The Windows carrier control did not obtain a verified short path");

      expect(
        await invoke(
          join(alias.alternateScratch, windowsCarrierDriver),
          "prepare",
          join(alias.alternateScratch, "application"),
        ),
      ).toEqual({ windowsCarrier: "prepared" });
      const stagingParent = await guardedOperation(setup, async () => {
        const directory = await mkdtemp(join(tmpdir(), "hesperia-carrier-staging-"));

        retainedWindowsCarrierApplications.add(directory);
        return directory;
      });
      const mounted = await invoke(canonicalDriver, "serve", build, workspace, stagingParent);

      await guardedOperation(setup, () => rmdir(stagingParent));
      retainedWindowsCarrierApplications.delete(stagingParent);

      expect(mounted).toEqual({
        windowsCarrier: "mounted-and-closed",
        buildIdentity: expect.any(String),
      });
      const same = await invoke(canonicalDriver, "observe-same", build);

      expect(same).toEqual({
        windowsCarrier: "observed",
        samePhysicalPackage: true,
        buildIdentity: mounted.buildIdentity,
        privateIssuerRefused: true,
        styleIssuerRefused: true,
        parserImportsVerified: true,
      });

      const hosting = windowsCarrierArchives.find((pin) => pin.packagePath === "@hesperia/hosting");

      if (!hosting) throw new Error("The Windows carrier control requires its Hosting archive");

      await stageDistinctWindowsCarrierPackage(workspace, secondConsumer, hosting, setup);
      await guardedOperation(setup, () => copyFile(canonicalDriver, secondDriver));
      expect(await invoke(secondDriver, "refuse-hosting", build)).toEqual({
        windowsCarrier: "distinct-hosting-refused",
        buildIdentity: mounted.buildIdentity,
      });

      for (const pin of windowsCarrierArchives) {
        if (pin === hosting) continue;

        await stageDistinctWindowsCarrierPackage(workspace, secondConsumer, pin, setup);
      }

      expect(await invoke(secondDriver, "observe-distinct", build, secondConsumer)).toEqual({
        windowsCarrier: "observed",
        samePhysicalPackage: false,
        buildIdentity: same.buildIdentity,
      });
      expect(await invoke(secondDriver, "refuse", build, secondConsumer)).toEqual({
        windowsCarrier: "distinct-installation-refused",
        buildIdentity: same.buildIdentity,
      });

      retainedWindowsCarrierApplications.delete(scratch);
      applicationDirectories.push(scratch);
    },
    240_000,
  );
}

if (!anyAdmissionRequested) {
  test.skipIf(process.platform !== "win32")(
    "packed Windows Native Host admits the same Aeolia and refuses a distinct byte-identical copy",
    async () => {
      const setup = createSetupGuard(210_000);
      const workspace = await getInstalledWorkspace();

      if (!windowsCarrierArchives || !windowsAeoliaArchive)
        throw new Error("The Windows Aeolia control requires the exact original archive pins");

      const scratch = await guardedOperation(setup, async () => {
        const directory = await mkdtemp(join(workspace, "aeolia-proof-"));

        retainedWindowsCarrierApplications.add(directory);
        return directory;
      });
      const consumer = realpathSync.native(scratch);
      const driver = join(consumer, windowsCarrierDriver);
      const build = join(consumer, "application", ".hesperia", "build");
      const tsconfig = join(consumer, "tsconfig.aeolia-control.json");
      const ancestorAeolia = join(await realpath(workspace), "node_modules", "aeolia");
      const privateHesperia = join(consumer, "node_modules", "hesperia");
      const distinctAeolia = join(privateHesperia, "node_modules", "aeolia");
      const invoke = async (
        filename: string,
        mode: string,
        argument: string,
        installedRoot: string,
        ...parameters: string[]
      ) => {
        const result = await runCommand(
          [process.execPath, filename, mode, argument, installedRoot, ...parameters],
          dirname(filename),
          90_000,
          setup,
        );
        const receipt = result.stdout.trimEnd().split(/\r?\n/u).at(-1);

        if (!receipt) throw new Error("The Windows Aeolia control returned no receipt");
        return JSON.parse(receipt) as {
          readonly windowsCarrier?: string;
          readonly alternateScratch?: string;
          readonly windowsAeolia?: string;
          readonly buildIdentity?: string;
          readonly evidenceDigest?: string;
          readonly issuerIdentity?: string;
          readonly sdkIdentity?: string;
          readonly ordinal?: number;
        };
      };

      await guardedOperation(setup, () =>
        copyFile(join(import.meta.dir, "fixtures", windowsCarrierDriver), driver),
      );
      const alias = await invoke(driver, "locate-alias", consumer, workspace);

      if (alias.windowsCarrier !== "explicit-short-path" || !alias.alternateScratch)
        throw new Error("The Windows Aeolia control did not obtain a verified short path");

      for (const pin of windowsCarrierArchives)
        await stageDistinctWindowsCarrierPackage(workspace, consumer, pin, setup);

      await guardedOperation(setup, () =>
        writeFile(
          tsconfig,
          JSON.stringify({
            extends: join(workspace, "h3-bun-native-consumer-tsconfig.json"),
            files: [windowsCarrierDriver],
          }),
          { flag: "wx" },
        ),
      );
      await runCommand(
        [
          process.execPath,
          join(workspace, "node_modules", "typescript", "bin", "tsc"),
          "--project",
          tsconfig,
        ],
        consumer,
        commandTimeoutMs,
        setup,
      );
      expect(
        await invoke(
          join(alias.alternateScratch, windowsCarrierDriver),
          "prepare",
          join(alias.alternateScratch, "application"),
          consumer,
        ),
      ).toEqual({ windowsCarrier: "prepared" });

      const same = await invoke(driver, "observe-same-aeolia", build, consumer, ancestorAeolia);

      expect(same).toEqual({
        windowsAeolia: "same-installation-observed",
        buildIdentity: expect.any(String),
        evidenceDigest: expect.any(String),
        issuerIdentity: expect.any(String),
        sdkIdentity: expect.any(String),
        ordinal: expect.any(Number),
      });
      expect(
        await invoke(driver, "serve-aeolia", build, consumer, ancestorAeolia, JSON.stringify(same)),
      ).toEqual({ windowsCarrier: "mounted-and-closed", buildIdentity: same.buildIdentity });

      await guardedOperation(setup, async () => {
        const issuer = await lstat(privateHesperia);

        if (
          !issuer.isDirectory() ||
          issuer.isSymbolicLink() ||
          realpathSync.native(privateHesperia).toLowerCase() !== privateHesperia.toLowerCase()
        )
          throw new Error("The private Hesperia package no longer owns the nested Aeolia slot");

        await mkdir(join(privateHesperia, "node_modules"));
      });
      await stageDistinctWindowsCarrierPackage(
        workspace,
        privateHesperia,
        windowsAeoliaArchive,
        setup,
        join(consumer, "aeolia-archive"),
      );
      const distinct = await invoke(
        driver,
        "observe-distinct-aeolia",
        build,
        consumer,
        distinctAeolia,
      );

      expect(distinct).toEqual({
        ...same,
        windowsAeolia: "distinct-installation-observed",
        sdkIdentity: expect.any(String),
      });
      expect(distinct.sdkIdentity).not.toBe(same.sdkIdentity);
      expect(
        await invoke(
          driver,
          "refuse-aeolia",
          build,
          consumer,
          distinctAeolia,
          JSON.stringify(distinct),
        ),
      ).toEqual({
        windowsAeolia: "distinct-installation-refused",
        buildIdentity: same.buildIdentity,
      });

      retainedWindowsCarrierApplications.delete(scratch);
      applicationDirectories.push(scratch);
    },
    240_000,
  );
}

async function runInstalledDataResume(mode: boolean | "channel") {
  const observed = mode === true;
  const channel = mode === "channel";
  const deadlineAt = Date.now() + 200_000;
  const workspace = await getInstalledWorkspace();

  if (channel && process.platform === "win32") {
    if (!windowsGrpcArchive)
      throw new Error("The installed Channel control requires its original gRPC archive pin");

    const setup = createSetupGuard(200_000, undefined, deadlineAt);
    const scratch = await guardedOperation(setup, async () => {
      const directory = await mkdtemp(join(workspace, "channel-grpc-proof-"));

      retainedWindowsCarrierApplications.add(directory);
      return directory;
    });

    await stageDistinctWindowsCarrierPackage(
      workspace,
      realpathSync.native(scratch),
      windowsGrpcArchive,
      setup,
    );
    await guardedOperation(setup, () => rm(scratch, { recursive: true, force: true }));
    retainedWindowsCarrierApplications.delete(scratch);
  }

  const application = join(
    workspace,
    channel
      ? "external Native Channel resume app"
      : observed
        ? "external Native observed Query app"
        : "external Native Query result app",
  );
  const fixture = join(
    import.meta.dir,
    "fixtures",
    "applications",
    channel ? "channel-resume" : "query-result",
  );
  const driverName = channel ? bunHonoDrivers.channel : bunHonoDrivers.query;
  const driver = join(application, driverName);

  applicationDirectories.push(application);
  await createTestDirectory(join(application, "src", "routes"));

  for (const file of [
    "api.ts",
    "app.config.ts",
    "app.tsx",
    "hesperia.config.json",
    "server-data-binding.ts",
    "tsconfig.json",
    "src/routes/+page.tsx",
    "src/routes/+route.ts",
    "src/routes/+loading.tsx",
  ]) {
    const source =
      observed && file === "api.ts"
        ? "observed-api.ts"
        : observed && file === "src/routes/+page.tsx"
          ? "observed-page.tsx"
          : file;

    await copyTestFile(join(fixture, source), join(application, file));
  }

  if (observed) {
    await copyTestFile(
      join(fixture, "observed-query.tsx"),
      join(application, "observed-query.tsx"),
    );
  } else if (!channel) {
    const local = join("src", "routes", "local-only");

    await createTestDirectory(join(application, local));
    await copyTestFile(join(fixture, "local-api.ts"), join(application, "local-api.ts"));
    await copyTestFile(join(fixture, local, "+page.tsx"), join(application, local, "+page.tsx"));
  }

  if (channel) {
    await copyTestFile(join(fixture, "service-all_pb.ts"), join(application, "service-all_pb.ts"));
    const persistent = join(application, "src", "routes", "persistent");

    await createTestDirectory(join(persistent, "next"));

    for (const file of [
      "src/routes/persistent/+layout.tsx",
      "src/routes/persistent/panel.tsx",
      "src/routes/persistent/+page.tsx",
      "src/routes/persistent/next/+page.tsx",
    ]) {
      await copyTestFile(join(fixture, file), join(application, file));
    }
  }

  await copyTestFile(join(workspace, driverName), driver);
  await assertNoLocalNodeModules(application);

  const listener = Bun.spawn([process.execPath, driver, application], {
    cwd: application,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const exited = trackTransientProcess(listener);
  const stdout = captureProcessOutput(listener.stdout, 1024 * 1024);
  const stderr = captureProcessOutput(listener.stderr, 1024 * 1024);

  void stdout.text.catch(() => undefined);
  void stderr.text.catch(() => undefined);

  const readiness = channel
    ? /^\{"kind":"channel-resume-listener","origin":"(http:\/\/127\.0\.0\.1:\d+)"\}\r?$/mu
    : /^\{"kind":"q15-listener","origin":"(http:\/\/127\.0\.0\.1:\d+)"\}\r?$/mu;
  const failures: unknown[] = [];
  let browser: Browser | undefined;
  let verification: Promise<void> | undefined;
  let browserClosing: Promise<void> | undefined;
  let stdinClosing: Promise<number> | undefined;

  try {
    const { output } = await waitForGuardedPromise(
      stdout.waitForPattern(readiness),
      createSetupGuard(90_000, undefined, deadlineAt),
      "The installed Bun/Hono Query listener did not start",
    );
    const origin = readiness.exec(output)?.[1];

    if (!origin) throw new Error("The installed Query listener exited before readiness");
    if (!new URL(origin).port) throw new Error("The installed Query listener has no bound port");

    browser = await chromium.launch({
      ...browserLaunchOptions("chromium"),
      timeout: Math.max(1, Math.min(20_000, deadlineAt - Date.now())),
    });
    verification = channel
      ? verifyInstalledChannelResume(browser, origin)
      : verifyInstalledQueryResult(browser, origin, observed);
    await waitForGuardedPromise(
      verification,
      createSetupGuard(60_000, undefined, deadlineAt),
      "The installed Query browser verification did not settle",
    );
  } catch (cause) {
    failures.push(cause);
  }

  try {
    if (browser) {
      browserClosing = browser.close();
      await waitForGuardedPromise(
        browserClosing,
        createSetupGuard(10_000),
        "Chromium did not close after the installed Query test",
      );
    }
  } catch (cause) {
    failures.push(cause);
  }

  if (verification && !(await waitForPromise(verification, outputDrainTimeoutMs)))
    failures.push(new Error("The installed Query browser verification did not retire"));

  try {
    const stopGuard = createSetupGuard(10_000);

    if (listener.exitCode === null && listener.signalCode === null) {
      listener.stdin.write("\n");
      stdinClosing = Promise.resolve(listener.stdin.end());
      await waitForGuardedPromise(
        stdinClosing,
        stopGuard,
        "The installed Query listener shutdown pipe did not close",
      );
    }

    const status = await waitForGuardedPromise(
      exited,
      stopGuard,
      "The installed Bun/Hono Query listener did not close",
    );

    if (status !== 0) throw new Error("Installed Query listener exited with code " + status);
  } catch (cause) {
    failures.push(cause);

    try {
      await stopChild(listener);
    } catch (cleanup) {
      failures.push(cleanup);
    }
  }

  try {
    const output = await readProcessOutput(stdout, stderr, outputDrainTimeoutMs);

    if (output.kind === "timeout") throw new Error("Installed Query listener output did not drain");

    if (
      failures.length === 0 &&
      output.stdout.split(/\r?\n/u).filter((line) => readiness.test(line)).length !== 1
    )
      throw new Error("The installed Query listener did not emit exactly one readiness marker");
  } catch (cause) {
    failures.push(cause, ...(await cancelProcessOutputs(stdout, stderr)));
  }

  const closing = [browserClosing, stdinClosing].filter((operation) => operation !== undefined);

  if (!(await waitForPromise(Promise.allSettled(closing), outputDrainTimeoutMs)))
    failures.push(new Error("Installed Query browser or listener shutdown remained unsettled"));

  if (failures.length > 0) {
    let message = "Installed Bun/Hono Query result verification failed";

    try {
      const detail = stderr.partial();

      message += "\n" + stdout.partial() + "\n" + detail;

      // Bun can print just the nested failures and omit the aggregate message.
      if (detail)
        console.error(
          "Installed Bun/Hono Query listener stderr",
          JSON.stringify(
            detail.length <= 8192 ? detail : detail.slice(0, 4096) + "…" + detail.slice(-4096),
          ),
        );
    } catch {
      // A reporting failure must not replace the listener or cleanup failures.
    }

    throw new AggregateError(failures, message, { cause: failures[0] });
  }
}

if (!anyAdmissionRequested) {
  test(
    "packed Bun Hono resumes a scoped Channel through its mounted Page",
    () => runInstalledDataResume("channel"),
    240_000,
  );
  test("packed Aeolia transfers scoped values and joins the original iterator", async () => {
    const workspace = await getInstalledWorkspace();
    const driver = join(workspace, "channel-scoped-transfer.mjs");

    await copyTestFile(join(import.meta.dir, "fixtures", "channel-scoped-transfer.mjs"), driver);
    const result = await runCommand([process.execPath, driver], workspace, commandTimeoutMs);

    expect(result.stdout.trim()).toBe("packed-channel-scoped-transfer: passed");
  }, 120_000);

  test(
    "packed Bun Hono restores a checked Query result and preserves a browser commit",
    () => runInstalledDataResume(false),
    240_000,
  );
  test(
    "packed Bun Hono resumes an observed Query and publishes its checked raw Watch",
    () => runInstalledDataResume(true),
    240_000,
  );
}

function scheduleWorkerdPublicationSample(
  child: Bun.ReadableSubprocess,
  application: string,
  startedAt: number,
  timeoutMs: number,
) {
  const delay = timeoutMs - 1_000 - (performance.now() - startedAt);

  if (delay <= 0) return;

  const controller = new AbortController();
  let observed:
    | {
        readonly startedMs: number;
        readonly completedMs: number;
        readonly publication: Awaited<ReturnType<typeof readWorkerdPublication>>;
      }
    | undefined;

  function exitUnreported(): boolean {
    return child.exitCode === null && child.signalCode === null;
  }

  async function sample(): Promise<void> {
    const startedMs = performance.now() - startedAt;

    if (startedMs >= timeoutMs || controller.signal.aborted || !exitUnreported()) return;

    const publication = await readWorkerdPublication(application, undefined, controller.signal);
    const completedMs = performance.now() - startedAt;

    if (completedMs < timeoutMs && !controller.signal.aborted && exitUnreported())
      observed = { startedMs, completedMs, publication };
  }

  const timer = setTimeout(() => {
    void sample().catch(() => undefined);
  }, delay);

  return {
    cancel() {
      clearTimeout(timer);
      controller.abort();
    },
    observed: () => observed,
  };
}

async function readWorkerdPublication(
  application: string,
  stdout: string | undefined,
  cancellation?: AbortSignal,
) {
  const metadata = join(application, ".hesperia");
  const build = join(metadata, "build");
  const writerReturnReported =
    stdout?.slice(-4096).split(/\r?\n/u).includes(`Built browser application in ${build}`) === true;
  const readback = AbortSignal.timeout(500);

  async function statPath(path: string) {
    cancellation?.throwIfAborted();
    readback.throwIfAborted();

    try {
      return await lstat(path);
    } catch (cause) {
      if (!isMissingPath(cause)) throw cause;
    }
  }

  const observation = (async () => {
    for (const directory of [application, metadata, build]) {
      const entry = await statPath(directory);

      if (!entry) return { state: "build-path-absent", writerReturnReported };

      if (!entry.isDirectory() || entry.isSymbolicLink())
        return { state: "build-path-unproved", writerReturnReported };
    }

    const lock = await statPath(join(build, ".publication.lock"));
    const captures = await statPath(join(build, ".captures"));
    const publicationStagingObserved = lock?.isFile() === true || captures?.isDirectory() === true;

    if (stdout === undefined) return { state: "staging-sampled", publicationStagingObserved };

    const recordPath = join(build, "hesperia-build.json");
    const file = await statPath(recordPath);

    if (!file) return { state: "record-absent", writerReturnReported, publicationStagingObserved };

    const unproved = { state: "record-unproved", writerReturnReported, publicationStagingObserved };
    const limit = 512 * 1024;

    if (!file.isFile() || file.isSymbolicLink() || file.size === 0 || file.size > limit)
      return unproved;

    readback.throwIfAborted();
    const handle = await open(recordPath, "r");

    try {
      const held = await handle.stat();

      if (
        !held.isFile() ||
        held.dev !== file.dev ||
        held.ino !== file.ino ||
        held.size !== file.size
      )
        return unproved;

      readback.throwIfAborted();
      const bytes = Buffer.alloc(file.size + 1);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      const current = await statPath(recordPath);

      if (
        bytesRead !== file.size ||
        current?.dev !== file.dev ||
        current.ino !== file.ino ||
        current.size !== file.size ||
        current.mtimeMs !== file.mtimeMs ||
        current.ctimeMs !== file.ctimeMs
      )
        return unproved;

      let captureId: string | undefined;

      try {
        const record = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, bytesRead)),
        ) as Record<string, unknown>;
        const { snapshotTargetedControl } =
          await import("../../packages/hosting/src/captured-build.ts");

        captureId =
          typeof record?.assetDirectory === "string"
            ? /^\.captures\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\/assets$/u.exec(
                record.assetDirectory,
              )?.[1]
            : undefined;
        const control = snapshotTargetedControl(record?.control);

        if (
          record?.version !== 4 ||
          control.kind !== "server" ||
          control.productionTarget.descriptorIdentity !==
            "hesperia.target/workerd-module-worker/1" ||
          !captureId ||
          record.publicDirectory !== `.captures/${captureId}/public` ||
          record.serverDirectory !== `.captures/${captureId}/server`
        )
          return unproved;
      } catch {
        return unproved;
      }

      readback.throwIfAborted();
      const sha256 = new Bun.CryptoHasher("sha256")
        .update(bytes.subarray(0, bytesRead))
        .digest("hex");

      return {
        state: "workerd-v4-pointer-observed",
        writerReturnReported,
        captureId,
        bytesRead,
        sha256,
      };
    } finally {
      await handle.close();
    }
  })();

  if (!(await waitForPromise(observation, 500)))
    return { state: "readback-deadline", writerReturnReported };

  return observation;
}

async function prepareInstalledWorkerdApplication(name: string) {
  const workspace = await getInstalledWorkspace();
  const application = join(workspace, name);
  const installedModules = join(getInstalledModuleRoot(), "node_modules");

  retainedWorkerdApplications.add(application);

  await createTestDirectory(application);
  await copyWorkerdApplicationBase(application);
  await writeWorkerdApplication(application);

  const version = WORKERD_OUTPUT_COHORT.platformVersion;
  const workspaceRequire = createRequire(join(packageRoot, "package.json"));
  const workerdManifest = await realpath(workspaceRequire.resolve("workerd/package.json"));
  const windows = process.platform === "win32";
  const platformName = windows ? "workerd-windows-64" : "workerd-linux-64";
  const platformManifest = await realpath(
    createRequire(workerdManifest).resolve("@cloudflare/" + platformName + "/package.json"),
  );
  const workerdExecutable = join(
    dirname(platformManifest),
    "bin",
    windows ? "workerd.exe" : "workerd",
  );
  const workerdDigest = new Bun.CryptoHasher("sha256");

  for await (const bytes of createReadStream(workerdExecutable)) workerdDigest.update(bytes);
  const workerdSha256 = workerdDigest.digest("hex");

  const applicationModules = join(application, "node_modules");
  const cloudflareModules = join(applicationModules, "@cloudflare");

  await mkdir(cloudflareModules, { recursive: true });
  const linkType = windows ? "junction" : "dir";

  await symlink(dirname(workerdManifest), join(applicationModules, "workerd"), linkType);
  await symlink(dirname(platformManifest), join(cloudflareModules, platformName), linkType);

  const manifest = join(application, "package.json");

  await writeFile(
    manifest,
    JSON.stringify({
      name: "hesperia-installed-workerd-preview-fixture",
      private: true,
      type: "module",
      devDependencies: { workerd: version },
    }),
  );
  await writeFile(
    join(application, "hesperia.config.json"),
    JSON.stringify({
      mountURL: "/dashboard",
      target: { version: 1, runtime: "workerd", profile: "module-worker" },
    }),
  );

  const cli = await realpath(createRequire(manifest).resolve("@hesperia/tooling/bin"));

  if (cli !== join(await realpath(installedModules), "@hesperia/tooling/dist/cli.js"))
    throw new Error("The Workerd build CLI escaped the packed installed graph");

  await runCommand([process.execPath, cli, "build"], application, {
    executionMs: 120_000,
    gracefulStopMs: gracefulTerminationMs,
    reportTimeoutProgress: true,
  });

  return { application, installedModules, cli, workerdExecutable, workerdSha256 };
}

if (
  (process.platform === "linux" || process.platform === "win32") &&
  process.arch === "x64" &&
  !anyAdmissionRequested
) {
  const workerdReplayTestMs = 450_000;

  test(
    "packed standalone Workerd refuses missing and changed enrolled resolver proof",
    async () => {
      const setup = createSetupGuard(workerdReplayTestMs);
      const { application, installedModules, cli } = await prepareInstalledWorkerdApplication(
        "external Workerd enrolled replay refusal app",
      );
      const driverName = "workerd-enrolled-replay-refusals.mjs";
      const driver = join(application, driverName);

      await guardedOperation(setup, () =>
        copyFile(join(import.meta.dir, "fixtures", driverName), driver),
      );

      let buildIdentity: string | undefined;

      for (const mutation of [
        "baseline",
        "missing",
        "request-order",
        "checkpoint-path",
        "offered-alias",
        "missing-alias-origin",
        "alias-export-condition",
        "alias-export-target",
      ]) {
        const { stdout } = await runCommand(
          [process.execPath, driver, cli, installedModules, mutation],
          application,
          90_000,
          setup,
        );
        const observed = JSON.parse(stdout.trim()) as {
          readonly mutation: string;
          readonly buildIdentity: string;
          readonly stageRetired: boolean;
        };

        buildIdentity ??= observed.buildIdentity;
        expect(observed).toEqual({ mutation, buildIdentity, stageRetired: true });
        expect(buildIdentity).toEqual(expect.any(String));
      }

      applicationDirectories.push(application);
      retainedWorkerdApplications.delete(application);
    },
    workerdReplayTestMs,
  );
}

if (process.platform === "win32" && process.arch === "x64" && !anyAdmissionRequested) {
  const windowsWorkerdPreviewTimeoutMs = 450_000;

  test(
    "packed Windows Workerd preview serves and retires the installed native worker",
    async () => {
      const deadline = performance.now() + windowsWorkerdPreviewTimeoutMs;
      const installed = await prepareInstalledWorkerdApplication(
        "external Windows Workerd preview app",
      );

      await verifyInstalledWindowsWorkerdPreview(installed, deadline);
      applicationDirectories.push(installed.application);
      retainedWorkerdApplications.delete(installed.application);
    },
    windowsWorkerdPreviewTimeoutMs,
  );
}

if (process.platform === "linux" && process.arch === "x64" && !anyAdmissionRequested) {
  test("packed Workerd preview serves and retires the installed native worker", async () => {
    const { application, installedModules, cli, workerdSha256 } =
      await prepareInstalledWorkerdApplication("external Workerd preview app");

    const preview = Bun.spawn([process.execPath, cli, "preview", "--port", "0"], {
      cwd: application,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = captureProcessOutput(preview.stdout);
    const stderr = captureProcessOutput(preview.stderr);
    const pipesJoined = Promise.allSettled([stdout.text, stderr.text]).then((readers) => {
      const failures = readers.flatMap((reader) =>
        reader.status === "rejected" ? [reader.reason] : [],
      );

      if (failures.length > 0) throw new AggregateError(failures, "Preview output readers failed");
    });

    void pipesJoined.catch(() => undefined);

    const readiness = /^Hesperia preview: (http:\/\/127\.0\.0\.1:\d+\/)\r?$/mu;
    let origin: URL;

    try {
      const { output } = await waitForGuardedPromise(
        stdout.waitForPattern(readiness),
        createSetupGuard(20_000),
        "Installed Workerd preview did not report readiness",
      );
      const url = readiness.exec(output)?.[1];

      if (!url) throw new Error("Installed Workerd preview exited before readiness");

      origin = new URL(url);
    } catch (cause) {
      try {
        if (preview.exitCode === null && preview.signalCode === null) preview.kill("SIGTERM");

        const settled = await waitForGuardedPromise(
          Promise.allSettled([preview.exited, pipesJoined]),
          createSetupGuard(10_000),
          "Installed Workerd preview did not settle after its startup failed",
        );
        const failures = settled.flatMap((result) =>
          result.status === "rejected" ? [result.reason] : [],
        );

        if (failures.length > 0)
          throw new AggregateError(failures, "Preview exit or output collection failed");
      } catch (retirement) {
        throw new AggregateError(
          [cause, retirement],
          "Installed Workerd preview startup and graceful shutdown failed",
        );
      }

      throw new Error(
        "Installed Workerd preview startup failed\n" + stdout.partial() + "\n" + stderr.partial(),
        { cause },
      );
    }

    try {
      await verifyInstalledWorkerdPreview({
        applicationRoot: application,
        installedModuleRoot: installedModules,
        preview,
        origin,
        workerdSha256,
        pipesJoined,
        retirementSignal: AbortSignal.timeout(195_000),
      });
    } catch (cause) {
      throw new Error(
        "Installed Workerd preview failed. Observed CLI output:\n" +
          stdout.partial() +
          "\n" +
          stderr.partial(),
        { cause },
      );
    }

    applicationDirectories.push(application);
    retainedWorkerdApplications.delete(application);
  }, 450_000);

  test("packed Workerd preview retains its stage while the original worker cannot exit", async () => {
    const { application, cli, workerdExecutable, workerdSha256 } =
      await prepareInstalledWorkerdApplication("external Workerd retained stage app");
    const result = await runCommand(
      [
        "/usr/bin/python3",
        "-I",
        "-B",
        join(import.meta.dir, "fixtures", "workerd-stage-retention.py"),
        application,
        process.execPath,
        cli,
        workerdExecutable,
        workerdSha256,
      ],
      application,
      // Reserve part of the command deadline for the ancestor to join the owned processes.
      { executionMs: 84_000, gracefulStopMs: 26_000 },
    );
    const observed = JSON.parse(result.stdout) as {
      cliExitCode: number;
      pipesSettled: boolean;
      workerdRetired: boolean;
      workerdSha256: string;
      stageInventorySha256: string;
    };

    expect(observed).toMatchObject({
      cliExitCode: 1,
      pipesSettled: true,
      workerdRetired: true,
      workerdSha256,
    });
    expect(observed.stageInventorySha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(result.stderr).toBe("");
    applicationDirectories.push(application);
    retainedWorkerdApplications.delete(application);
  }, 260_000);
}

if (runH3BunCase) {
  test(
    "installed Bun H3 preserves its callback Request and native stop drain",
    withAdmittedTestBody(async () => {
      const { application, admission, buildDirectory, hostingVersion, runtimePath } =
        await prepareInstalledH3Build("bun", "external Bun H3 app", "h3-bun");
      const runtimeFixture = join(application, "h3-bun-native-runtime.mjs");
      const runtimeArguments = [runtimeFixture, buildDirectory, hostingVersion];
      const command = admission
        ? [runtimePath, ...admittedBunArguments(admission, runtimeArguments)]
        : [runtimePath, ...runtimeArguments];
      const runtimeOutput = await runExternalCommand(command, application, 90_000, admission);
      const result = JSON.parse(runtimeOutput.stdout.trim()) as {
        readonly bunVersion: string;
        readonly hostingVersion: string;
        readonly h3Version: string;
        readonly srvxVersion: string;
        readonly target: {
          readonly version: number;
          readonly runtime: string;
          readonly profile: string;
        };
        readonly resolutionCwd: string;
        readonly resolutionEntries: readonly {
          readonly specifier: string;
          readonly path: string;
        }[];
        readonly same: {
          readonly status: number;
          readonly headers: Readonly<Record<string, string | null>>;
          readonly cookies: readonly string[];
          readonly body: string;
        };
        readonly rewrittenFallback: {
          readonly status: number;
          readonly headers: Readonly<Record<string, string | null>>;
          readonly body: string;
        };
        readonly onResponseGate: {
          readonly completedBeforeRelease: boolean;
          readonly returnedBeforeRelease: boolean;
          readonly finalHeader: string;
        };
        readonly transformed: {
          readonly status: number;
          readonly includesUppercaseMarker: boolean;
        };
        readonly replaced: { readonly status: number; readonly body: string };
        readonly consumed: { readonly status: number; readonly body: string };
        readonly head: { readonly status: number; readonly bodyBytes: number };
        readonly unreadPost: { readonly status: number; readonly body: string };
        readonly claimedNotFound: {
          readonly status: number;
          readonly headers: Readonly<Record<string, string | null>>;
          readonly cookies: readonly string[];
        };
        readonly preClaimError: {
          readonly status: number;
          readonly headers: Readonly<Record<string, string | null>>;
        };
        readonly postClaimError: {
          readonly status: number;
          readonly headers: Readonly<Record<string, string | null>>;
          readonly cookies: readonly string[];
        };
        readonly close: {
          readonly cachedPromise: boolean;
          readonly settledBeforeHostEntry: boolean;
          readonly settledBeforeHostFinalResponse: boolean;
          readonly settledBeforeLoaderRelease: boolean;
          readonly settledBeforeFinalSelection: boolean;
          readonly status: string;
          readonly lateFinalObserved: boolean;
          readonly beforeHostFinalCompleted: boolean;
          readonly afterSelectionCompleted: boolean;
          readonly originalBodyPullStarted: boolean;
          readonly originalBodyCompleted: boolean;
          readonly originalBodyCancelled: boolean;
          readonly listenerUnavailableAfterClose: boolean;
        };
        readonly beforeHostRequestOutcome: string;
        readonly afterSelectionRequestOutcome: string;
        readonly lateRequestOutcome: string;
      };

      expect(result.bunVersion).toBe("1.4.4");
      expect(result.hostingVersion).toBe(hostingVersion);
      expect(result.h3Version).toBe("2.0.8");
      expect(result.srvxVersion).toBe("1.0.6");
      expect(result.target).toEqual({ version: 1, runtime: "bun", profile: "h3" });
      const moduleRoot =
        admission?.nodeModulesRoot ??
        (await realpath(join(getInstalledModuleRoot(), "node_modules")));
      const resolver = await validateH3BunResolutionWitness(
        result.resolutionCwd,
        result.resolutionEntries,
        moduleRoot,
        application,
      );

      expect(resolver.entries.map((entry) => entry.specifier)).toEqual([
        "@hesperia/hosting/h3/bun",
        "h3",
        "srvx",
      ]);
      expect(result.same.status).toBe(200);
      expect(result.same.headers).toMatchObject({
        afterNext: "ran",
        eventRequestKind: "bun-native-callback",
        eventUrlPath: "/__h3/rewrite-view",
        originalRequestPath: "/app/child",
        onResponse: "awaited",
        preparedSuccess: "success-view",
      });
      expect(result.rewrittenFallback).toMatchObject({
        status: 200,
        body: "rewritten-backend-fallthrough",
        headers: {
          afterNext: "ran",
          eventUrlPath: "/__h3_backend/rewritten",
          originalRequestPath: "/__h3/rewrite-backend",
        },
      });
      expect(result.same.body).toContain("/app/child|true|set-value|first, second|true|true");
      expect(result.same.cookies).toContain("h3-success-prepared=1; Path=/; HttpOnly");
      expect(result.same.cookies).toContain("h3-after-next=1; Path=/; HttpOnly");
      expect(result.same.cookies).toContain("h3-terminal=awaited; Path=/; HttpOnly");
      expect(result.onResponseGate).toEqual({
        completedBeforeRelease: false,
        returnedBeforeRelease: false,
        finalHeader: "awaited",
      });
      expect(result.transformed).toEqual({ status: 200, includesUppercaseMarker: true });
      expect(result.replaced).toMatchObject({ status: 200, body: "H3_REPLACED_RESPONSE" });
      expect(result.consumed).toMatchObject({ status: 200, body: "H3_CONSUMED_RESPONSE" });
      expect(result.head).toEqual({ status: 200, bodyBytes: 0 });
      expect(result.unreadPost).toEqual({ status: 200, body: "fallthrough:unread-post-body" });
      expect(result.claimedNotFound.status).toBe(404);
      expect(result.claimedNotFound.headers.preparedError).toBe("error-view");
      expect(result.claimedNotFound.headers.preparedSuccess).toBeNull();
      expect(result.claimedNotFound.cookies).toContain("h3-error-prepared=1; Path=/; HttpOnly");
      expect(result.preClaimError.status).toBe(500);
      expect(result.preClaimError.headers.errorHook).toBe("handled");
      expect(result.postClaimError.status).toBe(500);
      expect(result.postClaimError.headers.preparedSuccess).toBeNull();
      expect(result.postClaimError.cookies).toContain("h3-error-hook=1; Path=/; HttpOnly");
      expect(result.postClaimError.cookies).not.toContain(
        "h3-success-prepared=1; Path=/; HttpOnly",
      );
      expect(result.close).toMatchObject({
        cachedPromise: true,
        settledBeforeHostEntry: false,
        settledBeforeHostFinalResponse: false,
        settledBeforeLoaderRelease: false,
        settledBeforeFinalSelection: false,
        lateFinalObserved: true,
        beforeHostFinalCompleted: true,
        afterSelectionCompleted: true,
        listenerUnavailableAfterClose: true,
      });
      expect(result.close.originalBodyCompleted || result.close.originalBodyCancelled).toBe(true);
      expect(result.beforeHostRequestOutcome).toBe("AbortError");
      expect(result.afterSelectionRequestOutcome).toBe("AbortError");
      expect(result.lateRequestOutcome).toBe("AbortError");

      if (admission)
        await guardedOperation(privateTestGuard, () =>
          createAdmittedEvidenceFile(
            admission,
            "h3-bun-native-runtime-output.json",
            JSON.stringify({ ...runtimeOutput, parsed: result, resolver }, null, 2) + "\n",
          ),
        );
    }),
    120_000,
  );
}
