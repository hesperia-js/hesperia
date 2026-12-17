import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkProject } from "../../packages/tooling/src/project.ts";
import {
  projectConfigurationSourceCapture,
  readConfiguration,
  type ProjectConfiguration,
} from "../../packages/tooling/src/configuration.ts";

const roots: string[] = [];
const invalidationDefaults = {
  invalidationBudgets: {
    initialDeadlineMs: 30_000,
    recoveryAttemptMs: 30_000,
    recoveryAdmissionRetentionMs: 86_400_000,
    latestLookupGraceMs: 3_600_000,
  },
  invalidationFreshness: { mode: "revoke" },
} satisfies Pick<ProjectConfiguration, "invalidationBudgets" | "invalidationFreshness">;

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

test("project freshness captures its default and retention limit independently", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-config-freshness-"));

  roots.push(root);
  const filename = join(root, "hesperia.config.json");

  for (const [input, choice, limit] of [
    [{}, { mode: "revoke" }, undefined],
    [{ staleRetentionMs: 5000 }, { mode: "revoke" }, 5000],
    [{ freshness: "revoke", staleRetentionMs: 5000 }, { mode: "revoke" }, 5000],
    [{ freshness: "retain" }, undefined, undefined],
    [
      { freshness: "retain", staleRetentionMs: 5000 },
      { mode: "retain-old", finiteStaleWindowMs: 5000 },
      5000,
    ],
  ] as const) {
    await writeFile(filename, JSON.stringify(input));
    const configuration = await readConfiguration(root);

    expect(configuration.invalidationFreshness).toStrictEqual(choice);
    expect(configuration.freshness).toBe("freshness" in input ? input.freshness : undefined);
    expect(configuration.staleRetentionMs).toBe(limit);

    if (choice === undefined) {
      expect(Object.hasOwn(configuration, "invalidationFreshness")).toBe(false);
      expect(
        Object.hasOwn(
          projectConfigurationSourceCapture(configuration)!.invalidationPolicy.resolved,
          "invalidationFreshness",
        ),
      ).toBe(false);
    }

    expect(
      projectConfigurationSourceCapture(configuration)?.invalidationPolicy.authored,
    ).toStrictEqual({
      invalidation: {},
      freshness: "freshness" in input ? input.freshness : null,
      ...(limit === undefined ? {} : { staleRetentionMs: limit }),
    });
  }

  for (const input of [
    { freshness: "stale", staleRetentionMs: 1 },
    { staleRetentionMs: 0 },
    { staleRetentionMs: -1 },
    { staleRetentionMs: 1.5 },
    { staleRetentionMs: Number.MAX_SAFE_INTEGER + 1 },
    { staleRetentionMs: null },
  ]) {
    await writeFile(filename, JSON.stringify(input));
    await expect(readConfiguration(root)).rejects.toThrow();
  }
});

test("project regeneration captures authored fields and preserves unavailable source evidence", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-config-regeneration-"));

  roots.push(root);
  const defaults = await readConfiguration(root);

  expect(defaults.regeneration).toBeUndefined();
  expect(projectConfigurationSourceCapture(defaults)?.regeneration).toStrictEqual({
    kind: "absent",
  });

  const filename = join(root, "hesperia.config.json");

  for (const regeneration of [
    {},
    { deadlineMs: 1234 },
    { publicationRetryLimit: 0 },
    { deadlineMs: Number.MAX_SAFE_INTEGER, publicationRetryLimit: 3 },
  ]) {
    await writeFile(filename, JSON.stringify({ regeneration }));
    const configuration = await readConfiguration(root);

    expect(configuration.regeneration).toStrictEqual(regeneration);
    expect(Object.isFrozen(configuration.regeneration)).toBe(true);
    expect(projectConfigurationSourceCapture(configuration)?.regeneration).toStrictEqual({
      kind: "present",
      value: regeneration,
    });
  }

  for (const regeneration of [
    null,
    [],
    1,
    { other: 1 },
    { deadlineMs: 0 },
    { deadlineMs: -1 },
    { deadlineMs: 1.5 },
    { deadlineMs: Number.MAX_SAFE_INTEGER + 1 },
    { publicationRetryLimit: -1 },
    { publicationRetryLimit: 1.5 },
    { publicationRetryLimit: "3" },
    { publicationRetryLimit: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    await writeFile(filename, JSON.stringify({ regeneration }));
    await expect(readConfiguration(root)).rejects.toThrow("regeneration");
  }

  const unavailableRoot = await mkdtemp(
    join(tmpdir(), "hesperia-config-regeneration-unavailable-"),
  );

  roots.push(unavailableRoot);
  await mkdir(join(unavailableRoot, "hesperia.config.ts"));
  const unavailable = await readConfiguration(unavailableRoot);

  expect(projectConfigurationSourceCapture(unavailable)?.regeneration).toStrictEqual({
    kind: "unavailable",
  });
});

test("project invalidation budgets resolve defaults and reject invalid overrides", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-config-invalidation-"));

  roots.push(root);

  const defaults = await readConfiguration(root);

  expect(defaults).toMatchObject(invalidationDefaults);

  expect(Object.isFrozen(defaults.invalidationBudgets)).toBe(true);

  expect(Object.isFrozen(defaults.invalidationFreshness)).toBe(true);

  const filename = join(root, "hesperia.config.json");

  await writeFile(
    filename,
    JSON.stringify({ invalidation: { initialDeadlineMs: 1234, latestLookupGraceMs: 0 } }),
  );

  const configured = await readConfiguration(root);

  expect(configured.invalidationBudgets).toStrictEqual({
    initialDeadlineMs: 1234,
    recoveryAttemptMs: 30_000,
    recoveryAdmissionRetentionMs: 86_400_000,
    latestLookupGraceMs: 0,
  });

  expect(Object.isFrozen(configured.invalidationBudgets)).toBe(true);

  await writeFile(
    filename,
    JSON.stringify({
      invalidation: {
        initialDeadlineMs: 1,
        recoveryAttemptMs: 2,
        recoveryAdmissionRetentionMs: Number.MAX_SAFE_INTEGER,
        latestLookupGraceMs: 3,
      },
    }),
  );

  expect((await readConfiguration(root)).invalidationBudgets).toStrictEqual({
    initialDeadlineMs: 1,
    recoveryAttemptMs: 2,
    recoveryAdmissionRetentionMs: Number.MAX_SAFE_INTEGER,
    latestLookupGraceMs: 3,
  });

  await writeFile(filename, '{"invalidation":{"latestLookupGraceMs":-0}}');

  expect((await readConfiguration(root)).invalidationBudgets?.latestLookupGraceMs).toBe(0);

  for (const invalidation of [
    null,
    [],
    1,
    { unknown: 1 },
    { initialDeadlineMs: 0 },
    { recoveryAttemptMs: -1 },
    { recoveryAdmissionRetentionMs: 0 },
    { latestLookupGraceMs: -1 },
    { initialDeadlineMs: 0.5 },
    { recoveryAttemptMs: "30000" },
    { recoveryAdmissionRetentionMs: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    await writeFile(filename, JSON.stringify({ invalidation }));

    await expect(readConfiguration(root)).rejects.toThrow("invalidation");
  }
});

test("TypeScript invalidation policy is captured before unrelated getters without invoking policy accessors", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-config-invalidation-ts-"));

  roots.push(root);

  const filename = join(root, "hesperia.config.ts");

  await writeFile(
    filename,
    `const invalidation = { initialDeadlineMs: 1234, latestLookupGraceMs: 0 };
export default {
  invalidation,
  get mountURL() {
    invalidation.initialDeadlineMs = 9999;
    return "/policy";
  },
};`,
  );

  const configured = await readTypeScriptConfiguration(root);

  expect(configured.exitCode, configured.stderr).toBe(0);

  expect(JSON.parse(configured.stdout)).toMatchObject({
    mountURL: "/policy",
    invalidationBudgets: { initialDeadlineMs: 1234, latestLookupGraceMs: 0 },
    invalidationFreshness: { mode: "revoke" },
  });

  for (const source of [
    '{ get invalidation() { throw new Error("policy getter invoked"); } }',
    '{ invalidation: { get initialDeadlineMs() { throw new Error("policy getter invoked"); } } }',
    '{ invalidation: { [Symbol("unknown")]: 1 } }',
    "{ invalidation: { initialDeadlineMs: Infinity } }",
  ]) {
    await writeFile(filename, `export default ${source};`);

    const result = await readTypeScriptConfiguration(root);

    expect(result.exitCode).not.toBe(0);

    expect(result.stderr).toContain("invalidation");

    expect(result.stderr).not.toContain("policy getter invoked");
  }

  for (const field of ["freshness", "staleRetentionMs"]) {
    await writeFile(
      filename,
      `export default { get ${field}() { throw new Error("policy getter invoked"); } };`,
    );
    const result = await readTypeScriptConfiguration(root);

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(field);
    expect(result.stderr).not.toContain("policy getter invoked");
  }
});

test("unsafe HTML and embedded documents require explicit boolean project permissions", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-config-"));

  roots.push(root);

  expect(await readConfiguration(root)).toStrictEqual({
    allowUnsafeHTML: false,
    allowUnsafeEmbed: false,
    channelDefaults: { sendTimeoutMs: 10_000, maxPendingSends: 64 },
    ...invalidationDefaults,
    mountURL: "/",
    developmentRuntime: "bun",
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
    ...invalidationDefaults,
    mountURL: "/",
    developmentRuntime: "bun",
    resolutionOverrides: { browser: {} },
  });

  await writeFile(join(root, "hesperia.config.json"), "{}");

  expect(await readConfiguration(root)).toStrictEqual({
    allowUnsafeHTML: false,
    allowUnsafeEmbed: false,
    channelDefaults: { sendTimeoutMs: 10_000, maxPendingSends: 64 },
    ...invalidationDefaults,
    mountURL: "/",
    developmentRuntime: "bun",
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

test("development runtime defaults to bun and accepts only the declared values", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-config-runtime-"));

  roots.push(root);

  const defaultConfiguration = await readConfiguration(root);

  expect(defaultConfiguration.developmentRuntime).toBe("bun");
  expect(Object.isFrozen(defaultConfiguration)).toBe(true);

  const jsonFile = join(root, "hesperia.config.json");

  for (const developmentRuntime of ["bun", "deployment"] as const) {
    await writeFile(jsonFile, JSON.stringify({ developmentRuntime }));

    const configuration = await readConfiguration(root);

    expect(configuration.developmentRuntime).toBe(developmentRuntime);
    expect(Object.isFrozen(configuration)).toBe(true);
  }

  for (const developmentRuntime of [null, false, 1, {}, [], "node"]) {
    await writeFile(jsonFile, JSON.stringify({ developmentRuntime }));

    await expect(readConfiguration(root)).rejects.toThrow(
      'developmentRuntime must be "bun" or "deployment"',
    );
  }
});

test("TypeScript development runtime values use own data properties without coercion", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-config-runtime-ts-"));

  roots.push(root);

  await writeFile(
    join(root, "hesperia.config.ts"),
    'export default { developmentRuntime: "deployment" };',
  );

  const validConfiguration = await readTypeScriptConfiguration(root);

  expect(validConfiguration.exitCode, validConfiguration.stderr).toBe(0);
  expect(JSON.parse(validConfiguration.stdout).developmentRuntime).toBe("deployment");

  await writeFile(
    join(root, "hesperia.config.ts"),
    "export default { developmentRuntime: undefined };",
  );

  const undefinedConfiguration = await readTypeScriptConfiguration(root);

  expect(undefinedConfiguration.exitCode, undefinedConfiguration.stderr).toBe(0);
  expect(JSON.parse(undefinedConfiguration.stdout).developmentRuntime).toBe("bun");

  await writeFile(
    join(root, "hesperia.config.ts"),
    'export default { developmentRuntime: new String("deployment") };',
  );

  const uncoercedConfiguration = await readTypeScriptConfiguration(root);

  expect(uncoercedConfiguration.exitCode).not.toBe(0);
  expect(uncoercedConfiguration.stderr).toContain(
    'developmentRuntime must be "bun" or "deployment"',
  );

  await writeFile(
    join(root, "hesperia.config.ts"),
    'export default Object.defineProperty({}, "developmentRuntime", { get() { throw new Error("runtime getter invoked"); } });',
  );

  const accessorConfiguration = await readTypeScriptConfiguration(root);

  expect(accessorConfiguration.exitCode).not.toBe(0);
  expect(accessorConfiguration.stderr).toContain("developmentRuntime must be an own data property");
  expect(accessorConfiguration.stderr).not.toContain("runtime getter invoked");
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
    ...invalidationDefaults,
    mountURL: "/",
    developmentRuntime: "bun",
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
    ...invalidationDefaults,
    mountURL: "/dashboard",
    developmentRuntime: "bun",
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
    ...invalidationDefaults,
    mountURL: "/",
    developmentRuntime: "bun",
    resolutionOverrides: { browser: {} },
  });

  await writeFile(join(root, "hesperia.config.ts"), 'export default { mountURL: "/東京/café/" };');

  const unicodeConfig = await readTypeScriptConfiguration(root);

  expect(unicodeConfig.exitCode).toBe(0);

  expect(JSON.parse(unicodeConfig.stdout)).toStrictEqual({
    allowUnsafeHTML: false,
    allowUnsafeEmbed: false,
    channelDefaults: { sendTimeoutMs: 10_000, maxPendingSends: 64 },
    ...invalidationDefaults,
    mountURL: "/%E6%9D%B1%E4%BA%AC/caf%C3%A9",
    developmentRuntime: "bun",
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
      ...invalidationDefaults,
      mountURL: "/first",
      developmentRuntime: "bun",
      resolutionOverrides: { browser: {} },
    },
    unchanged: {
      allowUnsafeHTML: true,
      allowUnsafeEmbed: true,
      channelDefaults: { sendTimeoutMs: 10_000, maxPendingSends: 64 },
      ...invalidationDefaults,
      mountURL: "/first",
      developmentRuntime: "bun",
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
