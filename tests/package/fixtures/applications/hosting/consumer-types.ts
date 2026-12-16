import {
  createHost,
  createTargetedHost,
  readTargetedBuild,
  type CapturedBrowserBuild,
  type CapturedBuild,
  type CapturedPublicBuild,
  type HostSelection,
} from "@hesperia/hosting";
import { prepareBuild, type ProjectConfiguration } from "@hesperia/tooling";

declare const build: Awaited<ReturnType<typeof prepareBuild>>;

const files = new Map(
  build.hosting.assets.map((asset) => [asset.path, build.files.get(asset.path)!] as const),
);

const nativeCapture: CapturedBrowserBuild = { hosting: build.hosting, files };

let captured: CapturedBuild;

if ("publicFiles" in build) {
  const publicCapture: CapturedPublicBuild = {
    hosting: build.hosting,
    files,
    publicFiles: build.publicFiles,
  };

  captured = publicCapture;
} else {
  const browserCapture: CapturedBrowserBuild = { hosting: build.hosting, files };

  captured = browserCapture;
}

const selection: HostSelection = { mountURL: "/dashboard" };

const nativeConfiguration: ProjectConfiguration = {
  allowUnsafeHTML: false,
  mountURL: "/",
  developmentRuntime: "bun",
  channelDefaults: { sendTimeoutMs: 10_000, maxPendingSends: 64 },
  resolutionOverrides: { browser: {} },
};

const targetedConfiguration: ProjectConfiguration = {
  ...nativeConfiguration,
  target: { version: 1, runtime: "browser", profile: "static" },
};

const targeted = await readTargetedBuild(".hesperia/build");

void [
  createHost(nativeCapture, selection),
  createHost(captured, selection),
  createTargetedHost(targeted, selection),
  nativeConfiguration,
  targetedConfiguration,
];
