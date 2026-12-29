import { createHash } from "node:crypto";
import { copyFile, readFile, mkdir, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { freemem } from "node:os";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    node: { type: "string" },
    buf: { type: "string" },
    plugin: { type: "string" },
    "work-dir": { type: "string" },
    out: { type: "string" },
  },
});
const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const nodeExecutable = requiredPath(values.node, "node");
const bufExecutable = requiredPath(values.buf, "buf");
const plugin = requiredPath(values.plugin, "plugin");
const workDirectory = requiredPath(values["work-dir"], "work-dir");
const outputDirectory = requiredPath(values.out, "out");
const serviceAllSource = join(repository, "tests/native/fixtures/grpc/service-all.proto");
const nodeModules = resolve(dirname(plugin), "../../..");
const manifests = [
  ["@bufbuild/buf", "1.74.0", "085230b4de96ecfee56db648f87d5f688ce16638da81d8106db3e98029fa9119"],
  [
    "@bufbuild/buf-win32-x64",
    "1.74.0",
    "53060810a48edb5a50584488884afd9d2613832ebcd1b5b207840539e261e5b9",
  ],
  [
    "@bufbuild/protoc-gen-es",
    "2.16.0",
    "845847c36985756cc22f1d25d54b17c1a47f8f043dcb6a37a7e9ab9f7d0060ca",
  ],
  [
    "@bufbuild/protobuf",
    "2.16.0",
    "44218ea11ba904877bcbc9a22d42eb14b9df86df1490b2390e296348276049bf",
  ],
  [
    "@bufbuild/protoplugin",
    "2.16.0",
    "3802d8f2f3760d654dc48b6b4d26088f8cee851edd17fb8c63ee4bd4463e2855",
  ],
  ["typescript", "5.4.5", "16954c7d68c1a4e8a24962e9e25f92620c5416295e4b7ac5b01c93fa282a7ac4"],
  ["@typescript/vfs", "1.6.5", "e95ee17497279bb6f09dd137405ebc50685208b97ebebf31a36f76378d5c3e88"],
  ["debug", "4.4.3", "ea8e33d63fe5f3a4c36609b6c3df8e2ef1f8b8ba2fc3a2e1e53cb27291f384af"],
  ["ms", "2.1.3", "1a6b4d9739790c0b94ab96c8cc0507e281c164c311ff4fbf5e57fb8d26290b40"],
] as const;

if (process.platform !== "win32" || process.arch !== "x64")
  throw new Error("This pinned generator profile supports Windows x64");

if (freemem() < 1024 ** 3)
  throw new Error("Protobuf generation requires a 1 GiB free-memory floor");

await requireHash(
  nodeExecutable,
  "0d0f5e39f9f3d9587bc19f73eab3c2c9c4903fd02d6dbf9c853dd81b3d95fad4",
);
await requireHash(
  bufExecutable,
  "0677ba830deceadd619455b058631cc00ffbe305858e03d6a90b17b12cb16d38",
);
await requireHash(plugin, "b38456e1a3b4fa86becfa3d9b8c23198e3ac77261f0c67efb934f8c61d95684e");

await requireHash(
  serviceAllSource,
  "655d31f2f6c6844bec5dbee0c972c34fef9cc0a83f84c8e8bbeed110ce7beb6f",
);

for (const [name, version, hash] of manifests) {
  const path = join(nodeModules, name, "package.json");

  await requireHash(path, hash);

  const manifest = JSON.parse(await readFile(path, "utf8")) as { name: string; version: string };

  if (manifest.name !== name || manifest.version !== version)
    throw new Error(`Unexpected installed generator package: ${name}`);
}

await mkdir(workDirectory);
await mkdir(outputDirectory);
await mkdir(join(workDirectory, "tmp"));
await mkdir(join(workDirectory, "buf-cache"));

const serviceAllInputDirectory = join(workDirectory, "service-all-input");
const serviceAllStagedSource = join(serviceAllInputDirectory, "extra/service-all.proto");

await mkdir(dirname(serviceAllStagedSource), { recursive: true });

await copyFile(serviceAllSource, serviceAllStagedSource);

await requireHash(
  serviceAllStagedSource,
  "655d31f2f6c6844bec5dbee0c972c34fef9cc0a83f84c8e8bbeed110ce7beb6f",
);

const template = join(workDirectory, "buf.gen.yaml");

await writeFile(
  template,
  [
    "version: v2",
    "plugins:",
    "  - local:",
    `      - ${JSON.stringify(nodeExecutable)}`,
    `      - ${JSON.stringify(plugin)}`,
    `    out: ${JSON.stringify(outputDirectory)}`,
    "    opt:",
    "      - target=ts",
    "      - import_extension=js",
    "inputs:",
    `  - directory: ${JSON.stringify(serviceAllInputDirectory)}`,
    "",
  ].join("\n"),
);

if (freemem() < 1024 ** 3)
  throw new Error("The 1 GiB free-memory floor no longer holds before Buf launch");

const result = spawnSync(bufExecutable, ["generate", "--template", template], {
  cwd: repository,
  env: {
    ...process.env,
    BUF_CACHE_DIR: join(workDirectory, "buf-cache"),
    TEMP: join(workDirectory, "tmp"),
    TMP: join(workDirectory, "tmp"),
  },
  stdio: "inherit",
  timeout: 60_000,
  windowsHide: true,
});

if (result.error) throw result.error;

if (result.status !== 0)
  throw new Error(`Buf generation failed: ${result.status ?? result.signal}`);

const generatedServiceAll = join(outputDirectory, "extra/service-all_pb.ts");

await requireHash(
  generatedServiceAll,
  "88d7e722b98152e182699e43263d5e7cb75c8eeb52aa8f4ff33cd588e8af3c17",
);

console.log(
  JSON.stringify({
    serviceAll: {
      source: serviceAllSource,
      sourceSha256: await hashFile(serviceAllSource),
      stagedSource: serviceAllStagedSource,
      logicalProtoPath: "extra/service-all.proto",
      rawGenerated: generatedServiceAll,
      rawSha256: await hashFile(generatedServiceAll),
    },
    nodeExecutable,
    bufExecutable,
    plugin,
    packageManifests: manifests.map(([name, version, sha256]) => ({ name, version, sha256 })),
  }),
);

function requiredPath(value: string | undefined, option: string): string {
  if (!value || !isAbsolute(value))
    throw new TypeError(`--${option} requires an explicit absolute path`);

  return resolve(value);
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");

  for await (const chunk of createReadStream(path)) hash.update(chunk);

  return hash.digest("hex");
}

async function requireHash(path: string, expected: string): Promise<void> {
  if ((await hashFile(path)) !== expected)
    throw new Error(`Pinned generator input differs: ${path}`);
}
