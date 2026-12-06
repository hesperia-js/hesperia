import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildInProjectProcess,
  editorInProjectProcess,
} from "../../packages/tooling/src/project-worker-client.ts";
import { checkProject, prepareBuild } from "../../packages/tooling/src/project.ts";
import { linkFrameworkPackages, unlinkFrameworkPackages } from "./fixture-dependencies.ts";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await unlinkFrameworkPackages(root);

    await rm(root, { recursive: true, force: true });
  }
});

test("a configured development build refuses a changed plugin import and can rebuild", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-worker-plugin-input-"));

  roots.push(root);

  await linkFrameworkPackages(root);
  await mkdir(join(root, "src"));
  await writeFile(
    join(root, "app.tsx"),
    'import palette from "./palette.dat" with { type: "palette" }; export default function App() { return <html><head></head><body>{palette}</body></html>; }',
  );

  const asset = join(root, "palette.dat");

  await writeFile(asset, "captured-before-change");
  await writeFile(
    join(root, "hesperia.config.ts"),
    `
import { writeFile } from "node:fs/promises";
import { defineConfig } from "@hesperia/tooling";

export default defineConfig({
  plugins: [{
    name: "palette",
    importTypes: {
      async palette(input) {
        const value = await input.file.blob.text();
        if (value === "captured-before-change")
          await writeFile(input.file.filename, "captured-after-change");

        return {
          declaration: { code: "declare const value: string; export default value;", origin: input.importSpan },
          browser: { code: "export default " + JSON.stringify(value) + ";", origin: input.importSpan },
        };
      },
    },
  }],
});
`,
  );

  await expect(prepareBuild(root, true)).rejects.toMatchObject({
    message: "A captured plugin input changed during browser development preparation: " + asset,
    watch: expect.arrayContaining([{ kind: "file", file: asset }]),
  });
  expect(await readFile(asset, "utf8")).toBe("captured-after-change");

  const current = await prepareBuild(root, true);
  const scripts = (
    await Promise.all(
      [...current.files]
        .filter(([path]) => path.endsWith(".js"))
        .map(([, script]) => script.text()),
    )
  ).join("\n");

  expect(scripts).toContain("captured-after-change");
  expect(scripts).not.toContain("captured-before-change");
}, 60_000);

test("project-root worker reloads changed config and ignores plugin logging", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-worker-"));

  roots.push(root);

  await linkFrameworkPackages(root);

  await mkdir(join(root, "src/routes"), { recursive: true });

  await writeFile(
    join(root, "src/routes/+route.ts"),
    [
      'import { route } from "hesperia/routing";',
      "export default route({ render: {",
      '  clientRender: "required", ssr: "forbidden", stream: "forbidden",',
      '  ssg: "forbidden", hydration: "forbidden",',
      "} });",
    ].join("\n"),
  );

  await writeFile(
    join(root, "src/routes/+page.tsx"),
    "export default function Page() { return null; }",
  );

  const source =
    'import { LABEL } from "hesperia/config/public"; export default function App() { return <html><head></head><body>{LABEL}</body></html>; }';

  await writeFile(join(root, "app.tsx"), source);

  const config = (label: string) => `
import { defineConfig } from "@hesperia/tooling";
console.log("config log ${label}");
export default defineConfig({
  target: { version: 1, runtime: "browser", profile: "static" },
  mountURL: "/worker",
  public: { LABEL: "${label}", SPECIAL: { values: [undefined, Infinity, -Infinity, NaN, -0] } },
  plugins: [{ name: "logging", transformSource(input) {
    console.log("plugin log ${label}");
    return { code: input.current };
  } }],
});`;

  await writeFile(join(root, "hesperia.config.ts"), config("first"));

  const first = await editorInProjectProcess(root, new Map([[join(root, "app.tsx"), source]]));

  expect(first.configuration.public?.LABEL).toBe("first");

  expect(first.configuration.mountURL).toBe("/worker");

  expect(first.modules.some((item) => item.filename.endsWith("app.tsx"))).toBe(true);

  await writeFile(join(root, "hesperia.config.ts"), config("second"));

  const second = await editorInProjectProcess(root, new Map([[join(root, "app.tsx"), source]]));

  expect(second.configuration.public?.LABEL).toBe("second");

  const special = second.configuration.public?.SPECIAL as { values: number[] };

  expect(special.values[0]).toBeUndefined();

  expect(special.values[1]).toBe(Infinity);

  expect(special.values[2]).toBe(-Infinity);

  expect(Number.isNaN(special.values[3])).toBe(true);

  expect(Object.is(special.values[4], -0)).toBe(true);

  expect((await checkProject(root)).some((item) => item.severity === "error")).toBe(false);

  const build = await buildInProjectProcess(root, false);

  expect(build.hosting.version).toBe(1);

  expect("publicFiles" in build).toBe(false);

  expect(build.hosting.standaloneMountURL).toBe("/worker");

  expect(build.hosting.assets.map((asset) => asset.path)).toStrictEqual(
    [...build.files.keys()].filter((path) => path.startsWith("/assets/")).sort(),
  );

  const scripts = (
    await Promise.all(
      [...build.files]
        .filter(([name]) => name.endsWith(".js"))
        .map(async ([, blob]) => blob.text()),
    )
  ).join("\n");

  expect(scripts.includes("second")).toBe(true);

  const binary = new Uint8Array([0x00, 0x80, 0xff, 0xc3, 0x28]);

  await mkdir(join(root, "public"));

  await writeFile(join(root, "public", "worker.bin"), binary);

  const captured = await prepareBuild(root);

  expect(captured.files.size).toBeGreaterThan(0);

  expect(captured.hosting.version).toBe(2);

  expect("publicFiles" in captured).toBe(true);

  if (!("publicFiles" in captured)) throw new Error("Expected a version 2 public capture");

  expect(captured.hosting.publicFiles).toHaveLength(1);

  expect(captured.hosting.publicFiles[0]).toMatchObject({
    relativePath: "worker.bin",
    urlPath: "/worker.bin",
    contentType: "application/octet-stream",
  });

  expect(captured.files.has("/worker.bin")).toBe(false);

  const publicBlob = captured.publicFiles.get("/worker.bin");

  expect(publicBlob).toBeInstanceOf(Blob);

  expect(publicBlob!.type).toBe("application/octet-stream");

  expect([...new Uint8Array(await publicBlob!.arrayBuffer())]).toStrictEqual([...binary]);

  await writeFile(
    join(root, "hesperia.config.ts"),
    `setInterval(() => {}, 3_600_000);\n${config("third")}`,
  );

  expect(
    (await editorInProjectProcess(root, new Map([[join(root, "app.tsx"), source]]))).configuration
      .public?.LABEL,
  ).toBe("third");

  await writeFile(
    join(root, "hesperia.config.ts"),
    "setInterval(() => {}, 3_600_000); export default { unsupported: true };",
  );

  await expect(
    editorInProjectProcess(root, new Map([[join(root, "app.tsx"), source]])),
  ).rejects.toThrow("Unknown Hesperia configuration option");

  await writeFile(
    join(root, "hesperia.config.ts"),
    "setInterval(() => {}, 3_600_000); await new Promise(() => {});",
  );

  const controller = new AbortController();
  const pending = editorInProjectProcess(
    root,
    new Map([[join(root, "app.tsx"), source]]),
    controller.signal,
  );

  setTimeout(() => controller.abort(), 100);

  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
}, 60_000);

test("the configured worker refuses a development build after its configuration changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-worker-config-"));

  roots.push(root);

  await linkFrameworkPackages(root);
  await mkdir(join(root, "src"));
  await writeFile(
    join(root, "app.tsx"),
    "export default function App() { return <html><head></head><body>Hello</body></html>; }",
  );

  const filename = join(root, "hesperia.config.ts");
  const config = (change: boolean) => `
import { appendFile } from "node:fs/promises";
import { defineConfig } from "@hesperia/tooling";
export default defineConfig({
  plugins: [{
    name: "edit-config",
    async transformSource(input) {
      if (${change} && input.filename.endsWith("app.tsx")) {
        await appendFile(new URL(import.meta.url), "\\n// edited during compilation\\n");
      }
      return { code: input.current };
    },
  }],
});
`;

  await writeFile(filename, config(false));

  expect((await prepareBuild(root, true)).files.size).toBeGreaterThan(0);

  await writeFile(filename, config(true));

  await expect(prepareBuild(root, true)).rejects.toThrow(
    "The original project configuration changed during browser development preparation",
  );

  expect((await readFile(filename, "utf8")).endsWith("// edited during compilation\n")).toBe(true);
}, 60_000);
