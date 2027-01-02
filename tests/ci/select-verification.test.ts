import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { selectVerification } from "../../scripts/ci/select-verification.ts";
import { readSourceImpact } from "../../scripts/ci/source-impact.ts";

function git(repo: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", "-C", repo, ...args], { stdout: "pipe", stderr: "pipe" });

  if (!result.success) throw new Error(new TextDecoder().decode(result.stderr));
  return new TextDecoder().decode(result.stdout).trim();
}

async function put(repo: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(repo, path)), { recursive: true });
  await writeFile(join(repo, path), content);
}

function commit(repo: string): string {
  git(repo, "add", "--all");
  git(
    repo,
    "-c",
    "user.name=CI fixture",
    "-c",
    "user.email=ci@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--quiet",
    "-m",
    "fixture revision",
  );
  return git(repo, "rev-parse", "HEAD");
}

async function withRepo(run: (repo: string) => Promise<void>): Promise<void> {
  const repo = await mkdtemp(join(tmpdir(), "hesperia-verification-selection-"));

  try {
    git(repo, "init", "--quiet");
    await run(repo);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
}

test.each([
  "packages/tooling/src/vendor/saxe/parser.ts",
  "packages/tooling/src/builtin-assets.ts",
  "tests/tooling/builtin-assets.test.ts",
])("Saxe integration owner changes select tooling verification: %s", async (path) => {
  await withRepo(async (repo) => {
    await put(repo, path, "export const value = 1;");

    const base = commit(repo);

    await put(repo, path, "export const value = 2;");

    const result = selectVerification({ repoPath: repo, base, head: commit(repo) });

    expect(result.full).toBe(false);

    expect(result.roots).toContain("tooling");
  });
});

test("product impact selects owner and static dependent roots without unrelated roots", async () => {
  await withRepo(async (repo) => {
    const path = "packages/hesperia/src/data/feed.ts";

    await put(repo, path, "export const value = 1;");
    await put(
      repo,
      "tests/data/feed.test.ts",
      'import { value } from "../../packages/hesperia/src/data/feed.ts"; export { value };',
    );
    await put(
      repo,
      "tests/tooling/feed.test.ts",
      'export { value } from "../../packages/hesperia/src/data/feed.ts";',
    );
    await put(repo, "tests/hosting/unrelated.test.ts", "export const unrelated = true;");
    const base = commit(repo);

    await put(repo, path, "export const value = 2;");
    const result = selectVerification({ repoPath: repo, base, head: commit(repo) });

    expect(result.full).toBe(false);
    expect(result.roots).toStrictEqual(["data", "tooling"]);
    expect([result.browser, result.package, result.vscode, result.golden]).toStrictEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(result.reasons.some((reason) => reason.includes("tests/tooling/feed.test.ts"))).toBe(
      true,
    );
  });
});

test.each(["packages/hesperia/src/scheduling.ts", "packages/hesperia/src/scheduling/node.ts"])(
  "conditional workspace export selects consumers of %s",
  async (changed) => {
    await withRepo(async (repo) => {
      await put(
        repo,
        "packages/hesperia/package.json",
        JSON.stringify({
          name: "hesperia",
          exports: {
            "./scheduling": {
              types: "./dist/scheduling.d.ts",
              node: { import: "./dist/scheduling/node.js", default: "./dist/scheduling/node.js" },
              default: "./dist/scheduling.js",
            },
          },
        }),
      );
      await put(repo, "packages/hesperia/src/scheduling.ts", "export const value = 1;");
      await put(repo, "packages/hesperia/src/scheduling/node.ts", "export const value = 1;");
      await put(
        repo,
        "tests/tooling/scheduling.test.ts",
        'import { value } from "hesperia/scheduling"; export { value };',
      );
      const base = commit(repo);

      await put(repo, changed, "export const value = 2;");
      const result = selectVerification({ repoPath: repo, base, head: commit(repo) });

      expect(result.full, JSON.stringify(result.fallbackReasons)).toBe(false);
      expect(result.roots).toContain("runtime");
      expect(result.roots).toContain("tooling");
      expect(
        result.reasons.some((reason) => reason.includes("tests/tooling/scheduling.test.ts")),
      ).toBe(true);
    });
  },
);

test.each([
  { name: "matching profiles" },
  { name: "a competing development source", competitor: "development/server.ts" },
  { name: "a case-folded development source", competitor: "Development/Server.ts" },
  {
    name: "reordered development conditions",
    development: { default: "./dist/development/server.js", browser: null },
  },
  {
    name: "a mismatched denial",
    development: {
      browser: "./dist/development/server.js",
      default: "./dist/development/server.js",
    },
  },
  {
    name: "a declared development export with only ordinary dist targets",
    competitor: "alternate.ts",
    conditions: {
      types: "./dist/server.d.ts",
      development: "./dist/alternate.js",
      default: "./dist/server.js",
    },
  },
  {
    name: "a nested development condition with only ordinary dist targets",
    competitor: "alternate.ts",
    conditions: {
      types: "./dist/server.d.ts",
      node: { development: "./dist/alternate.js", default: "./dist/server.js" },
      default: "./dist/server.js",
    },
  },
  { name: "a changed projector dependency", alteredProjector: true },
])("checks tracked profile ownership for $name", async (scenario) => {
  await withRepo(async (repo) => {
    const workspace = resolve(import.meta.dir, "../..");
    const projector = "scripts/assertion-specialization.ts";

    for (const path of [
      "scripts/build-packages.ts",
      "scripts/build-profiles.ts",
      projector,
      "scripts/neutral-main-import.ts",
      "scripts/staged-private-types.ts",
      "packages/create-hesperia/scripts/build-creator.ts",
    ]) {
      const authored = await readFile(join(workspace, path), "utf8");
      const contents =
        path === projector && scenario.alteredProjector
          ? authored.replace('"__HESPERIA_DEV__"', '"__CHANGED_DEVELOPMENT_IDENTIFIER__"')
          : authored;

      if (path === projector && scenario.alteredProjector) expect(contents).not.toBe(authored);

      await put(repo, path, contents);
    }

    await put(
      repo,
      "package.json",
      JSON.stringify({ scripts: { build: "bun run scripts/build-packages.ts" } }),
    );
    await put(
      repo,
      "packages/hesperia/package.json",
      JSON.stringify({
        name: "hesperia",
        type: "module",
        scripts: { build: "bunx --bun --no-install tsc -p tsconfig.build.json" },
        exports: {
          "./server": scenario.conditions ?? {
            types: "./dist/server.d.ts",
            development: scenario.development ?? {
              browser: null,
              default: "./dist/development/server.js",
            },
            browser: null,
            default: "./dist/server.js",
          },
        },
      }),
    );
    await put(
      repo,
      "packages/hesperia/tsconfig.build.json",
      JSON.stringify({
        compilerOptions: {
          noEmit: false,
          declaration: true,
          module: "ESNext",
          rootDir: "./src",
          outDir: "./dist",
        },
        include: ["src/**/*.ts"],
        exclude: [],
      }),
    );

    const source = "packages/hesperia/src/server.ts";
    const consumer = "tests/tooling/server.test.ts";

    await put(repo, source, "export const response = 1;");
    await put(repo, consumer, 'export { response } from "hesperia/server";');

    if (scenario.competitor) {
      await put(repo, `packages/hesperia/src/${scenario.competitor}`, "export const response = 3;");
    }

    const base = commit(repo);

    await put(repo, source, "export const response = 2;");

    const head = commit(repo);

    if (scenario.name === "matching profiles") {
      const result = readSourceImpact({ repoPath: repo, base, head });

      expect(
        result.graph.dependenciesByConsumer.get(consumer)?.map((edge) => edge.dependency),
      ).toEqual([source]);
      expect(result.graph.incompleteDependencies.some((entry) => entry.path === consumer)).toBe(
        false,
      );
    } else {
      const result = selectVerification({ repoPath: repo, base, head });

      expect(result.changedPaths.map((item) => item.path)).toEqual([source]);
      expect(result.full).toBe(true);

      for (const revision of ["base", "workspace head"]) {
        expect(result.fallbackReasons).toContain(
          `invalid source dependency graph at ${consumer}: ${revision}: local import "hesperia/server" from ${consumer} has no unique tracked source export`,
        );
      }
    }
  });
});

test("tracks both private development definitions owners and rejects an unproved route", async () => {
  await withRepo(async (repo) => {
    const workspace = resolve(import.meta.dir, "../..");
    const packageRoot = "packages/hesperia";
    const manifest = `${packageRoot}/package.json`;
    const issuer = `${packageRoot}/src/runtime/application.ts`;
    const browser = `${packageRoot}/src/runtime/development-definitions.browser.ts`;
    const native = `${packageRoot}/src/runtime/development-definitions.native.ts`;
    const projector = "scripts/build-profiles.ts";
    const request = "#hesperia-development-definitions";
    const browserBody = "export const load = (url: URL) => import(url.href);";
    const nativeBody = 'export function load(): never { throw new TypeError("Native"); }';
    const projectorBody = await readFile(join(workspace, projector), "utf8");

    for (const path of [
      "scripts/build-packages.ts",
      "scripts/assertion-specialization.ts",
      "scripts/neutral-main-import.ts",
      "scripts/staged-private-types.ts",
      "packages/create-hesperia/scripts/build-creator.ts",
    ]) {
      await put(repo, path, await readFile(join(workspace, path), "utf8"));
    }

    function targets(root: string) {
      const native = `${root}/runtime/development-definitions.native.js`;

      return {
        workerd: native,
        bun: native,
        node: native,
        browser: `${root}/runtime/development-definitions.browser.js`,
        default: native,
      };
    }

    const development = targets("./dist/development");
    const { default: fallback, ...namedDevelopment } = development;
    const expected = {
      types: "./dist/runtime/development-definitions.browser.d.ts",
      development,
      ...targets("./dist"),
    };

    function manifestBody(conditions: Record<string, unknown>): string {
      return JSON.stringify({
        name: "hesperia",
        type: "module",
        scripts: { build: "bunx --bun --no-install tsc -p tsconfig.build.json" },
        imports: { [request]: conditions },
      });
    }

    await put(repo, projector, projectorBody);
    await put(
      repo,
      "package.json",
      JSON.stringify({ scripts: { build: "bun run scripts/build-packages.ts" } }),
    );
    await put(repo, manifest, manifestBody(expected));
    await put(
      repo,
      `${packageRoot}/tsconfig.build.json`,
      JSON.stringify({
        compilerOptions: {
          noEmit: false,
          declaration: true,
          module: "ESNext",
          rootDir: "./src",
          outDir: "./dist",
        },
        include: ["src/**/*.ts"],
        exclude: [],
      }),
    );
    await put(repo, issuer, `export { load } from "${request}";`);
    await put(repo, browser, browserBody);
    await put(repo, native, nativeBody);
    const base = commit(repo);

    await put(repo, native, nativeBody.replace("Native", "Native definitions"));
    const positive = readSourceImpact({ repoPath: repo, base, head: commit(repo) });

    expect(
      positive.headGraph.edges
        .filter(({ consumer }) => consumer === issuer)
        .map(({ dependency }) => dependency)
        .sort(),
    ).toEqual([browser, native]);
    expect(positive.headGraph.opaqueConsumers.has(browser)).toBe(true);
    expect(positive.headGraph.opaqueConsumers.has(native)).toBe(false);
    expect(positive.headGraph.incompleteDependencies.some(({ path }) => path === issuer)).toBe(
      false,
    );

    const refusals = [
      [
        manifest,
        manifestBody({ ...expected, development: { default: fallback, ...namedDevelopment } }),
      ],
      [
        manifest,
        manifestBody({ ...expected, development: { ...development, browser: development.node } }),
      ],
      [`${packageRoot}/src/runtime/package.json`, "{}"],
      [issuer, 'export { load } from "#unreviewed-definitions";'],
      [projector, `${projectorBody}\n// unreviewed projector bytes\n`],
    ] as const;

    for (const [path, contents] of refusals) {
      const original =
        path === `${packageRoot}/src/runtime/package.json`
          ? undefined
          : await readFile(join(repo, path), "utf8");

      await put(repo, path, contents);
      const head = commit(repo);
      const refused = readSourceImpact({ repoPath: repo, base, head });

      expect(refused.headGraph.edges.some(({ consumer }) => consumer === issuer)).toBe(false);
      expect(refused.headGraph.incompleteDependencies).toContainEqual(
        expect.objectContaining({ path: issuer, kind: "invalid" }),
      );

      if (path === issuer) {
        const selected = selectVerification({ repoPath: repo, base, head });

        expect(selected.full).toBe(true);
        expect(selected.fallbackReasons).toContain(
          `invalid source dependency graph at ${issuer}: workspace head: private import "#unreviewed-definitions" from ${issuer} has no reviewed development definitions owners`,
        );
      }

      if (original === undefined) await rm(join(repo, path));
      else await put(repo, path, original);
    }
  });
});

test.each(["missing target", "ambiguous target", "duplicate owner", "fallback array"] as const)(
  "unsafe workspace exports stay full: %s",
  async (scenario) => {
    await withRepo(async (repo) => {
      const changed = "packages/hesperia/src/scheduling.ts";
      const node = "packages/hesperia/src/scheduling/node.ts";
      const targets = {
        types: "./dist/scheduling.d.ts",
        node: "./dist/scheduling/node.js",
        default: "./dist/scheduling.js",
      };

      await put(
        repo,
        "packages/hesperia/package.json",
        JSON.stringify({
          name: "hesperia",
          exports: {
            "./scheduling": scenario === "fallback array" ? Object.values(targets) : targets,
          },
        }),
      );
      await put(repo, changed, "export const value = 1;");
      if (scenario !== "missing target") await put(repo, node, "export const value = 1;");

      if (scenario === "ambiguous target")
        await put(repo, "packages/hesperia/src/scheduling.tsx", "export const value = 1;");

      if (scenario === "duplicate owner")
        await put(repo, "packages/duplicate/package.json", JSON.stringify({ name: "hesperia" }));

      await put(
        repo,
        "tests/tooling/scheduling.test.ts",
        'import { value } from "hesperia/scheduling"; export { value };',
      );
      const base = commit(repo);

      await put(repo, changed, "export const value = 2;");
      const result = selectVerification({ repoPath: repo, base, head: commit(repo) });

      expect(result.full).toBe(true);
      expect(
        result.fallbackReasons.some((reason) =>
          reason.includes('local import "hesperia/scheduling"'),
        ),
      ).toBe(true);
    });
  },
);

test("single-source workspace exports retain legacy selection", async () => {
  await withRepo(async (repo) => {
    const changed = "packages/hesperia/src/single.ts";

    await put(
      repo,
      "packages/hesperia/package.json",
      JSON.stringify({
        name: "hesperia",
        exports: {
          "./single": "./dist/single.js",
          "./conditional-single": {
            types: "./dist/single.d.ts",
            default: "./dist/single.js",
          },
        },
      }),
    );
    await put(repo, changed, "export const value = 1;");
    await put(
      repo,
      "tests/tooling/single.test.ts",
      'import "hesperia/single"; import "hesperia/conditional-single";',
    );
    const base = commit(repo);

    await put(repo, changed, "export const value = 2;");
    const result = selectVerification({ repoPath: repo, base, head: commit(repo) });

    expect(result.full, JSON.stringify(result.fallbackReasons)).toBe(false);
    expect(result.roots).toContain("tooling");
  });
});

test("owned application fixtures include cross-root opaque readers and local configuration", async () => {
  await withRepo(async (repo) => {
    const path = "tests/tooling/fixtures/applications/example/tsconfig.json";

    await put(repo, path, '{"compilerOptions":{}}');
    await put(
      repo,
      "tests/tooling/fixture-reader.ts",
      'import { readFile } from "node:fs/promises"; export const read = (path: string) => readFile(path);',
    );
    await put(
      repo,
      "tests/routing/fixture.test.ts",
      'import { read } from "../tooling/fixture-reader.ts"; export { read };',
    );
    const base = commit(repo);

    await put(repo, path, '{"compilerOptions":{"strict":true}}');
    const result = selectVerification({ repoPath: repo, base, head: commit(repo) });

    expect(result.full).toBe(false);
    expect(result.roots).toStrictEqual(["tooling", "routing"]);
    expect(
      result.reasons.some((reason) =>
        reason.includes("opaque consumer tests/tooling/fixture-reader.ts"),
      ),
    ).toBe(true);
  });
});

test("distributed documentation selects package consumers without coverage", async () => {
  await withRepo(async (repo) => {
    const path = "packages/tooling/docs/project-configuration.md";

    await put(repo, path, "Before");
    const base = commit(repo);

    await put(repo, path, "After");
    const result = selectVerification({ repoPath: repo, base, head: commit(repo) });

    expect(result.full).toBe(false);
    expect(result.roots).toStrictEqual([]);
    expect(result.package).toBe(true);
    expect([result.browser, result.vscode, result.golden]).toStrictEqual([false, false, false]);
  });
});

test("an unchanged unconstrained loader remains selected without a reverse edge", async () => {
  await withRepo(async (repo) => {
    const path = "packages/hesperia/src/data/feed.ts";

    await put(repo, path, "export const value = 1;");
    await put(
      repo,
      "tests/tooling/loader.test.ts",
      "export const load = (name: string) => import(name);",
    );
    const base = commit(repo);

    await put(repo, path, "export const value = 2;");
    const result = selectVerification({ repoPath: repo, base, head: commit(repo) });

    expect(result.full).toBe(false);
    expect(result.roots).toContain("tooling");
    expect(result.roots).toContain("data");
    expect(result.roots).not.toContain("hosting");
  });
});

test("unchanged staged fixture inputs retain their compiler consumers on production edits", async () => {
  await withRepo(async (repo) => {
    const path = "packages/hesperia/src/data/feed.ts";

    await put(repo, path, "export const value = 1;");
    await put(
      repo,
      "tests/tooling/fixtures/applications/staged/app.tsx",
      'export { generated } from "./created-by-test.ts";',
    );
    const base = commit(repo);

    await put(repo, path, "export const value = 2;");
    const result = selectVerification({ repoPath: repo, base, head: commit(repo) });

    expect(result.full).toBe(false);
    expect(result.roots).toStrictEqual(["data", "tooling"]);
  });
});

test("removed imports and deleted sources retain their base-side test consumers", async () => {
  await withRepo(async (repo) => {
    const path = "packages/hesperia/src/runtime/removed.ts";

    await put(repo, path, "export const value = 1;");
    await put(
      repo,
      "tests/tooling/removed.test.ts",
      'export { value } from "../../packages/hesperia/src/runtime/removed.ts";',
    );
    const base = commit(repo);

    await rm(join(repo, path));
    await put(repo, "tests/tooling/removed.test.ts", "export const value = 2;");
    const result = selectVerification({ repoPath: repo, base, head: commit(repo) });

    expect(result.full).toBe(false);
    expect(result.roots).toStrictEqual(["runtime", "tooling"]);
    expect(
      result.reasons.some((reason) =>
        reason.includes("removed.ts -> tests/tooling/removed.test.ts"),
      ),
    ).toBe(true);
  });
});

test("new unimported source files retain their subsystem owner", async () => {
  await withRepo(async (repo) => {
    await put(repo, "README.md", "Fixture");
    const base = commit(repo);

    await put(repo, "packages/hesperia/src/runtime/new.ts", "export const value = 1;");
    const result = selectVerification({ repoPath: repo, base, head: commit(repo) });

    expect(result.full).toBe(false);
    expect(result.roots).toStrictEqual(["runtime"]);
    expect(result.browser && result.package && result.vscode).toBe(true);
  });
});

test.each([
  "tests/tooling/fixtures/drivers/globals.d.mts",
  "tests/tooling/fixtures/drivers/tsconfig.json",
  "tests/tooling/shared-helper.ts",
  "package.json",
  "bun.lock",
  "tsconfig.json",
  "docs/ci.md",
  "tests/README.md",
  "unknown/input.bin",
  "tests/native/channel-native.mts",
  "tests/native/channel.native.integration.test.ts",
  "tests/native/neighbor.integration.test.ts",
  "packages/not-a-workspace-package/docs/guide.md",
])("shared support, policy and unknown changes stay full: %s", async (path) => {
  await withRepo(async (repo) => {
    await put(repo, path, path.endsWith(".json") ? "{}" : "before");
    const base = commit(repo);

    await put(repo, path, path.endsWith(".json") ? '{"changed":true}' : "after");
    const result = selectVerification({ repoPath: repo, base, head: commit(repo) });

    expect(result.full).toBe(true);
    expect(result.roots).toHaveLength(8);
    expect(result.fallbackReasons.length).toBeGreaterThan(0);
  });
});

test.each(["tests/native/channel-native.mts", "tests/native/channel.native.integration.test.ts"])(
  "selects the package gate for the opaque native owner %s",
  async (path) => {
    await withRepo(async (repo) => {
      const unrelated = "tests/tooling/selection-fixture.test.ts";
      const before = "export const fixture = 1;";
      const after = "export const fixture = 2;";
      const loader = "export const load = (name: string) => import(name);";

      await put(repo, unrelated, before);

      const baseline = commit(repo);

      await put(repo, unrelated, after);

      const independent = selectVerification({
        repoPath: repo,
        base: baseline,
        head: commit(repo),
      });

      expect(independent.full).toBe(false);
      expect(independent.package).toBe(false);
      expect(independent.roots).toEqual(["tooling"]);
      expect(independent.changedPaths.map((item) => item.path)).toEqual([unrelated]);
      expect(independent.reasons).toEqual([`dependent ${unrelated}`, `owner of ${unrelated}`]);

      await put(repo, unrelated, before);
      await put(repo, path, loader);

      const ownedBase = commit(repo);

      await put(repo, unrelated, after);

      const ownedHead = commit(repo);
      const owned = selectVerification({ repoPath: repo, base: ownedBase, head: ownedHead });

      expect(owned.full).toBe(false);
      expect(owned.package).toBe(true);
      expect(owned.roots).toEqual(independent.roots);
      expect(owned.changedPaths).toEqual(independent.changedPaths);
      expect(owned.reasons).toEqual(
        [...independent.reasons, `opaque consumer ${path} can read changed tracked inputs`].sort(),
      );

      await put(repo, path, `${loader}\nexport const changed = true;`);

      const direct = selectVerification({ repoPath: repo, base: ownedHead, head: commit(repo) });

      expect(direct.changedPaths.map((item) => item.path)).toEqual([path]);
      expect(direct.full).toBe(true);
      expect(direct.fallbackReasons).toContain(
        `shared support, configuration, or unknown impact changed: ${path}`,
      );
    });
  },
);

test("unowned opaque consumers fail closed rather than dropping possible dependencies", async () => {
  await withRepo(async (repo) => {
    const path = "packages/hesperia/src/data/feed.ts";

    await put(repo, path, "export const value = 1;");
    await put(repo, "unmapped/loader.ts", "export const load = (name: string) => import(name);");
    const base = commit(repo);

    await put(repo, path, "export const value = 2;");
    const result = selectVerification({ repoPath: repo, base, head: commit(repo) });

    expect(result.full).toBe(true);
    expect(result.fallbackReasons).toContain(
      "opaque consumer has no verified test owner: unmapped/loader.ts",
    );
  });
});

test.each(['export { value } from "./missing.ts";', "export const = ;"])(
  "invalid dependency graphs stay full: %s",
  async (source) => {
    await withRepo(async (repo) => {
      const path = "packages/hesperia/src/data/feed.ts";

      await put(repo, path, "export const value = 1;");
      await put(repo, "tests/tooling/invalid.test.ts", source);
      const base = commit(repo);

      await put(repo, path, "export const value = 2;");
      const result = selectVerification({ repoPath: repo, base, head: commit(repo) });

      expect(result.full).toBe(true);
      expect(
        result.fallbackReasons.some((reason) =>
          reason.startsWith("invalid source dependency graph"),
        ),
      ).toBe(true);
    });
  },
);

test.each([
  "tests/tooling/fixtures/unowned/broken.ts",
  "tests/browser/fixtures/broken.fixture.mts",
])("unowned or executable fixture errors stay full: %s", async (fixture) => {
  await withRepo(async (repo) => {
    const path = "packages/hesperia/src/data/feed.ts";

    await put(repo, path, "export const value = 1;");
    await put(repo, fixture, 'export { value } from "./missing.ts";');
    const base = commit(repo);

    await put(repo, path, "export const value = 2;");
    const result = selectVerification({ repoPath: repo, base, head: commit(repo) });

    expect(result.full).toBe(true);
    expect(
      result.fallbackReasons.some((reason) => reason.startsWith("invalid source dependency graph")),
    ).toBe(true);
  });
});

test("explicit full, empty comparisons, dirty workspaces and invalid revisions stay full", async () => {
  await withRepo(async (repo) => {
    await put(repo, "README.md", "Fixture");
    const base = commit(repo);

    await put(repo, "README.md", "Changed");
    const head = commit(repo);

    expect(selectVerification({ repoPath: repo, base, head, full: true }).full).toBe(true);
    expect(selectVerification({ repoPath: repo, base: head, head }).full).toBe(true);
    expect(selectVerification({ repoPath: repo, base: "missing-revision", head }).full).toBe(true);
    await put(repo, "untracked.ts", "export const value = 1;");
    expect(selectVerification({ repoPath: repo, base, head }).full).toBe(true);
  });
});

// Each ordinary root has a tracked reader whose file or process inputs can escape static imports.
const opaqueReaders = {
  compiler: "capability-analysis.test.ts",
  runtime: "client-api.test.ts",
  data: "channel-types.test.ts",
  tooling: "analyze-project.test.ts",
  routing: "scanner.test.ts",
  editor: "config-refresh.test.ts",
  hosting: "read-build.test.ts",
  ci: "browser-css-startup.test.ts",
} as const;

test("the CLI publishes the same selected scope consumed by the workflow", async () => {
  await withRepo(async (repo) => {
    const path = "packages/tooling/docs/project-configuration.md";

    await put(repo, path, "Before");
    const base = commit(repo);

    await put(repo, path, "After");
    const head = commit(repo);
    const output = join(tmpdir(), `hesperia-verification-output-${crypto.randomUUID()}`);
    const cli = resolve(import.meta.dir, "../../scripts/ci/select-verification.ts");

    try {
      const result = Bun.spawnSync([process.execPath, cli, "--base", base, "--head", head], {
        cwd: repo,
        env: { ...process.env, GITHUB_OUTPUT: output },
        stdout: "pipe",
        stderr: "pipe",
      });

      expect(result.exitCode).toBe(0);
      const selection = JSON.parse(new TextDecoder().decode(result.stdout));

      expect(selection.full).toBe(false);
      expect(selection.package).toBe(true);
      const outputs = Object.fromEntries(
        (await readFile(output, "utf8"))
          .trim()
          .split("\n")
          .map((line) => line.split("=")),
      );

      expect(outputs.full).toBe("false");
      expect(outputs.all_count).toBe("1");
      expect(outputs.package).toBe("true");
      expect(outputs.batches).toBe("[]");
      expect(outputs.scope_complete).toBe("true");

      for (const root of Object.keys(opaqueReaders)) expect(outputs[root]).toBe("false");

      const workflow = Bun.YAML.parse(
        await readFile(resolve(import.meta.dir, "../../.github/workflows/verify.yml"), "utf8"),
      ) as { jobs: { checks: { steps: { name?: string; env?: Record<string, string> }[] } } };
      const scope = workflow.jobs.checks.steps.find(
        (step) => step.name === "Resolve verification scope",
      )!.env!;
      const evaluate = (expression: string) =>
        new Function(
          "inputs",
          "steps",
          `return (${expression.slice(4, -3).replaceAll(" != ", " !== ").replaceAll(" == ", " === ")});`,
        )({ full: false }, { paths: { outcome: "success", outputs } });

      expect(evaluate(scope.FULL!)).toBe(false);
      expect(evaluate(scope.PACKAGE!)).toBe(true);
      expect(evaluate(scope.TOOLING!)).toBe(false);
    } finally {
      await rm(output, { force: true });
    }
  });
});

describe.serial("complete repository selection", () => {
  let repo: string;
  let base: string;

  beforeAll(async () => {
    const workspace = resolve(import.meta.dir, "../..");

    repo = await mkdtemp(join(tmpdir(), "hesperia-verification-selection-"));
    base = git(workspace, "rev-parse", "HEAD");
    git(repo, "clone", "--quiet", "--shared", "--no-checkout", workspace, ".");
  });

  afterAll(async () => {
    if (repo) await rm(repo, { recursive: true, force: true });
  });

  for (const entry of [
    { path: "packages/tooling/src/style-topology.ts", root: "tooling", package: true },
    {
      path: "tests/tooling/fixtures/applications/type-only-css/app.tsx",
      root: "tooling",
      package: true,
    },
    { path: "packages/tooling/docs/project-configuration.md", root: undefined, package: true },
  ] as const) {
    test.serial(`the complete repository selects a partial scope for ${entry.path}`, () => {
      git(repo, "checkout", "--quiet", "--detach", base);
      const path = join(repo, entry.path);
      const source = readFileSync(path, "utf8");

      writeFileSync(
        path,
        `${source}\n${entry.path.endsWith(".md") ? "Selection fixture." : "// selection fixture"}\n`,
      );
      const result = selectVerification({ repoPath: repo, base, head: commit(repo) });

      console.info(
        JSON.stringify({
          canary: entry.path,
          full: result.full,
          roots: result.roots,
          browser: result.browser,
          package: result.package,
          vscode: result.vscode,
          golden: result.golden,
          fallbackReasons: result.fallbackReasons,
        }),
      );

      expect(result.changedPaths).toStrictEqual([{ path: entry.path, status: "M" }]);
      expect(result.full, JSON.stringify(result.fallbackReasons, null, 2)).toBe(false);
      expect(result.fallbackReasons).toStrictEqual([]);
      expect(result.reasons).toContain(`owner of ${entry.path}`);

      // A partial plan can legitimately include every root when each has an opaque reader.
      expect<readonly string[]>(result.roots).toStrictEqual(Object.keys(opaqueReaders));

      for (const [root, reader] of Object.entries(opaqueReaders)) {
        expect(result.reasons).toContain(
          `opaque consumer tests/${root}/${reader} can read changed tracked inputs`,
        );
      }

      if (entry.root) expect(result.roots).toContain(entry.root);
      if (entry.package) expect(result.package).toBe(true);

      if (entry.path === "tests/tooling/fixtures/applications/type-only-css/app.tsx") {
        for (const path of [
          "tests/native/channel-native.mts",
          "tests/native/channel.native.integration.test.ts",
        ]) {
          expect(result.reasons).toContain(
            `opaque consumer ${path} can read changed tracked inputs`,
          );
        }
      }
    });
  }
});
