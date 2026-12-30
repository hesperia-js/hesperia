import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkProject } from "../../packages/tooling/src/project.ts";
import { readConfiguration } from "../../packages/tooling/src/configuration.ts";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

test("unsafe HTML and embedded documents require explicit boolean project permissions", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-config-"));

  roots.push(root);

  expect(await readConfiguration(root)).toStrictEqual({
    allowUnsafeHTML: false,
    allowUnsafeEmbed: false,
    channelDefaults: { sendTimeoutMs: 10_000, maxPendingSends: 64 },
    mountURL: "/",
    resolutionOverrides: { browser: {} },
  });

  await writeFile(
    join(root, "hesperia.config.json"),
    '{"allowUnsafeHTML":true,"allowUnsafeEmbed":true}',
  );

  expect(await readConfiguration(root)).toStrictEqual({
    allowUnsafeHTML: true,
    allowUnsafeEmbed: true,
    channelDefaults: { sendTimeoutMs: 10_000, maxPendingSends: 64 },
    mountURL: "/",
    resolutionOverrides: { browser: {} },
  });

  await writeFile(join(root, "hesperia.config.json"), "{}");

  expect(await readConfiguration(root)).toStrictEqual({
    allowUnsafeHTML: false,
    allowUnsafeEmbed: false,
    channelDefaults: { sendTimeoutMs: 10_000, maxPendingSends: 64 },
    mountURL: "/",
    resolutionOverrides: { browser: {} },
  });

  await writeFile(join(root, "hesperia.config.json"), '{"allowUnsafeHTML":"true"}');

  await expect(readConfiguration(root)).rejects.toThrow("must be a boolean");

  await writeFile(join(root, "hesperia.config.json"), '{"allowUnsafeEmbed":"true"}');

  await expect(readConfiguration(root)).rejects.toThrow("allowUnsafeEmbed must be a boolean");

  await writeFile(join(root, "hesperia.config.json"), '{"allowUnsafeHtml":true}');

  await expect(readConfiguration(root)).rejects.toThrow("Unknown Hesperia configuration option");

  await writeFile(join(root, "hesperia.config.json"), "[]");

  await expect(readConfiguration(root)).rejects.toThrow("must contain an object");

  await writeFile(join(root, "hesperia.config.json"), "");

  await expect(readConfiguration(root)).rejects.toThrow();
});

test("resolves the complete channel defaults from project configuration", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-config-"));

  roots.push(root);
  const file = join(root, "hesperia.config.json");

  await writeFile(file, JSON.stringify({ channels: { sendTimeoutMs: 1250 } }));
  expect((await readConfiguration(root)).channelDefaults).toStrictEqual({
    sendTimeoutMs: 1250,
    maxPendingSends: 64,
  });

  await writeFile(file, JSON.stringify({ channels: { maxPendingSends: 0 } }));
  await expect(readConfiguration(root)).rejects.toThrow(
    "channels.maxPendingSends must be a positive safe integer",
  );
});

test("TypeScript channel settings reject accessors without executing them", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-config-channel-accessor-"));

  roots.push(root);

  const filename = join(root, "hesperia.config.ts");

  await mkdir(join(root, "src"));

  for (const [source, reason] of [
    [
      "{ get channels() { mark(); return { sendTimeoutMs: 1250 }; } }",
      "channels must be an own data property",
    ],
    [
      "{ channels: { get sendTimeoutMs() { mark(); return 1250; } } }",
      "Project policy field sendTimeoutMs must not be an accessor",
    ],
  ] as const) {
    await writeFile(
      filename,
      `import { writeFileSync } from "node:fs";
function mark() { writeFileSync("getter-ran", "yes"); }
export default ${source};`,
    );

    const result = await readTypeScriptConfiguration(root);

    const diagnostic = `Invalid channels configuration in ${filename}: ${reason}`;

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(diagnostic);

    await expect(checkProject(root)).rejects.toThrow(diagnostic);

    expect(await Bun.file(join(root, "getter-ran")).exists()).toBe(false);
  }
});

test("reads exact browser resolution overrides, including relative module names", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-config-"));

  roots.push(root);

  await writeFile(
    join(root, "hesperia.config.json"),
    JSON.stringify({
      resolutionOverrides: {
        browser: {
          "some-package": "./src/browser-replacement.ts",
          "./local-package.ts": "../src/browser-replacement.ts",
          "other-package/subpath": "fallback-package",
        },
      },
    }),
  );

  expect(await readConfiguration(root)).toStrictEqual({
    allowUnsafeHTML: false,
    allowUnsafeEmbed: false,
    channelDefaults: { sendTimeoutMs: 10_000, maxPendingSends: 64 },
    mountURL: "/",
    resolutionOverrides: {
      browser: {
        "some-package": "./src/browser-replacement.ts",
        "./local-package.ts": "../src/browser-replacement.ts",
        "other-package/subpath": "fallback-package",
      },
    },
  });

  await writeFile(
    join(root, "hesperia.config.json"),
    JSON.stringify({ resolutionOverrides: { browser: { "some-*": "replacement" } } }),
  );

  await expect(readConfiguration(root)).rejects.toThrow(
    "Invalid browser resolution override import name",
  );
});

test("mountURL defaults and canonicalizes from JSON and TypeScript configuration", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-config-"));

  roots.push(root);

  await writeFile(join(root, "hesperia.config.json"), JSON.stringify({ mountURL: "/dashboard/" }));

  expect(await readConfiguration(root)).toStrictEqual({
    allowUnsafeHTML: false,
    allowUnsafeEmbed: false,
    channelDefaults: { sendTimeoutMs: 10_000, maxPendingSends: 64 },
    mountURL: "/dashboard",
    resolutionOverrides: { browser: {} },
  });

  await rm(join(root, "hesperia.config.json"));

  await writeFile(join(root, "hesperia.config.ts"), "export default {};");

  const defaultConfig = await readTypeScriptConfiguration(root);

  expect(defaultConfig.exitCode).toBe(0);

  expect(JSON.parse(defaultConfig.stdout)).toStrictEqual({
    allowUnsafeHTML: false,
    allowUnsafeEmbed: false,
    channelDefaults: { sendTimeoutMs: 10_000, maxPendingSends: 64 },
    mountURL: "/",
    resolutionOverrides: { browser: {} },
  });

  await writeFile(join(root, "hesperia.config.ts"), 'export default { mountURL: "/東京/café/" };');

  const unicodeConfig = await readTypeScriptConfiguration(root);

  expect(unicodeConfig.exitCode).toBe(0);

  expect(JSON.parse(unicodeConfig.stdout)).toStrictEqual({
    allowUnsafeHTML: false,
    allowUnsafeEmbed: false,
    channelDefaults: { sendTimeoutMs: 10_000, maxPendingSends: 64 },
    mountURL: "/%E6%9D%B1%E4%BA%AC/caf%C3%A9",
    resolutionOverrides: { browser: {} },
  });
});

test("same-process TypeScript configuration reads reject changed file contents", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-config-reload-"));

  roots.push(root);

  await writeFile(
    join(root, "hesperia.config.ts"),
    'export default { allowUnsafeHTML: true, allowUnsafeEmbed: true, mountURL: "/first" };',
  );

  const moduleUrl = pathToFileURL(
    join(import.meta.dir, "../../packages/tooling/src/configuration.ts"),
  ).href;
  const changedSource =
    'export default { allowUnsafeHTML: false, allowUnsafeEmbed: false, mountURL: "/second" };';
  const script = `
import { writeFile } from "node:fs/promises";
import { readConfiguration } from ${JSON.stringify(moduleUrl)};

const initial = await readConfiguration(process.cwd());
const unchanged = await readConfiguration(process.cwd());
await writeFile("hesperia.config.ts", ${JSON.stringify(changedSource)});
let afterChange;
try {
  afterChange = { kind: "value", configuration: await readConfiguration(process.cwd()) };
} catch (error) {
  afterChange = { kind: "error", message: error instanceof Error ? error.message : String(error) };
}
console.log(JSON.stringify({ initial, unchanged, afterChange }));
`;
  const result = Bun.spawnSync({
    cmd: [process.execPath, "-e", script],
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = new TextDecoder().decode(result.stdout).trim();
  const stderr = new TextDecoder().decode(result.stderr);

  expect(result.exitCode, stderr).toBe(0);

  expect(JSON.parse(stdout)).toStrictEqual({
    initial: {
      allowUnsafeHTML: true,
      allowUnsafeEmbed: true,
      channelDefaults: { sendTimeoutMs: 10_000, maxPendingSends: 64 },
      mountURL: "/first",
      resolutionOverrides: { browser: {} },
    },
    unchanged: {
      allowUnsafeHTML: true,
      allowUnsafeEmbed: true,
      channelDefaults: { sendTimeoutMs: 10_000, maxPendingSends: 64 },
      mountURL: "/first",
      resolutionOverrides: { browser: {} },
    },
    afterChange: {
      kind: "error",
      message: "hesperia.config.ts changed; restart the project Bun command to load it",
    },
  });
});

test("mountURL validation uses the same canonical path rules for JSON and TypeScript", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-config-"));

  roots.push(root);

  for (const mountURL of [42, "/dashboard//child", "/team%2fdocs"]) {
    await writeFile(join(root, "hesperia.config.json"), JSON.stringify({ mountURL }));

    await expect(readConfiguration(root)).rejects.toThrow(TypeError);
  }

  await rm(join(root, "hesperia.config.json"));

  await writeFile(join(root, "hesperia.config.ts"), 'export default { mountURL: "/team%41docs" };');

  const invalidConfig = await readTypeScriptConfiguration(root);

  expect(invalidConfig.exitCode).not.toBe(0);

  expect(invalidConfig.stderr).toContain("mountURL with percent escapes must already be canonical");
});

test("server supplier configuration preserves its module specifier without loading it", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-config-supplier-"));

  roots.push(root);

  const jsonFile = join(root, "hesperia.config.json");
  const specifier = "./server-data-binding.ts";

  await writeFile(
    join(root, "server-data-binding.ts"),
    'throw new Error("supplier module evaluated");',
  );

  await writeFile(jsonFile, JSON.stringify({ serverDataBinding: specifier }));

  expect((await readConfiguration(root)).serverDataBinding).toBe(specifier);

  for (const invalid of [null, false, 1, {}, [], "", "   ", "./bad\0name.ts"]) {
    await writeFile(jsonFile, JSON.stringify({ serverDataBinding: invalid }));

    await expect(readConfiguration(root)).rejects.toThrow("serverDataBinding");
  }

  await rm(jsonFile);

  for (const source of ["export default {};", "export default { serverDataBinding: undefined };"]) {
    await writeFile(join(root, "hesperia.config.ts"), source);

    const absent = await readTypeScriptConfiguration(root);

    expect(absent.exitCode, absent.stderr).toBe(0);

    expect(JSON.parse(absent.stdout)).not.toHaveProperty("serverDataBinding");
  }

  await writeFile(
    join(root, "hesperia.config.ts"),
    `const settings = {
  serverDataBinding: ${JSON.stringify(specifier)},
  get mountURL() {
    settings.serverDataBinding = "./changed-after-capture.ts";
    return "/dashboard";
  },
};
let reflected = false;
export default new Proxy(settings, {
  getOwnPropertyDescriptor(object, key) {
    if (key === "serverDataBinding") {
      if (reflected) throw new Error("supplier reflected twice");
      reflected = true;
    }
    return Reflect.getOwnPropertyDescriptor(object, key);
  },
  get(object, key, receiver) {
    if (key === "serverDataBinding") throw new Error("supplier value read through proxy");
    return Reflect.get(object, key, receiver);
  },
});
`,
  );

  const configuration = await readTypeScriptConfiguration(root);

  expect(configuration.exitCode, configuration.stderr).toBe(0);

  expect(JSON.parse(configuration.stdout)).toMatchObject({
    serverDataBinding: specifier,
    mountURL: "/dashboard",
  });
});

test("server supplier accessors reject without evaluating the authored getter", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-config-supplier-accessor-"));

  roots.push(root);

  for (const configuration of [
    '{ get serverDataBinding() { throw new Error("supplier getter invoked"); } }',
    'Object.defineProperty({}, "serverDataBinding", { get() { throw new Error("supplier getter invoked"); } })',
  ]) {
    await writeFile(join(root, "hesperia.config.ts"), `export default ${configuration};`);

    const result = await readTypeScriptConfiguration(root);

    expect(result.exitCode).not.toBe(0);

    expect(result.stderr).toContain("serverDataBinding");

    expect(result.stderr).toContain("must be an own data property");

    expect(result.stderr).not.toContain("supplier getter invoked");
  }
});

async function readTypeScriptConfiguration(root: string): Promise<{
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}> {
  const moduleUrl = pathToFileURL(
    join(import.meta.dir, "../../packages/tooling/src/configuration.ts"),
  ).href;
  const script = `import { readConfiguration } from ${JSON.stringify(moduleUrl)}; console.log(JSON.stringify(await readConfiguration(process.cwd())));`;
  const result = Bun.spawnSync({
    cmd: [process.execPath, "-e", script],
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });

  return {
    exitCode: result.exitCode,
    stdout: new TextDecoder().decode(result.stdout).trim(),
    stderr: new TextDecoder().decode(result.stderr),
  };
}

test("TypeScript and JSON configuration are exclusive, and JSON cannot execute plugins", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-config-"));

  roots.push(root);

  await writeFile(join(root, "hesperia.config.json"), '{"plugins":[]}');

  await expect(readConfiguration(root)).rejects.toThrow("plugins require hesperia.config.ts");

  await writeFile(join(root, "hesperia.config.ts"), "export default {};");

  await expect(readConfiguration(root)).rejects.toThrow(
    "either hesperia.config.ts or hesperia.config.json",
  );
});

test("configured plugins cannot claim the built-in CSS import type", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-config-"));

  roots.push(root);

  await writeFile(
    join(root, "hesperia.config.ts"),
    'export default { plugins: [{ name: "claim-css", importTypes: { css: () => { throw new Error("claimed"); } } }] };',
  );

  const moduleUrl = pathToFileURL(
    join(import.meta.dir, "../../packages/tooling/src/configuration.ts"),
  );
  const check = Bun.spawnSync({
    cmd: [
      process.execPath,
      "-e",
      `import { readConfiguration } from ${JSON.stringify(moduleUrl.href)}; await readConfiguration(process.cwd());`,
    ],
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });

  expect(check.exitCode).not.toBe(0);

  expect(new TextDecoder().decode(check.stderr)).toContain(
    "Duplicate or built-in import type: css",
  );
});
