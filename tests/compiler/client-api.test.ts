import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";

import { mount, type Component } from "hesperia";
import { compile } from "../../packages/compiler/src/index.ts";
import { registerProjectPolicy } from "../../packages/hesperia/src/runtime/project-policy.ts";

const clientApiFixtures = join(import.meta.dir, "fixtures/applications/client-api");

async function importGenerated<T extends object>(code: string): Promise<T> {
  const directory = resolve(import.meta.dir, "../../.hesperia");

  await mkdir(directory, { recursive: true });

  const filename = join(directory, `client-api-metadata-${randomUUID()}.mjs`);

  await writeFile(filename, code);

  try {
    return await import(pathToFileURL(filename).href);
  } finally {
    await unlink(filename);
  }
}

test("direct imported API values remain module imports and bind to each component owner", async () => {
  const result = await compile(
    await readFile(join(clientApiFixtures, "imported-api.tsx"), "utf8"),
    { filename: "imported-api.tsx" },
  );

  expect(result.diagnostics).toStrictEqual([]);

  expect(result.code).toContain('import api, { helper as named } from "./api";');

  expect(result.code).toContain('import * as tools from "./tools";');

  expect(result.code).toContain("_$.bindImported(owner, api)");

  expect(result.code).toContain("_$.bindImported(owner, named)");

  expect(result.code).toContain('_$.bindImported(owner, tools, "namespace")');
});

test("navigation imports lower by symbol identity across direct, namespace, and const aliases", async () => {
  const result = await compile(
    await readFile(join(clientApiFixtures, "navigation-api.tsx"), "utf8"),
    { filename: "navigation-api.tsx" },
  );

  expect(result.diagnostics).toStrictEqual([]);

  expect(result.code).toContain('from "hesperia/navigation"');

  expect(result.code.match(/registerDeparture\(owner/g)?.length).toBe(8);

  expect(result.code.match(/bindImported\(owner, navigation\)/g)?.length).toBe(1);

  expect(result.code).toContain("mutableGuard(() => {\n\t\treturn true;\n\t});");

  expect(result.code).toContain("beforeLeave(() => {});");
});

test("captured navigation marker values bind the owner and preserve reassignment", async () => {
  const result = await compile(
    await readFile(join(clientApiFixtures, "navigation-marker-value.tsx"), "utf8"),
    { filename: "navigation-marker-value.tsx" },
  );

  expect(result.diagnostics).toStrictEqual([]);

  const registrations: { readonly owner: object; readonly check: () => boolean }[] = [];

  const owner = {};

  const runtime = {
    registerProjectPolicy,
    defineComponent(factory: (owner: object) => unknown) {
      return () => factory(owner);
    },

    element() {
      return null;
    },

    registerDeparture(registeredOwner: object, check: () => boolean) {
      registrations.push({ owner: registeredOwner, check });
    },
  };

  const executable = result.code
    .replace(/^import[^\r\n]*;[ \t]*\r?\n/gm, "")
    .replace(/^export\s+/gm, "");

  const load = new Function(
    "_$",
    "beforeLeave",
    "Navigation",
    executable + "\nreturn { App, reassignedChecks };",
  ) as (
    runtimeAdapter: typeof runtime,
    marker: (check: () => boolean) => void,
    navigation: { readonly beforeLeave: (check: () => boolean) => void },
  ) => {
    readonly App: () => unknown;
    readonly reassignedChecks: (() => boolean)[];
  };

  const module = load(
    runtime,
    () => {
      throw new Error("The uncompiled beforeLeave marker escaped into generated code");
    },
    {
      beforeLeave: () => {
        throw new Error("The uncompiled namespace marker escaped into generated code");
      },
    },
  );

  module.App();

  expect(registrations).toHaveLength(2);

  expect(registrations[0]?.owner).toBe(owner);

  expect(registrations[0]?.check()).toBe(true);

  expect(registrations[1]?.owner).toBe(owner);

  expect(registrations[1]?.check()).toBe(false);

  expect(module.reassignedChecks).toHaveLength(1);

  expect(module.reassignedChecks[0]?.()).toBe(false);
});

test("deprecated navigation authoring fails with migration diagnostics", async () => {
  const result = await compile(
    `import client from "hesperia/client";
import { beforeLeave } from "hesperia/routing";
export function App() {
  client.navigation.beforeLeave(() => true);
  beforeLeave(() => true);
  return <button>finish</button>;
}`,
    { filename: "old-navigation-api.tsx" },
  );

  expect(result.code).toBe("");

  expect(result.diagnostics.map((item) => item.code)).toEqual(
    expect.arrayContaining(["HES-NAVIGATION-CLIENT-MEMBER", "HES-NAVIGATION-IMPORT"]),
  );
});

test("metadata direct, namespace, and alias calls retain real source and effect continuations", async () => {
  const source = await readFile(join(clientApiFixtures, "metadata.tsx"), "utf8");
  const filename = "client-api-metadata.tsx";
  const renderIdentity = "client-api-metadata-resume";
  const csrResult = await compile(source, { filename });
  const serverResult = await compile(source, {
    filename,
    renderTarget: "server",
    renderIdentity,
  });
  const resumeResult = await compile(source, {
    filename,
    renderTarget: "resume",
    renderIdentity,
  });

  expect(csrResult.diagnostics).toStrictEqual([]);
  expect(serverResult.diagnostics).toStrictEqual([]);
  expect(resumeResult.diagnostics).toStrictEqual([]);

  const plan = serverResult.renderPlan;

  if (!plan) throw new Error("The server compile omitted its source-derived render plan");

  const appPlan = plan.components.find((item) => item.name === "App");

  expect(appPlan?.behavior).toBe(true);
  expect(
    appPlan?.continuations.filter((continuation) => continuation.kind === "effect"),
  ).toHaveLength(1);

  const descriptorsName = resumeResult.resumeExports?.descriptors;

  if (!descriptorsName) throw new Error("The resume compile omitted its descriptors export");

  let csrApplication: ReturnType<typeof mount> | undefined;
  let csrWindow: Window | undefined;
  let primaryError: unknown;
  let hasPrimaryError = false;

  try {
    const csrModule = await importGenerated<{
      readonly App: Component<{
        readonly includeConditionalMetadata: boolean;
        readonly alternateRender: boolean;
      }>;
      componentRuns: number;
      metadataComputations: number[];
      metadataArgumentEvents: string[];
      effectValues: number[];
    }>(csrResult.code);

    csrWindow = new Window();
    csrApplication = mount(csrWindow.document.body as unknown as Element, csrModule.App, {
      includeConditionalMetadata: false,
      alternateRender: false,
    });

    await csrApplication.settled();

    expect(csrModule.componentRuns).toBe(1);
    expect(csrModule.metadataComputations).toStrictEqual([3, 4]);
    expect(csrModule.metadataArgumentEvents).toStrictEqual([
      "producer",
      "spread-extra",
      "trailing",
    ]);
    expect(csrModule.effectValues).toStrictEqual([3]);
    expect(csrWindow.document.title).toBe("count 3");
    expect(
      csrWindow.document.head.querySelector('meta[name="description"]')?.getAttribute("content"),
    ).toBe("namespace");
    expect(csrWindow.document.head.querySelector('link[rel="help"]')?.getAttribute("href")).toBe(
      "/help",
    );
    expect(csrWindow.document.head.querySelector('meta[name="robots"]')).toBeNull();

    await csrApplication.dispose();
    csrApplication = undefined;
    csrApplication = mount(csrWindow.document.body as unknown as Element, csrModule.App, {
      includeConditionalMetadata: true,
      alternateRender: false,
    });

    await csrApplication.settled();

    expect(csrModule.componentRuns).toBe(2);
    expect(csrModule.metadataComputations).toStrictEqual([3, 4, 3, 4, 99]);
    expect(csrModule.metadataArgumentEvents).toStrictEqual([
      "producer",
      "spread-extra",
      "trailing",
      "producer",
      "spread-extra",
      "trailing",
    ]);
    expect(csrModule.effectValues).toStrictEqual([3, 3]);
    expect(
      csrWindow.document.head.querySelector('meta[name="robots"]')?.getAttribute("content"),
    ).toBe("conditional");

    await csrApplication.dispose();
    csrApplication = undefined;
    csrWindow.close();
    csrWindow = undefined;
  } catch (error) {
    primaryError = error;
    hasPrimaryError = true;
  }

  const cleanupErrors: unknown[] = [];

  if (csrApplication) {
    try {
      await csrApplication.dispose();
    } catch (error) {
      cleanupErrors.push(error);
    }
  }

  if (csrWindow) {
    try {
      csrWindow.close();
    } catch (error) {
      cleanupErrors.push(error);
    }
  }

  if (hasPrimaryError) {
    if (cleanupErrors.length)
      throw new AggregateError(
        [primaryError, ...cleanupErrors],
        "Test failed and cleanup also failed",
        { cause: primaryError },
      );

    throw primaryError;
  }

  if (cleanupErrors.length) throw new AggregateError(cleanupErrors, "Test cleanup failed");
});
