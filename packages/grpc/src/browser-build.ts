import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

type ProtobufInput = "registry.js" | "from-binary.js" | "proto-int64.js";

const protobufInputs = {
  "registry.js": "c39e9ca553272de65902a47174ecb1d720b4483bed7d72e0ac61d186cbb9318c",
  "from-binary.js": "57f3bdee1924c1dbc3fae2f655a5438fce914dec8ef79f8981336f3c9a975501",
  "proto-int64.js": "cdb1f7869edc7171b689fd532fcaa4fa039680e1af44b32cce227cf61ca3fe05",
} as const satisfies Record<ProtobufInput, string>;

function replaceOnce(source: string, before: string, after: string): string {
  const start = source.indexOf(before);

  if (start < 0 || source.indexOf(before, start + before.length) !== -1)
    throw new Error("gRPC browser dependency transform did not match exactly once");

  return source.slice(0, start) + after + source.slice(start + before.length);
}

// A for-of break closes the iterator after the last requested value, as array
// destructuring does. Assign each value before requesting the next one.
function readTag(first: string, second: string, assignment: boolean): string {
  const lines = assignment
    ? ["let tagIndex = 0;"]
    : ["let " + first + ";", "let " + second + ";", "let tagIndex = 0;"];

  lines.push(
    "for (const part of reader.tag()) {",
    "    if (tagIndex++ === 0) " + first + " = part;",
    "    else {",
    "        " + second + " = part;",
    "        break;",
    "    }",
    "}",
  );

  if (assignment)
    lines.push(
      "if (tagIndex === 0) " + first + " = undefined;",
      "if (tagIndex < 2) " + second + " = undefined;",
    );

  return lines.join("\n            ");
}

function transformProtobuf(filename: ProtobufInput, bytes: Uint8Array): string {
  if (createHash("sha256").update(bytes).digest("hex") !== protobufInputs[filename])
    throw new Error("Unrecognized gRPC browser dependency source: " + filename);

  let source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);

  switch (filename) {
    case "registry.js":
      for (const key of ["998", "999", "1000", "1001", "1002"])
        source = replaceOnce(source, "\n    " + key + ": {", '\n    "' + key + '": {');

      break;
    case "from-binary.js":
      source = replaceOnce(
        source,
        "const [fieldNo, wireType] = reader.tag();",
        readTag("fieldNo", "wireType", false),
      );
      source = replaceOnce(
        source,
        "[recordFieldNo, wireType] = reader.tag();",
        readTag("recordFieldNo", "wireType", true),
      );
      source = replaceOnce(
        source,
        "const [fieldNo] = reader.tag();",
        "let fieldNo;\n            for (const part of reader.tag()) {\n                fieldNo = part;\n                break;\n            }",
      );
      break;
    case "proto-int64.js":
      source = replaceOnce(
        source,
        'typeof dv.setBigUint64 === "function" &&\n        (!!globalThis.Deno ||\n            !!globalThis.Bun ||\n            typeof process != "object" ||\n            typeof process.env != "object" ||\n            process.env.BUF_BIGINT_DISABLE !== "1");',
        'typeof dv.setBigUint64 === "function";',
      );
      break;
  }

  return source.replace(/^\/\/# sourceMappingURL=.*$/gm, "");
}

async function protobufRoot(entry: string): Promise<string> {
  const resolve = createRequire(entry).resolve;
  const rootEntry = await realpath(resolve("@bufbuild/protobuf"));
  const root = dirname(dirname(dirname(rootEntry)));

  for (const [specifier, subpath] of [
    ["@bufbuild/protobuf", "index.js"],
    ["@bufbuild/protobuf/codegenv2", "codegenv2/index.js"],
    ["@bufbuild/protobuf/wkt", "wkt/index.js"],
  ] as const) {
    const resolved = await realpath(resolve(specifier));
    const esm = await realpath(join(root, "dist", "esm", subpath));
    const commonjs = await realpath(join(root, "dist", "commonjs", subpath));

    if (resolved !== esm && resolved !== commonjs)
      throw new Error("gRPC browser inputs must share one @bufbuild/protobuf installation");
  }

  return root;
}

async function checkPackage(root: string, name: string, version: string): Promise<void> {
  const manifest = join(root, "package.json");

  if ((await realpath(manifest)) !== manifest)
    throw new Error("Unexpected gRPC browser dependency manifest");

  const pkg = JSON.parse(await readFile(manifest, "utf8")) as {
    name?: unknown;
    version?: unknown;
  } | null;

  if (pkg?.name !== name || pkg.version !== version)
    throw new Error("Unsupported gRPC browser dependency " + name);
}

/** One authenticated Protobuf source selected for browser compilation. */
export interface GrpcBrowserDependencyInput {
  /** The canonical installed ESM filename. */
  readonly filename: string;
  /** The original installed source. */
  readonly original: string;
  /** The source selected for browser checking and emission. */
  readonly browser: string;
}

/** The opt-in gRPC browser build selection. */
export interface GrpcBrowserBuild {
  /** The identity used by Hesperia to recognize this selection. */
  readonly name: "@hesperia/grpc/browser-build";
  /** Prepare the pinned dependency sources from the application configuration. */
  readonly prepareBrowserInputs: (application: string) => Promise<{
    readonly files: readonly GrpcBrowserDependencyInput[];
    readonly connectManifest: string;
    readonly protobufManifest: string;
  }>;
}

const prepareBrowserInputs: GrpcBrowserBuild["prepareBrowserInputs"] = async (application) => {
  if (!isAbsolute(application) || basename(application) !== "hesperia.config.ts")
    throw new TypeError("gRPC browser preparation requires an absolute hesperia.config.ts path");

  const anchor = await realpath(application);

  if (!(await stat(anchor)).isFile())
    throw new TypeError("gRPC browser preparation requires an authored configuration file");

  const resolve = createRequire(anchor).resolve;
  const adapter = await realpath(resolve("@hesperia/grpc"));
  const browser = await realpath(resolve("@hesperia/grpc/browser"));
  const selection = await realpath(fileURLToPath(import.meta.url));

  if (dirname(adapter) !== dirname(browser) || dirname(adapter) !== dirname(selection))
    throw new Error(
      "The app and gRPC browser selection must share one @hesperia/grpc installation",
    );

  const adapterResolve = createRequire(adapter).resolve;
  const browserResolve = createRequire(browser).resolve;
  const connect = await realpath(adapterResolve("@connectrpc/connect"));
  const connectRoot = dirname(dirname(dirname(connect)));

  await checkPackage(connectRoot, "@connectrpc/connect", "2.2.0");

  if (
    (await realpath(resolve("@connectrpc/connect"))) !== connect ||
    (await realpath(browserResolve("@connectrpc/connect"))) !== connect
  )
    throw new Error("The app and gRPC adapter must share one @connectrpc/connect installation");

  const root = await protobufRoot(connect);

  for (const entry of [anchor, adapter, browser])
    if ((await protobufRoot(entry)) !== root)
      throw new Error(
        "The app, gRPC adapter, and Connect must share one @bufbuild/protobuf installation",
      );

  await checkPackage(root, "@bufbuild/protobuf", "2.16.0");

  const inputs: GrpcBrowserDependencyInput[] = [];

  for (const name of Object.keys(protobufInputs) as ProtobufInput[]) {
    const filename = join(root, "dist", "esm", name);

    if ((await realpath(filename)) !== filename)
      throw new Error("Unexpected gRPC browser dependency source path");

    const bytes = await readFile(filename);
    const original = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const browser = transformProtobuf(name, bytes);

    inputs.push(Object.freeze({ filename, original, browser }));
  }

  return Object.freeze({
    files: Object.freeze(inputs),
    connectManifest: join(connectRoot, "package.json"),
    protobufManifest: join(root, "package.json"),
  });
};

const browserBuild: GrpcBrowserBuild = Object.freeze({
  name: "@hesperia/grpc/browser-build",
  prepareBrowserInputs,
});

/**
 * Select the gRPC browser build for a Hesperia application.
 * @returns The shared gRPC browser build selection.
 */
export function grpcBrowser(): GrpcBrowserBuild {
  return browserBuild;
}
