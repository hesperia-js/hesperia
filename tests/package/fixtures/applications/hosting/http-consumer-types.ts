import {
  createHost,
  type ApplicationHost,
  type AsyncServerApplicationHost,
  type CapturedBrowserBuild,
  type HostSelection,
  type ServerRequestEntry,
  type WorkerCaptureDataV2,
} from "@hesperia/hosting";
import {
  createWorkerBrowserHost,
  createWorkerServerHost,
  decodeWorkerCaptureDataV2,
  type DecodedWorkerCaptureDataV2,
} from "@hesperia/hosting/worker-runtime";
import { normalizeChannelProjectDefaults } from "hesperia/runtime";
import {
  readResolvedGeneratedAssets,
  type ResolvedGeneratedAssets,
} from "hesperia/runtime/generated-assets";
import { prepareBuild, type ProjectConfiguration } from "@hesperia/tooling";

declare const build: Awaited<ReturnType<typeof prepareBuild>>;

if (build.buildKind !== "production-browser-v1")
  throw new Error("Expected the browser Hosting V1 fixture");

const captured: CapturedBrowserBuild = {
  hosting: build.hosting,
  files: new Map(
    build.hosting.assets.map((asset) => [asset.path, build.files.get(asset.path)!] as const),
  ),
};

const selection: HostSelection = { mountURL: "/dashboard" };

const configuration: ProjectConfiguration = {
  allowUnsafeHTML: false,
  channelDefaults: normalizeChannelProjectDefaults(),
  developmentRuntime: "bun",
  mountURL: "/",
  target: { version: 1, runtime: "browser", profile: "static" },
  resolutionOverrides: { browser: {} },
};

declare const workerCapture: WorkerCaptureDataV2;
declare const decodedWorkerCapture: DecodedWorkerCaptureDataV2;
declare const workerServerEntry: ServerRequestEntry;
declare const resolvedGeneratedAssets: ResolvedGeneratedAssets;

const decoding: Promise<DecodedWorkerCaptureDataV2> = decodeWorkerCaptureDataV2(workerCapture);
const workerBrowserHost: ApplicationHost = createWorkerBrowserHost(decodedWorkerCapture);
const workerServerHost: AsyncServerApplicationHost = createWorkerServerHost(
  decodedWorkerCapture,
  workerServerEntry,
);
const generatedAssets: ResolvedGeneratedAssets | undefined =
  readResolvedGeneratedAssets(resolvedGeneratedAssets);

void [
  createHost(captured, selection),
  configuration,
  decoding,
  workerBrowserHost.handle(new Request("https://example.test/worker")),
  workerServerHost.handle(new Request("https://example.test/worker")),
  generatedAssets,
];
