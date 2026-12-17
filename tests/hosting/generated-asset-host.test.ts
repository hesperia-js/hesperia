import { describe, expect, test } from "bun:test";
import {
  createGeneratedAssetHost,
  type CapturedServerBuild,
  type HostingAssetRecord,
  type HostingPublicFileRecord,
  type HostingRecordV3,
  type HostingServerArtifactRecord,
  type HostingServerPagePlan,
  type TargetedDeploymentCapturedBuildV4,
} from "../../packages/hosting/src/index.ts";

const mountURL = "/dashboard";
const startupAsset = "/assets/nested/start.js";
const startupSource = "export function start() { return true; }";
const startupContentType = "text/javascript; charset=utf-8";
const publicPath = "/guide.txt";
const publicSource = "public capture bytes";
const privateEntryPath = "server/entry.mjs";
const privateEntrySource = 'throw new Error("private server entry was evaluated");';

async function sha256Hex(value: string): Promise<string> {
  const bytes = await new Blob([value]).arrayBuffer();
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);

  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function serverBuild(): Promise<CapturedServerBuild> {
  const assets: HostingAssetRecord[] = [
    {
      path: startupAsset,
      sha256: await sha256Hex(startupSource),
      contentType: startupContentType,
    },
  ];
  const publicFiles: HostingPublicFileRecord[] = [
    {
      relativePath: "guide.txt",
      urlPath: publicPath,
      sha256: await sha256Hex(publicSource),
      contentType: "text/plain; charset=utf-8",
    },
  ];
  const serverArtifacts: HostingServerArtifactRecord[] = [
    { path: privateEntryPath, sha256: await sha256Hex(privateEntrySource) },
  ];
  const serverPage: HostingServerPagePlan = {
    version: 1,
    routeId: "home",
    buildIdentity: "generated-asset-host-test",
    format: "document",
    serverEntry: { path: privateEntryPath, exportName: "entry" },
    projection: {
      producer: "ssr",
      activation: "none",
      delivery: "complete",
      hydrationMismatch: "client-remount",
    },
  };
  const hosting: HostingRecordV3 = {
    version: 3,
    mode: "production",
    standaloneMountURL: mountURL,
    startupAsset,
    assets,
    publicFiles,
    serverPages: [serverPage],
    serverArtifacts,
  };

  return {
    hosting,
    files: new Map([[startupAsset, new Blob([startupSource], { type: startupContentType })]]),
    publicFiles: new Map([
      [publicPath, new Blob([publicSource], { type: "text/plain; charset=utf-8" })],
    ]),
    serverFiles: new Map([[privateEntryPath, new Blob([privateEntrySource])]]),
  };
}

function request(url: string, init?: RequestInit): Request {
  return new Request(new URL(url, "https://example.test"), init);
}

describe("createGeneratedAssetHost", () => {
  test("serves exact generated resources when the selected directory overlaps application paths", async () => {
    const build = await serverBuild();
    const host = await createGeneratedAssetHost(build, {
      generatedAssets: { baseURL: "/dashboard/" },
    });
    const wrapperURL = "/dashboard/startup.js";
    const managedURL = "/dashboard/assets/nested/start.js";
    const expectedBinding =
      '{"root":{"kind":"path","pathname":"/dashboard/"},"moduleCredentials":"anonymous",' +
      '"credentials":"same-origin"}';
    const expectedWrapper =
      'import { start } from "./assets/nested/start.js";\n' +
      'await start("/dashboard", ' +
      expectedBinding +
      ");\n";

    expect(host.generatedAssets.root).toEqual({
      kind: "path",
      pathname: "/dashboard/",
    });

    const wrapper = host.handle(request(wrapperURL));

    expect(wrapper?.status).toBe(200);
    expect(wrapper?.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(wrapper?.headers.get("content-length")).toBe(String(new Blob([expectedWrapper]).size));
    expect(await wrapper?.text()).toBe(expectedWrapper);

    const wrapperHead = host.handle(request(wrapperURL, { method: "HEAD" }));

    expect(wrapperHead?.status).toBe(200);
    expect(wrapperHead?.headers.get("content-type")).toBe(wrapper?.headers.get("content-type"));
    expect(wrapperHead?.headers.get("content-length")).toBe(wrapper?.headers.get("content-length"));
    expect(wrapperHead?.body).toBeNull();

    const managed = host.handle(request(managedURL));

    expect(managed?.status).toBe(200);
    expect(managed?.headers.get("content-type")).toBe(startupContentType);
    expect(managed?.headers.get("content-length")).toBe(String(new Blob([startupSource]).size));
    expect(new Uint8Array(await managed!.arrayBuffer())).toEqual(
      new TextEncoder().encode(startupSource),
    );

    const managedHead = host.handle(request(managedURL, { method: "HEAD" }));

    expect(managedHead?.status).toBe(200);
    expect(managedHead?.headers.get("content-type")).toBe(startupContentType);
    expect(managedHead?.headers.get("content-length")).toBe(String(new Blob([startupSource]).size));
    expect(managedHead?.body).toBeNull();

    const unsupportedMethod = host.handle(request(managedURL, { method: "POST" }));

    expect(unsupportedMethod?.status).toBe(405);
    expect(unsupportedMethod?.headers.get("allow")).toBe("GET, HEAD");

    expect(host.handle(request("/_hesperia/startup.js"))).toBeUndefined();
    expect(host.handle(request("/dashboard/_hesperia/startup.js"))).toBeUndefined();
    expect(host.handle(request("/dashboard/about"))).toBeUndefined();
    expect(host.handle(request("/dashboard/guide.txt"))).toBeUndefined();
    expect(host.handle(request("/dashboard/assets/missing.js"))).toBeUndefined();
    expect(host.handle(request("/dashboard/server/entry.mjs"))).toBeUndefined();
  });

  test("requires an absolute generated-resource root to match the request origin", async () => {
    const build = await serverBuild();
    const host = await createGeneratedAssetHost(build, {
      generatedAssets: { baseURL: "https://assets.example.test/releases/v1" },
    });

    expect(host.generatedAssets.root).toEqual({
      kind: "url",
      href: "https://assets.example.test/releases/v1/",
    });

    expect(host.handle(request("https://assets.example.test/releases/v1/startup.js"))?.status).toBe(
      200,
    );
    expect(
      host.handle(request("https://other.example.test/releases/v1/startup.js")),
    ).toBeUndefined();
  });

  test("serves the exact generated root persisted in a V4 deployment capture", async () => {
    const build = await serverBuild();
    const deployment: TargetedDeploymentCapturedBuildV4["deployment"] = {
      version: 1,
      mountPathname: "/published",
      generatedAssets: {
        root: { kind: "path", pathname: "/releases/v4/" },
        moduleCredentials: "use-credentials",
        credentials: "include",
      },
    };
    const deployed = {
      version: 4 as const,
      control: {
        version: 3 as const,
        kind: "server" as const,
        productionTarget: {
          version: 1 as const,
          declaration: { version: 1 as const, runtime: "node" as const, profile: "fetch" as const },
          descriptorIdentity: "hesperia.target/node-fetch/1" as const,
          descriptorRevision: 1 as const,
        },
        hosting: { ...build.hosting, mode: "production" as const },
      },
      inventory: build,
      deployment,
    } satisfies TargetedDeploymentCapturedBuildV4;
    const originalControl = deployed.control;
    const originalHosting = deployed.control.hosting;
    const originalInventory = deployed.inventory;
    const originalFiles = deployed.inventory.files;
    const originalPublicFiles = deployed.inventory.publicFiles;
    const originalServerFiles = deployed.inventory.serverFiles;
    const controlBefore = JSON.stringify(originalControl);
    const filesBefore = new Map(originalFiles);
    const publicFilesBefore = new Map(originalPublicFiles);
    const serverFilesBefore = new Map(originalServerFiles);
    const host = await createGeneratedAssetHost(deployed);
    const expectedBinding: TargetedDeploymentCapturedBuildV4["deployment"]["generatedAssets"] = {
      root: { kind: "path", pathname: "/releases/v4/" },
      moduleCredentials: "use-credentials",
      credentials: "include",
    };

    expect(host.generatedAssets).toEqual(expectedBinding);

    const wrapper = host.handle(request("/releases/v4/startup.js"));

    expect(wrapper?.status).toBe(200);
    expect(wrapper?.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(await wrapper?.text()).toBe(
      'import { start } from "./assets/nested/start.js";\n' +
        `await start("/published", ${JSON.stringify(expectedBinding)});\n`,
    );

    const managed = host.handle(request("/releases/v4/assets/nested/start.js"));

    expect(managed?.status).toBe(200);
    expect(managed?.headers.get("content-type")).toBe(startupContentType);
    expect(await managed?.text()).toBe(startupSource);
    expect(host.handle(request("/published/_hesperia/startup.js"))).toBeUndefined();

    expect(deployed.control).toBe(originalControl);
    expect(deployed.control.hosting).toBe(originalHosting);
    expect(deployed.inventory).toBe(originalInventory);
    expect(deployed.inventory.files).toBe(originalFiles);
    expect(deployed.inventory.publicFiles).toBe(originalPublicFiles);
    expect(deployed.inventory.serverFiles).toBe(originalServerFiles);
    expect(JSON.stringify(originalControl)).toBe(controlBefore);
    expect([...originalFiles]).toEqual([...filesBefore]);
    expect([...originalPublicFiles]).toEqual([...publicFilesBefore]);
    expect([...originalServerFiles]).toEqual([...serverFilesBefore]);
    expect(deployed.deployment).toBe(deployment);
    expect(deployed.deployment).toEqual({
      version: 1,
      mountPathname: "/published",
      generatedAssets: expectedBinding,
    });
  });

  test.each(["membership", "digest"] as const)(
    "rejects private inventory %s corruption",
    async (corruption) => {
      const build = await serverBuild();
      const serverFiles = new Map(build.serverFiles);

      if (corruption === "membership")
        serverFiles.set("server/unlisted.mjs", new Blob(["export const unlisted = true;"]));
      else serverFiles.set(privateEntryPath, new Blob(["changed private bytes"]));

      const corruptedBuild: CapturedServerBuild = {
        ...build,
        serverFiles,
      };

      await expect(createGeneratedAssetHost(corruptedBuild)).rejects.toThrow(
        corruption === "membership"
          ? "server artifact inventory and file map do not match"
          : "server artifact digest mismatch",
      );
    },
  );
});
