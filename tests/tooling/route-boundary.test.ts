import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join, posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createBunHostServer } from "../../packages/hosting/src/adapters/bun.ts";
import {
  createTargetedHost,
  readTargetedBuild,
  type CapturedServerBuild,
} from "../../packages/hosting/src/index.ts";
import type { DevelopmentSsrOutputGraphV1 } from "../../packages/hosting/src/development-ssr-capture.ts";
import {
  sourceMetadataFilename,
  type BrowserRouteGuardCaptureV1,
} from "../../packages/hosting/src/native-closure-output.ts";
import type { NativeFinalServerClosureV2 } from "../../packages/hosting/src/native-closure-record-data.ts";
import { readCanonicalClosureEvidence } from "../../packages/hosting/src/native-closure-projection.ts";
import { prepareBuild, ProjectError, writeBuild } from "../../packages/tooling/src/project.ts";
import { sourceKey } from "../../packages/tooling/src/utils.ts";
import { captureRejection } from "./capture-rejection.ts";
import { linkFrameworkPackages, unlinkFrameworkPackages } from "./fixture-dependencies.ts";

async function projectRoot(): Promise<string> {
  const parent = resolve(import.meta.dir, "../../.hesperia");

  await mkdir(parent, { recursive: true });

  const root = await mkdtemp(join(parent, "route-boundary-"));

  await mkdir(join(root, "src/routes"), { recursive: true });
  return root;
}

async function project(main: string): Promise<string> {
  const root = await projectRoot();

  await writeFile(
    join(root, "src/routes/+route.ts"),
    `
    import { route } from "hesperia/routing";
    console.log("server-route-side-effect");
    const guard = () => true;
    export default route({ guard, load: () => "server-loader-marker" });
  `,
  );

  await writeFile(
    join(root, "app.tsx"),
    `${main}
export default function App() { return <html><head></head><body></body></html>; }`,
  );

  return root;
}

async function writeBrowserStaticTarget(root: string): Promise<void> {
  await writeFile(
    join(root, "hesperia.config.json"),
    JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
  );
}

const serverRouteMarker = "SERVER_ROUTE_ONLY";

async function writeBrowserStaticPage(root: string, page: string, guard: string): Promise<void> {
  await writeBrowserStaticTarget(root);
  await writeFile(
    join(root, "app.tsx"),
    `export default function App(props: { children: () => unknown }) {
  return <html><head></head><body>{props.children()}</body></html>;
}`,
  );
  await writeFile(join(root, "src/routes/+page.tsx"), page);
  await writeFile(
    join(root, "src/routes/+route.ts"),
    `import { redirect, route } from "hesperia/routing";
console.log(${JSON.stringify(serverRouteMarker)});
const guard = ${guard};
export default route({
  guard,
  render: {
    clientRender: "required",
    ssr: "forbidden",
    stream: "forbidden",
    ssg: "forbidden",
    hydration: "forbidden",
  },
});
`,
  );
}

test("browser development builds reject value imports of server-only route declarations", async () => {
  const root = await project('import route from "./src/routes/+route.ts"; console.log(route);');

  try {
    expect(await captureRejection(prepareBuild(root, true))).toMatchObject({
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "HES-ROUTE-SERVER",
          filename: join(root, "src/routes/+route.ts"),
        }),
      ]),
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("browser development artifacts exclude server code reached by type-only route references", async () => {
  const root = await project(`
    import type definition from "./src/routes/+route.ts";
    type Configuration = typeof definition;
    const field: keyof Configuration = "guard";
    document.body.setAttribute("data-field", field);
  `);

  try {
    const result = await prepareBuild(root, true);

    expect(result.diagnostics).toStrictEqual([]);

    const scripts = await Promise.all(
      [...result.files]
        .filter(([filename]) => filename.endsWith(".js"))
        .map(([, blob]) => blob.text()),
    );

    expect(scripts).not.toHaveLength(0);

    expect(scripts.join("\n")).not.toContain("server-loader-marker");

    expect(scripts.join("\n")).not.toContain("server-route-side-effect");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("browser development builds preserve isolated route guards and authored maps", async () => {
  const root = await project("document.body.setAttribute('data-app', 'app');");

  try {
    await writeFile(
      join(root, "src/routes/+route.ts"),
      `import { redirect, route } from "hesperia/routing";
const serverMarker = "SERVER_ROUTE_LOAD";
const guard = () => redirect("/login");
export default route({ guard, load: () => serverMarker });
`,
    );

    const built = await prepareBuild(root, true);

    expect(built.diagnostics).toStrictEqual([]);

    const record = JSON.parse(await built.files.get("/hesperia-build.json")!.text());
    const outputUrl = record.routeGuards["src/routes/+route.ts"] as string;

    expect(outputUrl).toMatch(/^\/assets\/routes\/guard-.*\.js$/);

    const guardCode = await built.files.get(outputUrl)!.text();
    const guardMap = JSON.parse(await built.files.get(`${outputUrl}.map`)!.text());

    expect(guardCode).toContain(`//# sourceMappingURL=${outputUrl.split("/").at(-1)}.map`);

    expect(guardCode).not.toContain("SERVER_ROUTE_LOAD");

    expect(JSON.stringify(guardMap)).not.toContain("SERVER_ROUTE_LOAD");

    expect(guardMap.sourcesContent).toBeUndefined();

    const browserCode = (
      await Promise.all(
        [...built.files].filter(([path]) => path.endsWith(".js")).map(([, blob]) => blob.text()),
      )
    ).join("\n");

    expect(browserCode).toContain('import("./routes/guard-');

    expect(browserCode).not.toContain('import("/assets/routes/guard-');

    const encoded = Buffer.from(guardCode).toString("base64");
    const module = await import(`data:text/javascript;base64,${encoded}`);

    expect(module.default()).toStrictEqual({ redirect: "/login" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("type-only route references do not include server code in browser artifacts", async () => {
  const root = await projectRoot();

  try {
    await writeBrowserStaticPage(
      root,
      `import type definition from "./+route.ts";
type Configuration = typeof definition;
export default function Page() {
  const field: keyof Configuration = "guard";
  return <main data-field={field}>Type-only reference</main>;
}
`,
      "() => true",
    );
    const result = await prepareBuild(root);

    expect(result.diagnostics).toStrictEqual([]);
    expect(result.control.kind).toBe("browser");
    expect(result.control.productionTarget.descriptorIdentity).toBe(
      "hesperia.target/browser-static/1",
    );

    const scripts = await Promise.all(
      [...result.files]
        .filter(([filename]) => filename.endsWith(".js"))
        .map(([, blob]) => blob.text()),
    );

    expect(scripts).not.toHaveLength(0);

    const browserCode = scripts.join("\n");

    expect(browserCode).toContain("data-field");
    expect(browserCode).not.toContain(serverRouteMarker);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("prepareBuild publishes isolated route guards and authored maps", async () => {
  const root = await projectRoot();

  try {
    await writeBrowserStaticPage(
      root,
      "export default function Page() { return <main>Route guard</main>; }",
      '() => redirect("/login")',
    );

    const built = await prepareBuild(root);

    expect(built.diagnostics).toStrictEqual([]);
    expect(built.control.kind).toBe("browser");
    expect(built.control.productionTarget.descriptorIdentity).toBe(
      "hesperia.target/browser-static/1",
    );

    const record = JSON.parse(await built.files.get("/hesperia-build.json")!.text());
    const outputUrl = record.routeGuards["src/routes/+route.ts"] as string;

    expect(outputUrl).toMatch(/^\/assets\/routes\/guard-.*\.js$/);

    const guardCode = await built.files.get(outputUrl)!.text();
    const guardMap = JSON.parse(await built.files.get(`${outputUrl}.map`)!.text());

    expect(guardCode).toContain(`//# sourceMappingURL=${outputUrl.split("/").at(-1)}.map`);

    expect(guardCode).not.toContain(serverRouteMarker);

    expect(JSON.stringify(guardMap)).not.toContain(serverRouteMarker);

    expect(guardMap.sourcesContent).toBeUndefined();

    const browserCode = (
      await Promise.all(
        [...built.files].filter(([path]) => path.endsWith(".js")).map(([, blob]) => blob.text()),
      )
    ).join("\n");

    const relativeGuard = "./routes/" + posix.basename(outputUrl);

    expect(browserCode).toContain("import(" + JSON.stringify(relativeGuard) + ")");

    expect(browserCode).not.toContain('import("/assets/routes/guard-');

    expect(browserCode).not.toContain(serverRouteMarker);

    const encoded = Buffer.from(guardCode).toString("base64");
    const module = await import(`data:text/javascript;base64,${encoded}`);

    expect(module.default()).toStrictEqual({ redirect: "/login" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the emitted check command rejects an unreachable route guard before browser development emission", () =>
  checkUnreachableGuard("development"));

test("the emitted check command rejects an unreachable route guard before browser emission", () =>
  checkUnreachableGuard("production"));

async function checkUnreachableGuard(mode: "development" | "production") {
  const root = await project('document.body.setAttribute("data-app", "app");');

  try {
    await writeFile(
      join(root, "src/routes/+route.ts"),
      'import { route } from "hesperia/routing"; export default route({ guard: () => true });',
    );

    if (mode === "production") await writeBrowserStaticTarget(root);

    const child = Bun.spawn(
      [process.execPath, resolve(import.meta.dir, "../../packages/tooling/dist/cli.js"), "check"],
      { cwd: root, stdout: "pipe", stderr: "pipe" },
    );
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    expect(code).toBe(1);

    expect(stdout + stderr).toContain("HES-ROUTE-GUARD");

    expect(stdout + stderr).toContain("+route.ts");

    expect(await captureRejection(prepareBuild(root, mode === "development"))).toMatchObject({
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "HES-ROUTE-GUARD",
          filename: join(root, "src/routes/+route.ts"),
        }),
      ]),
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function withNativeProductionRouteBoundary(
  routeBody: string,
  shellSource: string,
  expectedLoaderValue: string,
  assertCapture: (capture: CapturedServerBuild, buildDirectory: string) => Promise<void>,
): Promise<void> {
  const root = await projectRoot();

  try {
    await linkFrameworkPackages(root, { hosting: true });

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "bun", profile: "hono" } }),
    );

    await writeFile(join(root, "app.tsx"), shellSource);

    await writeFile(
      join(root, "src/routes/shared.ts"),
      'export function formatLabel(value: string) { return "route-boundary-shared:" + value; }\n',
    );

    await writeFile(
      join(root, "src/routes/+page.tsx"),
      `import type { Page as HesperiaPage } from "hesperia";
import { formatLabel } from "./shared.ts";

export default function Page(props: HesperiaPage.Props) {
  const loaderValue: string = props.routeData["/"]();

  return <main data-shared-label={formatLabel("page")}><output id="route-boundary-loader">{loaderValue}</output></main>;
}
`,
    );

    await writeFile(
      join(root, "src/routes/+route.ts"),
      `import { formatLabel } from "./shared.ts";
${routeBody}
  render: {
    clientRender: "required",
    ssr: "required",
    stream: "forbidden",
    ssg: "forbidden",
    hydration: "required",
  },
});
`,
    );

    let output: string;

    {
      const prepared = await prepareBuild(root);

      expect(prepared.diagnostics).toStrictEqual([]);

      if (prepared.buildKind !== "production-server-v3" || prepared.control.kind !== "server")
        throw new Error("The explicit Bun/Hono target did not prepare a server build");

      output = await writeBuild(root, prepared);
    }

    const captured = await readTargetedBuild(output);

    if (
      !("deployment" in captured) ||
      captured.version !== 4 ||
      captured.control.kind !== "server" ||
      !("serverFiles" in captured.inventory)
    )
      throw new Error("The route-boundary fixture did not publish a V4 native server capture");

    expect(captured.control.productionTarget.descriptorIdentity).toBe("hesperia.target/bun-hono/1");
    expect(captured.inventory.hosting.routeLoadPrograms).toStrictEqual([
      { view: "page", routeId: "/", actionRouteIds: ["/"] },
    ]);
    expect(captured.inventory.hosting.serverPages).toMatchObject([
      {
        routeId: "/",
        projection: { producer: "ssr", delivery: "complete", activation: "hydrate" },
      },
    ]);

    const evidence = captured.inventory.serverFiles.get("closure-evidence.json");

    if (!evidence) throw new Error("The native route-boundary build has no closure evidence");

    const closure = readCanonicalClosureEvidence(
      new Uint8Array(await evidence.arrayBuffer()),
      "The native route-boundary closure evidence is not canonical",
    ) as {
      readonly targets: { readonly server: NativeFinalServerClosureV2 };
      readonly outputCapture?: {
        readonly browser?: { readonly outputGraph: readonly DevelopmentSsrOutputGraphV1[] };
      };
    };
    const issuer = join(root, ".hesperia/generated/__hesperia_native_owner_v1.mts");
    const owner = await realpath(join(root, "node_modules/hesperia/dist/runtime/native-owner.js"));
    const ownerDigest =
      "sha256-" + new Bun.CryptoHasher("sha256").update(await readFile(owner)).digest("hex");
    const graph = closure.targets.server.checked.resolverGraph;

    const edge = graph.edges.find(
      ({ observed, result }) =>
        resolve(root, observed.from) === issuer &&
        result.kind === "resolved" &&
        result.filename.replaceAll("\\", "/").endsWith("/native-owner.js"),
    );

    if (edge?.result.kind !== "resolved")
      throw new Error("The generated entry has no checked native-owner import: " + issuer);

    expect(edge.observed.specifier).toMatch(/^\.\.?\//u);
    expect(await realpath(resolve(dirname(issuer), edge.observed.specifier))).toBe(owner);
    expect(await realpath(resolve(root, edge.result.filename))).toBe(owner);
    expect(edge.result.digest).toBe(ownerDigest);

    await assertCapture(captured.inventory, output);

    const resumeAsset = captured.inventory.hosting.serverPages?.[0]?.resumeAsset;
    const resumeModule = resumeAsset && captured.inventory.files.get(resumeAsset);
    const browserGraph = closure.outputCapture?.browser?.outputGraph;

    if (!resumeAsset || !resumeModule || !browserGraph)
      throw new Error("The hydrated route has no captured resume module or browser graph");

    expect(browserGraph.some(({ path }) => path === resumeAsset)).toBe(true);

    const resumeInputSources = browserGraph.flatMap(({ inputs }) =>
      Object.entries(inputs)
        .filter(
          ([input, { bytesInOutput }]) =>
            bytesInOutput > 0 && input.startsWith("hesperia-server-virtual-resume-compiled:"),
        )
        .map(([input]) => {
          const filename = sourceMetadataFilename(input, "browser", "route-boundary resume input")
            .replaceAll("\\", "/")
            .replace(/^\/(?=[A-Za-z]:\/)/u, "");

          return sourceKey(resolve(root, filename));
        }),
    );

    expect(resumeInputSources).toContain(sourceKey(join(root, "src/routes/+page.tsx")));
    expect(resumeInputSources).toContain(sourceKey(join(root, "src/routes/shared.ts")));

    const resource = await createTargetedHost(captured);

    if (resource.kind !== "server") {
      await resource.close();
      throw new Error("The capture did not admit a server Host");
    }

    const listener = await createBunHostServer(resource, {
      hostname: "127.0.0.1",
      port: 0,
    });

    try {
      const requestURL = new URL("/", listener.server.url);
      const response = await fetch(requestURL, {
        redirect: "manual",
        headers: { accept: "text/html" },
        signal: AbortSignal.timeout(10_000),
      });
      const html = await response.text();

      expect(response.status).toBe(200);

      let outputCount = 0;
      let renderedValue = "";
      const resumeSources: (string | null)[] = [];

      await new HTMLRewriter()
        .on('script[type="module"][data-hesperia-resume-entry]', {
          element(element) {
            resumeSources.push(element.getAttribute("src"));
          },
        })
        .on("output#route-boundary-loader", {
          element() {
            outputCount += 1;
          },
          text(chunk) {
            renderedValue += chunk.text;
          },
        })
        .transform(new Response(html))
        .text();

      expect(outputCount).toBe(1);
      expect(renderedValue).toBe(expectedLoaderValue);
      expect(resumeSources).toHaveLength(1);

      const [resumeSource] = resumeSources;

      if (!resumeSource) throw new Error("The native document has no resume script source");

      const resumeURL = new URL(resumeSource, requestURL);

      expect(resumeURL.origin).toBe(requestURL.origin);
      expect(resumeURL.pathname.endsWith(resumeAsset)).toBe(true);

      const servedResume = await fetch(resumeURL, {
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });

      expect(servedResume.status).toBe(200);
      expect(await servedResume.text()).toBe(await resumeModule.text());
    } finally {
      await listener.close();
    }
  } finally {
    await unlinkFrameworkPackages(root);
    await rm(root, { recursive: true, force: true });
  }
}

test("native production browser artifacts exclude server code reached by type-only route references", async () => {
  await withNativeProductionRouteBoundary(
    `import { route } from "hesperia/routing";
console.log("server-route-side-effect");
const guard = () => true;
export default route({
  guard,
  load: () => formatLabel("server-loader-marker"),
  entries: async (): Promise<readonly { params: {}; search: {}; inputs: {} }[]> => {
    throw new Error("SSR must not enumerate entries");
  },`,
    `import type { Component, Rendered } from "hesperia";
import type definition from "./src/routes/+route.ts";
type Configuration = typeof definition;
const field: keyof Configuration = "guard";

export default function App(props: Component.Props<{ children: Rendered }>) {
  return <html><head></head><body data-field={field}>{props.children()}</body></html>;
}
`,
    "route-boundary-shared:server-loader-marker",
    async (capture) => {
      const scripts = await Promise.all(
        [...capture.files]
          .filter(([filename]) => /\.m?js$/u.test(filename))
          .map(([, file]) => file.text()),
      );

      expect(scripts).not.toHaveLength(0);

      const browserCode = scripts.join("\n");

      expect(browserCode).toContain("route-boundary-loader");
      expect(browserCode).toContain("route-boundary-shared:");
      expect(browserCode).not.toContain("server-loader-marker");
      expect(browserCode).not.toContain("server-route-side-effect");
      expect(browserCode).not.toContain("SSR must not enumerate entries");
    },
  );
}, 240_000);

test("native production publishes an isolated route guard and authored map", async () => {
  await withNativeProductionRouteBoundary(
    `import { redirect, route } from "hesperia/routing";
const serverMarker = "SERVER_ROUTE_LOAD";
const guard = () => redirect("/login");
export default route({
  guard,
  load: () => formatLabel(serverMarker),
  inputs: { locale: { query: "locale" } },`,
    `import type { Component, Rendered } from "hesperia";

export default function App(props: Component.Props<{ children: Rendered }>) {
  return <html><head></head><body data-app="app">{props.children()}</body></html>;
}
`,
    "route-boundary-shared:SERVER_ROUTE_LOAD",
    async (capture, buildDirectory) => {
      const evidence = capture.serverFiles.get("closure-evidence.json");

      if (!evidence) throw new Error("The published native build has no closure evidence");

      const closure = readCanonicalClosureEvidence(
        new Uint8Array(await evidence.arrayBuffer()),
        "The native route-boundary closure evidence is not canonical",
      ) as {
        readonly outputCapture?: {
          readonly browser?: {
            readonly bundle?: { readonly routeGuards?: readonly BrowserRouteGuardCaptureV1[] };
          };
        };
      } | null;
      const guards = closure?.outputCapture?.browser?.bundle?.routeGuards;
      const guard = guards?.[0];

      if (guards?.length !== 1 || !guard || guard.routeFilename !== "src/routes/+route.ts")
        throw new Error("The captured browser guard does not select the original root declaration");

      const outputUrl = guard.entryOutput;
      const entry = capture.files.get(outputUrl);
      const map = capture.files.get(guard.map.path);

      if (!entry || !map)
        throw new Error("The guard entry or its map is absent from browser assets");

      expect(outputUrl).toMatch(/^\/assets\/routes\/guard-.*\.js$/u);
      expect(guard.map.path).toBe(outputUrl + ".map");
      expect(guard.routeNodeIds).toStrictEqual(["/"]);

      const guardCode = await entry.text();
      const mapSource = await map.text();
      const guardMap = JSON.parse(mapSource);
      const mapReference = `//# sourceMappingURL=${posix.basename(guard.map.path)}`;

      expect(guardCode).toBe(`${guard.rawEntry}\n${mapReference}\n`);
      expect(mapSource).toBe(guard.map.source);
      expect(guardCode).not.toContain("SERVER_ROUTE_LOAD");
      expect(mapSource).not.toContain("SERVER_ROUTE_LOAD");
      expect(guardMap.sourcesContent).toBeUndefined();

      const browserCode = (
        await Promise.all(
          [...capture.files]
            .filter(([filename]) => /\.m?js$/u.test(filename))
            .map(([, file]) => file.text()),
        )
      ).join("\n");
      const relativeGuard = "./routes/" + posix.basename(outputUrl);

      expect(browserCode).toContain(`import(${JSON.stringify(relativeGuard)})`);
      expect(browserCode).not.toContain('import("/assets/routes/guard-');
      expect(browserCode).not.toContain("SERVER_ROUTE_LOAD");

      expect(new Bun.Transpiler({ loader: "js" }).scanImports(guardCode)).toStrictEqual([]);

      const record: { readonly assetDirectory?: unknown } = JSON.parse(
        await readFile(join(buildDirectory, "hesperia-build.json"), "utf8"),
      );
      const { assetDirectory } = record;

      if (
        typeof assetDirectory !== "string" ||
        !/^\.captures\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\/assets$/u.test(assetDirectory)
      )
        throw new Error("The published guard has no canonical asset directory");

      const assetRoot = join(buildDirectory, assetDirectory);
      const guardFilename = join(assetRoot, outputUrl.slice("/assets/".length));
      const guardMapFilename = join(dirname(guardFilename), posix.basename(guard.map.path));
      const guardBytes = await readFile(guardFilename);
      const guardMapBytes = await readFile(guardMapFilename);

      expect(guardBytes.equals(Buffer.from(await entry.arrayBuffer()))).toBe(true);
      expect(guardMapBytes.equals(Buffer.from(await map.arrayBuffer()))).toBe(true);

      const module = await import(pathToFileURL(guardFilename).href);

      expect(module.default()).toStrictEqual({ redirect: "/login" });
    },
  );
}, 240_000);

test("production browser/static value imports reach the route-server refusal after route admission", async () => {
  const main = 'import route from "./src/routes/+route.ts"; console.log(route);';
  const root = await project(main);

  try {
    await writeBrowserStaticTarget(root);

    await writeFile(
      join(root, "app.tsx"),
      `${main}\nexport default function App(props: { children: () => unknown }) {\n  return <html><head></head><body>{props.children()}</body></html>;\n}
`,
    );

    await writeFile(
      join(root, "src/routes/+page.tsx"),
      "export default function Home() { return <main>Public file host</main>; }\n",
    );

    await writeFile(
      join(root, "src/routes/+route.ts"),
      `import { route } from "hesperia/routing";
console.log("SERVER_ROUTE_MARKER");
const guard = () => true;
export default route({
  guard,
  render: { clientRender: "required", ssr: "forbidden", stream: "forbidden", ssg: "forbidden", hydration: "forbidden" },
});
`,
    );

    const rejection = await captureRejection(prepareBuild(root));

    if (!(rejection instanceof ProjectError) || !Array.isArray(rejection.diagnostics))
      throw rejection;

    const diagnostics = rejection.diagnostics.map(({ code, filename }) => ({ code, filename }));
    const codes = diagnostics.map(({ code }) => code);

    expect(diagnostics).toContainEqual({
      code: "HES-ROUTE-SERVER",
      filename: join(root, "src/routes/+route.ts"),
    });

    expect(codes).not.toContain("HES-ROUTE-PLAN");
    expect(codes).not.toContain("HES-STATIC-REQUEST");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
