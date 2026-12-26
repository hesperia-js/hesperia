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

if (build.buildKind !== "production-browser-v1" && build.buildKind !== "production-browser-v2")
  throw new Error("Expected an installed browser Hosting build");

const files = new Map(
  build.hosting.assets.map((asset) => [asset.path, build.files.get(asset.path)!] as const),
);

let captured: CapturedBuild;

if (build.buildKind === "production-browser-v2") {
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
  createHost(captured, selection),
  createTargetedHost(targeted, selection),
  nativeConfiguration,
  targetedConfiguration,
];
