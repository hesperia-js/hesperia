import { expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { ModuleResolver } from "@hesperia/compiler/tooling";
import { graphqlBrowser } from "@hesperia/graphql/browser-build";
import { grpcBrowser } from "@hesperia/grpc/browser-build";
import { analyzeBrowserCapabilities } from "../../packages/compiler/src/index.ts";
import {
  nativeDependencySource,
  seedBrowserInputs,
  selectGraphQLBrowserInputs,
} from "../../packages/tooling/src/graphql-browser.ts";
import {
  bindGrpcBrowserRelativeAliases,
  checkGrpcBrowserInputs,
  selectGrpcBrowserInputs,
  selectGrpcBrowserRelativeAlias,
  type GrpcBrowserInputs,
} from "../../packages/tooling/src/grpc-browser.ts";
import { sourceKey } from "../../packages/tooling/src/utils.ts";

const application = resolve(
  import.meta.dir,
  "fixtures/applications/progressive-application-routing/hesperia.config.ts",
);

test("gRPC browser inputs select only the pinned protobuf sources for the application", async () => {
  const selection = grpcBrowser();

  expect(grpcBrowser()).toBe(selection);
  expect(Object.isFrozen(selection)).toBe(true);

  const prepared = await selection.prepareBrowserInputs(application);
  const { files } = prepared;

  expect(Object.isFrozen(prepared)).toBe(true);

  expect(Object.isFrozen(files)).toBe(true);
  expect(files.map((file) => basename(file.filename)).sort()).toStrictEqual([
    "from-binary.js",
    "proto-int64.js",
    "registry.js",
  ]);

  for (const file of files) {
    expect(Object.isFrozen(file)).toBe(true);
    expect(file.filename.replaceAll("\\", "/")).toContain("/@bufbuild/protobuf/dist/esm/");
    expect(file.original).toBe(await readFile(file.filename, "utf8"));
    expect(file.browser).not.toBe(file.original);
  }
});

test("the browser registry keeps the numeric property identities and the native bytes", async () => {
  const root = dirname(application);
  const plugins = [graphqlBrowser(), grpcBrowser()];
  const selection = await selectGrpcBrowserInputs(root, plugins);
  const graphql = await selectGraphQLBrowserInputs(root, plugins);

  if (!selection || !graphql) throw new Error("Expected both configured selections");

  const sources = new Map<string, string>();
  const inputs = new Map([...graphql, ...selection.files]);

  expect(inputs.size).toBe(7);
  seedBrowserInputs(sources, graphql);
  seedBrowserInputs(sources, selection.files, "gRPC");

  for (const file of inputs.values()) {
    const { filename, browser, original } = file;

    expect(sources.get(filename)).toBe(browser);
    expect(nativeDependencySource({ filename, source: browser }, inputs)).toBe(original);

    if (basename(filename) !== "registry.js") continue;

    const keys = [...browser.matchAll(/^    "(998|999|1000|1001|1002)": \{/gm)];

    expect(keys.map((match) => Number(match[1])).sort((a, b) => a - b)).toEqual([
      998, 999, 1000, 1001, 1002,
    ]);
    expect(browser.replace(/^    "(998|999|1000|1001|1002)": \{/gm, "    $1: {")).toBe(
      original.replace(/^\/\/# sourceMappingURL=.*$/gm, ""),
    );
  }
});

test("a generated service cannot redirect its browser Protobuf peer to an app shim", async () => {
  const root = dirname(application);
  const inputs = await selectGrpcBrowserInputs(root, [grpcBrowser()]);

  if (!inputs) throw new Error("Expected the configured gRPC selection");

  const issuer = resolve(root, "service_pb.ts");
  const shim = resolve(root, "shim.ts");
  const request = "@bufbuild/protobuf/codegenv2";
  const sources = new Map([
    [issuer, 'import { fileDesc } from "@bufbuild/protobuf/codegenv2"; export { fileDesc };'],
    [shim, "export const fileDesc = () => 0;"],
  ]);

  seedBrowserInputs(sources, inputs.files, "gRPC");

  const normal = new ModuleResolver(root, sources, "production");

  expect(normal.resolve(issuer, request).kind).toBe("resolved");
  checkGrpcBrowserInputs(inputs, normal);

  const owner = inputs.manifests.get("@bufbuild/protobuf");

  if (!owner) throw new Error("Missing the selected Protobuf owner");

  const stale = new Map(inputs.manifests);

  stale.set("@bufbuild/protobuf", { ...owner, source: owner.source + "\n" });
  expect(() => checkGrpcBrowserInputs({ ...inputs, manifests: stale }, normal)).toThrow(
    "Changed gRPC browser package manifest",
  );

  const redirected = new ModuleResolver(root, sources, "production", { [request]: "./shim.ts" });
  const result = redirected.resolve(issuer, request);

  expect(result.kind).toBe("resolved");
  if (result.kind === "resolved") expect(result.filename).toBe(shim);
  expect(() => checkGrpcBrowserInputs(inputs, redirected)).toThrow("request changed owner");
});

test("gRPC browser target diagnostics keep relative redirects rejected", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "hesperia-grpc-browser-target-"));

  try {
    const root = await realpath(scratch);
    const issuer = join(root, "entry.js");
    const filename = join(root, "registry.js");
    const redirect = join(root, "redirect.js");
    const request = "./registry.js";
    const original = "export const value = 0;\n";
    const browser = "export const value = 1;\n";
    const body = 'export { value } from "./registry.js";\n';
    const inputs: GrpcBrowserInputs = {
      files: new Map([[sourceKey(filename), { filename, original, browser }]]),
      manifests: new Map(),
    };
    const sources = new Map([[issuer, body]]);

    await writeFile(issuer, body);
    await writeFile(filename, original);
    await writeFile(redirect, browser);
    seedBrowserInputs(sources, inputs.files, "gRPC");

    const normal = new ModuleResolver(root, sources, "production");

    expect(normal.resolve(issuer, request)).toMatchObject({
      kind: "resolved",
      filename,
      source: browser,
    });
    checkGrpcBrowserInputs(inputs, normal);

    const redirected = new ModuleResolver(root, sources, "production", {
      [request]: "./redirect.js",
    });

    expect(redirected.resolve(issuer, request)).toMatchObject({
      kind: "resolved",
      filename: redirect,
      source: browser,
    });
    expect(() => checkGrpcBrowserInputs(inputs, redirected)).toThrow(
      /^The gRPC browser dependency request changed target \[input=registry\.js issuer=non-package lookup=selected request=same-path target=distinct-(?:file|path) capture=browser resolution=override\]$/u,
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test.skipIf(process.platform !== "win32")(
  "gRPC browser relative aliases require the same native file and exact owning issuer",
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "hesperia-grpc-browser-alias-"));

    try {
      const root = await realpath(scratch);
      const owner = join(root, "store", "@bufbuild", "protobuf");
      const aliases = [
        join(root, "application", "node_modules", "@bufbuild", "protobuf"),
        join(root, "adapter", "node_modules", "@bufbuild", "protobuf"),
      ];
      const manifest = join(owner, "package.json");
      const esm = join(owner, "dist", "esm");
      const manifestSource = '{"name":"@bufbuild/protobuf","version":"2.16.0"}';
      const cases = [
        ["registry.js", "codegenv2/file.js"],
        ["from-binary.js", "codegenv2/file.js"],
        ["proto-int64.js", "wkt/timestamp.js"],
      ] as const;
      const scratchIssuer = join(dirname(aliases[0]!), "foreign", "entry.js");
      const original = "export const value = 1;\n";
      const browser = "export const value = 2;\n";
      const entry = "export {};";
      const sources = new Map([[scratchIssuer, entry]]);
      const files = new Map(
        cases.map(([name]) => {
          const filename = join(esm, name);

          return [sourceKey(filename), { filename, original, browser }] as const;
        }),
      );
      const inputs: GrpcBrowserInputs = {
        files,
        manifests: new Map([
          ["@bufbuild/protobuf", { filename: manifest, source: manifestSource }],
        ]),
      };

      await mkdir(esm, { recursive: true });
      await mkdir(dirname(scratchIssuer), { recursive: true });
      await writeFile(manifest, manifestSource);
      await writeFile(scratchIssuer, entry);
      await writeFile(join(esm, "index.js"), entry);
      sources.set(join(esm, "index.js"), entry);

      for (const [name, nested] of cases) {
        const from = join(esm, nested);

        await mkdir(dirname(from), { recursive: true });
        await writeFile(from, entry);
        await writeFile(join(esm, name), original);
        sources.set(from, entry);
      }

      for (const alias of aliases) {
        await mkdir(dirname(alias), { recursive: true });
        await symlink(owner, alias, "junction");
      }

      seedBrowserInputs(sources, inputs.files, "gRPC");

      const resolver = new ModuleResolver(root, sources, "production");

      bindGrpcBrowserRelativeAliases(inputs, resolver);

      const fork = resolver.forkWithGeneratedSources(new Map(), new Map());

      for (const [name, nested] of cases) {
        const filename = join(esm, name);
        const input = files.get(sourceKey(filename))!;

        for (const alias of aliases) {
          const aliasEsm = join(alias, "dist", "esm");
          const candidate = join(aliasEsm, name);

          expect(sourceKey(candidate)).not.toBe(sourceKey(filename));
          expect(realpathSync.native(candidate)).toBe(realpathSync.native(filename));

          for (const [issuer, request] of [
            [join(aliasEsm, "index.js"), "./" + name],
            [join(aliasEsm, nested), "../" + name],
          ] as const) {
            expect(selectGrpcBrowserRelativeAlias(inputs, issuer, request, candidate)).toBe(input);
            expect(fork.resolve(issuer, request)).toMatchObject({
              kind: "resolved",
              filename,
              source: browser,
            });
          }

          expect(() =>
            selectGrpcBrowserRelativeAlias(
              inputs,
              join(aliasEsm, "index.js"),
              "./../esm/" + name,
              candidate,
            ),
          ).toThrow("changed issuer or package");
        }

        expect(fork.capturedSources.filter((file) => basename(file.filename) === name)).toEqual([
          expect.objectContaining({ filename, source: browser }),
        ]);
        expect(nativeDependencySource({ filename, source: browser }, inputs.files)).toBe(original);
        expect(await readFile(filename, "utf8")).toBe(original);
      }

      checkGrpcBrowserInputs(inputs, fork);

      for (const [name] of cases) {
        const foreignRequest = "../protobuf/dist/esm/" + name;

        expect(() => fork.resolve(scratchIssuer, foreignRequest)).toThrow(
          "changed issuer or package",
        );
      }

      for (const [name] of cases) {
        const aliasEsm = join(aliases[0]!, "dist", "esm");
        const candidate = join(aliasEsm, name);

        await writeFile(join(esm, name), browser);
        expect(() =>
          selectGrpcBrowserRelativeAlias(
            inputs,
            join(aliasEsm, "index.js"),
            "./" + name,
            candidate,
          ),
        ).toThrow("changed its pinned original");
      }
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform !== "linux")(
  "different case-sensitive relative targets retain different resolver captures",
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "hesperia-grpc-browser-distinct-"));

    try {
      const root = await realpath(scratch);
      const issuer = join(root, "entry.js");
      const lower = join(root, "payload.js");
      const upper = join(root, "Payload.js");
      const original = "export const value = 0;\n";
      const browser = "export const value = 1;\n";
      const body = 'export { value } from "./payload.js";';

      await writeFile(issuer, body);
      await writeFile(lower, browser);
      await writeFile(upper, browser);
      expect(await realpath(lower)).not.toBe(await realpath(upper));

      for (const [name, filename, other, otherFilename] of [
        ["./payload.js", lower, "./Payload.js", upper],
        ["./Payload.js", upper, "./payload.js", lower],
      ] as const) {
        const sources = new Map([[issuer, body]]);
        const inputs: GrpcBrowserInputs = {
          files: new Map([[sourceKey(filename), { filename, original, browser }]]),
          manifests: new Map(),
        };

        seedBrowserInputs(sources, inputs.files, "gRPC");

        const normal = new ModuleResolver(root, sources, "production");

        bindGrpcBrowserRelativeAliases(inputs, normal);
        expect(normal.resolve(issuer, name)).toMatchObject({
          kind: "resolved",
          filename,
          source: browser,
        });
        checkGrpcBrowserInputs(inputs, normal);

        const moved = new ModuleResolver(root, sources, "production", { [name]: other });

        bindGrpcBrowserRelativeAliases(inputs, moved);
        expect(moved.resolve(issuer, name)).toMatchObject({
          kind: "resolved",
          filename: otherFilename,
          source: browser,
        });
        expect(() => checkGrpcBrowserInputs(inputs, moved)).toThrow("request changed target");
      }
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);

test("gRPC browser preparation requires an absolute authored configuration", async () => {
  const { prepareBrowserInputs } = grpcBrowser();

  await expect(prepareBrowserInputs("hesperia.config.ts")).rejects.toThrow();
  await expect(prepareBrowserInputs(resolve(import.meta.dir, "other.config.ts"))).rejects.toThrow();
  await expect(
    prepareBrowserInputs(resolve(import.meta.dir, "missing/hesperia.config.ts")),
  ).rejects.toThrow();
});

test("selected protobuf tag reads preserve assignment, iteration and abrupt completion", async () => {
  const { files } = await grpcBrowser().prepareBrowserInputs(application);
  const source = files.find((file) => basename(file.filename) === "from-binary.js")!.browser;

  type Reader = { tag(): Iterable<number> };
  type Read = (reader: Reader) => unknown[];

  function fragment(marker: string, opening: string, closing: string) {
    const at = source.indexOf(marker);
    const start = source.lastIndexOf(opening, at);
    const end = source.indexOf(closing, at);

    expect(at).toBeGreaterThan(-1);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(at);

    return source.slice(start, end + closing.length);
  }

  const assignment = fragment(
    "recordFieldNo = part;",
    "let tagIndex = 0;",
    "if (tagIndex < 2) wireType = undefined;",
  );
  const pair = fragment(
    "fieldNo = part;",
    "let fieldNo;",
    "break;\n                }\n            }",
  );
  const single = fragment(
    "for (const part of reader.tag()) {\n                fieldNo = part;",
    "let fieldNo;",
    "break;\n            }",
  );
  const assign = new Function(
    "reader",
    "let recordFieldNo = 41, wireType = 42; try {" +
      assignment +
      "} catch (error) { return [recordFieldNo, wireType, error]; } return [recordFieldNo, wireType];",
  ) as Read;
  const declare = new Function("reader", pair + " return [fieldNo, wireType];") as Read;
  const one = new Function("reader", single + " return [fieldNo];") as Read;

  function originalAssignment(reader: Reader) {
    let recordFieldNo: number | undefined = 41;
    let wireType: number | undefined = 42;

    try {
      [recordFieldNo, wireType] = reader.tag();
    } catch (error) {
      return [recordFieldNo, wireType, error];
    }

    return [recordFieldNo, wireType];
  }

  function originalPair(reader: Reader) {
    const [fieldNo, wireType] = reader.tag();

    return [fieldNo, wireType];
  }

  function originalSingle(reader: Reader) {
    const [fieldNo] = reader.tag();

    return [fieldNo];
  }

  const modes = [
    "empty",
    "short",
    "pair",
    "long",
    "first-throws",
    "next-throws",
    "close-throws",
  ] as const;

  function observe(read: Read, mode: (typeof modes)[number]) {
    const events: string[] = [];
    const failure = new Error("iterator failure");
    const reader = {
      tag(): Iterable<number> {
        return {
          [Symbol.iterator]() {
            let index = 0;

            events.push("iterator");

            return {
              next(): IteratorResult<number> {
                events.push("next:" + index);

                if (mode === "first-throws" && index === 0) throw failure;
                if (mode === "next-throws" && index === 1) throw failure;

                const length =
                  mode === "empty" ? 0 : mode === "short" ? 1 : mode === "pair" ? 2 : 3;

                return index < length
                  ? { value: ++index + 10, done: false }
                  : { value: undefined, done: true };
              },
              return(): IteratorResult<number> {
                events.push("return");

                if (mode === "close-throws") throw failure;

                return { value: undefined, done: true };
              },
            };
          },
        };
      },
    };
    let result;

    try {
      result = read(reader).map((value) => (value === failure ? "iterator failure" : value));
    } catch (error) {
      if (error !== failure) throw error;
      result = ["iterator failure"];
    }

    return { result, events };
  }

  for (const mode of modes) {
    expect(observe(assign, mode)).toStrictEqual(observe(originalAssignment, mode));
    expect(observe(declare, mode)).toStrictEqual(observe(originalPair, mode));
    expect(observe(one, mode)).toStrictEqual(observe(originalSingle, mode));
  }

  expect(observe(assign, "first-throws").result).toStrictEqual([41, 42, "iterator failure"]);
  expect(observe(assign, "next-throws").result).toStrictEqual([11, 42, "iterator failure"]);
  expect(observe(assign, "short").result).toStrictEqual([11, undefined]);
  expect(observe(assign, "close-throws").result).toStrictEqual([11, 12, "iterator failure"]);
  expect(observe(assign, "long")).toStrictEqual({
    result: [11, 12],
    events: ["iterator", "next:0", "next:1", "return"],
  });
  expect(observe(one, "long")).toStrictEqual({
    result: [11],
    events: ["iterator", "next:0", "return"],
  });
});

test("the selected browser int64 support uses DataView when available and retains its fallback", async () => {
  const { files } = await grpcBrowser().prepareBrowserInputs(application);
  const input = files.find((file) => basename(file.filename) === "proto-int64.js")!;
  const bundle = await Bun.build({
    entrypoints: [input.filename],
    target: "browser",
    format: "cjs",
    plugins: [
      {
        name: "selected-protobuf-int64",
        setup(build) {
          build.onLoad({ filter: /proto-int64\.js$/ }, (args) => {
            if (args.path !== input.filename) throw new Error("Unexpected int64 source");

            return { contents: input.browser, loader: "js" };
          });
        },
      },
    ],
  });

  expect(bundle.success).toBe(true);

  const code = await bundle.outputs[0]!.text();

  const View: new (buffer: ArrayBuffer) => DataView = DataView;

  class WithoutBigUint64 extends View {}

  Object.defineProperty(WithoutBigUint64.prototype, "setBigUint64", { value: undefined });

  function inspect(view: typeof View) {
    const module = { exports: {} };

    runInNewContext(code, {
      module,
      exports: module.exports,
      DataView: view,
      ArrayBuffer,
      BigInt,
      process: { env: { BUF_BIGINT_DISABLE: "1" } },
    });

    return (module.exports as { protoInt64: { supported: boolean; zero: bigint | string } })
      .protoInt64;
  }

  expect(inspect(DataView)).toMatchObject({ supported: true, zero: 0n });
  expect(inspect(WithoutBigUint64)).toMatchObject({ supported: false, zero: "0" });
});

test("gRPC browser selection is opt-in and rejects a copied selector", async () => {
  const root = dirname(application);
  const selection = grpcBrowser();

  expect(await selectGrpcBrowserInputs(root, [])).toBeUndefined();
  expect(await selectGrpcBrowserInputs(root, [graphqlBrowser()])).toBeUndefined();
  await expect(selectGrpcBrowserInputs(root, [selection, selection])).rejects.toThrow("only once");
  await expect(selectGrpcBrowserInputs(root, [Object.freeze({ ...selection })])).rejects.toThrow(
    "from the application's adapter",
  );

  const selected = await selectGrpcBrowserInputs(root, [selection]);

  expect(selected?.files.size).toBe(3);
  expect([...selected!.manifests.keys()]).toStrictEqual([
    "@hesperia/grpc",
    "@connectrpc/connect",
    "@bufbuild/protobuf",
  ]);
});

async function fakeProtobuf(root: string, version: string): Promise<void> {
  const files = ["index.js", "codegenv2/index.js", "wkt/index.js"];

  await mkdir(root, { recursive: true });
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      name: "@bufbuild/protobuf",
      version,
      exports: {
        ".": "./dist/commonjs/index.js",
        "./codegenv2": "./dist/commonjs/codegenv2/index.js",
        "./wkt": "./dist/commonjs/wkt/index.js",
      },
    }),
  );

  for (const target of ["esm", "commonjs"]) {
    for (const file of [...files, "registry.js", "from-binary.js", "proto-int64.js"]) {
      const path = join(root, "dist", target, file);

      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, "export {};\n");
    }
  }
}

test("a second peer with the same name and version cannot own generated imports", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-grpc-browser-peers-"));

  try {
    const inputs = await selectGrpcBrowserInputs(dirname(application), [grpcBrowser()]);

    if (!inputs) throw new Error("Expected the configured gRPC selection");

    const peer = inputs.manifests.get("@bufbuild/protobuf");

    if (!peer) throw new Error("Missing the selected Protobuf peer");

    const issuer = join(root, "generated.ts");
    const nested = join(root, "nested", "generated.ts");
    const request = "@bufbuild/protobuf/codegenv2";
    const service = 'import { fileDesc } from "@bufbuild/protobuf/codegenv2";';
    const sources = new Map([
      [issuer, service],
      [nested, service],
    ]);
    const link = join(root, "node_modules/@bufbuild/protobuf");

    await mkdir(dirname(link), { recursive: true });
    await symlink(dirname(peer.filename), link, process.platform === "win32" ? "junction" : "dir");
    seedBrowserInputs(sources, inputs.files, "gRPC");

    const linked = new ModuleResolver(root, sources, "production");

    expect(linked.resolve(issuer, request).kind).toBe("resolved");
    checkGrpcBrowserInputs(inputs, linked);

    const withOwnerPath = (path: string) => {
      const manifests = new Map(inputs.manifests);

      manifests.set("@bufbuild/protobuf", { ...peer, filename: path });

      return { ...inputs, manifests };
    };
    const sameDirectory = withOwnerPath(join(link, "package.json"));
    const missingDirectory = withOwnerPath(join(root, "missing", "package.json"));

    if (process.platform === "win32") checkGrpcBrowserInputs(sameDirectory, linked);
    else
      expect(() => checkGrpcBrowserInputs(sameDirectory, linked)).toThrow(
        new TypeError(
          "Duplicate gRPC browser package owner: @bufbuild/protobuf " +
            "[directory=same issuer=non-package request=codegenv2]",
        ),
      );

    expect(() => checkGrpcBrowserInputs(missingDirectory, linked)).toThrow(
      new TypeError(
        "Duplicate gRPC browser package owner: @bufbuild/protobuf " +
          "[directory=unavailable issuer=non-package request=codegenv2]",
      ),
    );

    await fakeProtobuf(join(root, "nested/node_modules/@bufbuild/protobuf"), "2.16.0");

    const duplicate = new ModuleResolver(root, sources, "production");

    expect(duplicate.resolve(issuer, request).kind).toBe("resolved");
    expect(duplicate.resolve(nested, request).kind).toBe("resolved");
    expect(() => checkGrpcBrowserInputs(inputs, duplicate)).toThrow(
      new TypeError(
        "Duplicate gRPC browser package owner: @bufbuild/protobuf " +
          "[directory=distinct issuer=non-package request=codegenv2]",
      ),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform !== "win32")(
  "gRPC browser root requests accept the same Windows package directory and reject another copy",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "hesperia-grpc-browser-root-"));

    try {
      const inputs = await selectGrpcBrowserInputs(dirname(application), [grpcBrowser()]);

      if (!inputs) throw new Error("Expected the configured gRPC selection");

      const request = "@bufbuild/protobuf";
      const peer = inputs.manifests.get(request);

      if (!peer) throw new Error("Missing the selected Protobuf peer");

      const modulePath = join(root, "node_modules", request);

      await mkdir(dirname(modulePath), { recursive: true });
      await symlink(dirname(peer.filename), modulePath, "junction");

      const issuer = join(root, "api.ts");
      const service = 'export { create } from "@bufbuild/protobuf";';
      const sources = new Map([[issuer, service]]);

      seedBrowserInputs(sources, inputs.files, "gRPC");

      const resolver = new ModuleResolver(root, sources, "production");
      const selected = resolver.resolve(issuer, request);

      expect(selected).toMatchObject({
        kind: "resolved",
        provenance: { packageName: request, packageSubpath: "." },
      });
      checkGrpcBrowserInputs(inputs, resolver);

      const manifest = resolver.capturedManifests.find(
        (capture) => capture.packageName === request,
      );
      const alias = join(modulePath, "package.json");

      if (!manifest) throw new Error("The root request has no captured Protobuf manifest");

      expect(manifest.filename).not.toBe(alias);
      expect(await realpath(alias)).toBe(await realpath(manifest.filename));

      const manifests = new Map(inputs.manifests);

      manifests.set(request, { ...peer, filename: alias });
      checkGrpcBrowserInputs({ ...inputs, manifests }, resolver);

      const caseAlias = alias.replace(/^[A-Za-z]/u, (drive) =>
        drive === drive.toLowerCase() ? drive.toUpperCase() : drive.toLowerCase(),
      );

      if (caseAlias !== alias) {
        manifests.set(request, { ...peer, filename: caseAlias });
        checkGrpcBrowserInputs({ ...inputs, manifests }, resolver);
      }

      manifests.set(request, { ...peer, filename: alias, source: peer.source + "\n" });
      expect(() => checkGrpcBrowserInputs({ ...inputs, manifests }, resolver)).toThrow(
        "Changed gRPC browser package manifest: @bufbuild/protobuf",
      );

      const distinct = join(root, "nested/node_modules", request);

      await fakeProtobuf(distinct, "2.16.0");
      await copyFile(peer.filename, join(distinct, "package.json"));

      expect(await realpath(distinct)).not.toBe(await realpath(modulePath));
      expect(await readFile(join(distinct, "package.json"), "utf8")).toBe(peer.source);

      const nestedIssuer = join(root, "nested", "api.ts");
      const duplicate = new ModuleResolver(
        root,
        new Map([...sources, [nestedIssuer, service]]),
        "production",
      );

      expect(duplicate.resolve(issuer, request).kind).toBe("resolved");
      expect(duplicate.resolve(nestedIssuer, request).kind).toBe("resolved");
      manifests.set(request, { ...peer, filename: alias });
      expect(() => checkGrpcBrowserInputs({ ...inputs, manifests }, duplicate)).toThrow(
        "Duplicate gRPC browser package owner: @bufbuild/protobuf " +
          "[directory=distinct issuer=non-package request=root]",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

// Give each issuer a complete graph before its first resolution.
async function prepareSyntheticBrowser(version: string, split = false) {
  const root = await mkdtemp(join(tmpdir(), "hesperia-grpc-browser-drift-"));
  const modules = join(root, "node_modules");
  const grpc = join(modules, "@hesperia/grpc");
  const connect = join(modules, "@connectrpc/connect");
  const protobuf = join(modules, "@bufbuild/protobuf");
  const config = join(root, "hesperia.config.ts");

  try {
    await mkdir(join(grpc, "dist"), { recursive: true });
    await mkdir(join(connect, "dist/esm"), { recursive: true });
    await writeFile(config, "export {};\n");
    await writeFile(
      join(grpc, "package.json"),
      JSON.stringify({
        name: "@hesperia/grpc",
        type: "module",
        exports: {
          ".": "./dist/index.js",
          "./browser": "./dist/browser.js",
          "./browser-build": "./dist/browser-build.js",
        },
      }),
    );
    await writeFile(join(grpc, "dist/index.js"), "export {};\n");
    await writeFile(join(grpc, "dist/browser.js"), "export {};\n");
    await writeFile(
      join(connect, "package.json"),
      JSON.stringify({
        name: "@connectrpc/connect",
        version: "2.2.0",
        main: "./dist/esm/index.js",
      }),
    );
    await writeFile(join(connect, "dist/esm/index.js"), "export {};\n");

    const peer = split ? join(grpc, "dist/node_modules/@bufbuild/protobuf") : protobuf;

    await fakeProtobuf(protobuf, version);

    if (split) await fakeProtobuf(peer, version);

    // Copy the first-party adapter so its issuer belongs to this synthetic graph.
    await copyFile(
      Bun.resolveSync("@hesperia/grpc/browser-build", import.meta.dir),
      join(grpc, "dist/browser-build.js"),
    );

    const appResolve = createRequire(config).resolve;
    const entry = await realpath(appResolve("@hesperia/grpc"));
    const adapterResolve = createRequire(entry).resolve;
    const connectEntry = await realpath(adapterResolve("@connectrpc/connect"));
    const appPeer = await realpath(appResolve("@bufbuild/protobuf"));
    const connectPeer = await realpath(createRequire(connectEntry).resolve("@bufbuild/protobuf"));
    const adapterPeer = await realpath(adapterResolve("@bufbuild/protobuf"));

    expect(entry).toBe(await realpath(join(grpc, "dist/index.js")));
    expect(connectEntry).toBe(await realpath(join(connect, "dist/esm/index.js")));
    expect(appPeer).toBe(await realpath(join(protobuf, "dist/commonjs/index.js")));
    expect(connectPeer).toBe(appPeer);
    expect(adapterPeer).toBe(await realpath(join(peer, "dist/commonjs/index.js")));
    expect(adapterPeer === connectPeer).toBe(!split);

    const adapter = (await import(pathToFileURL(join(grpc, "dist/browser-build.js")).href)) as {
      grpcBrowser: typeof grpcBrowser;
    };

    return await adapter.grpcBrowser().prepareBrowserInputs(config);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("gRPC browser preparation refuses version, source and issuer drift", async () => {
  await expect(prepareSyntheticBrowser("2.15.0")).rejects.toThrow(
    "Unsupported gRPC browser dependency @bufbuild/protobuf",
  );
  await expect(prepareSyntheticBrowser("2.16.0")).rejects.toThrow(
    "Unrecognized gRPC browser dependency source",
  );
  await expect(prepareSyntheticBrowser("2.16.0", true)).rejects.toThrow(
    "must share one @bufbuild/protobuf installation",
  );
});

test("browser capability analysis still rejects host access in protobuf callers", () => {
  for (const source of [
    "export const read = () => process.env.BUF_BIGINT_DISABLE;",
    "export const read = () => globalThis.process.env.BUF_BIGINT_DISABLE;",
    "export const read = (key) => globalThis[key];",
  ]) {
    const diagnostics = analyzeBrowserCapabilities([
      {
        filename: "app.tsx",
        source:
          'import { read } from "./reader.ts"; export default function App() { return <html><head/><body>{read()}</body></html>; }',
      },
      { filename: "reader.ts", source },
    ]);

    expect(diagnostics.some((item) => item.code === "HES-CAPABILITY-RESOLVE")).toBe(false);
    expect(
      diagnostics.some(
        (item) => basename(item.filename) === "reader.ts" && item.code.startsWith("HES-CAPABILITY"),
      ),
    ).toBe(true);
  }
});
