import { expect, test } from "bun:test";
import { resolveGeneratedAssets } from "../../packages/hosting/src/internal/index.ts";
import { browserStartupHtml, browserStartupSource } from "../../packages/tooling/src/startup.ts";
import { normalizeChannelProjectDefaults, type ResolvedGeneratedAssets } from "hesperia/runtime";

function startupEntry(document: string): string {
  const specifier = document.match(/import \{ start \} from ("[^"]+");/u)?.[1];

  if (!specifier) throw new Error("Emitted startup document has no entry import");

  return JSON.parse(specifier) as string;
}

test("emitted startup document resolves its entry from the selected mount at deep routes", () => {
  const cases = [
    {
      mountPath: "/",
      documentPath: "/section/deeper/page",
      expectedPath: "/assets/main-example.js",
    },
    {
      mountPath: "/dashboard",
      documentPath: "/dashboard/section/deeper/page",
      expectedPath: "/dashboard/assets/main-example.js",
    },
  ];

  for (const { mountPath, documentPath, expectedPath } of cases) {
    const generatedAssets: ResolvedGeneratedAssets = resolveGeneratedAssets(mountPath);
    const html = browserStartupHtml("/assets/main-example.js", mountPath, generatedAssets);
    const resolvedEntry = new URL(
      startupEntry(html),
      new URL(documentPath, "https://example.test"),
    );

    expect(resolvedEntry.pathname).toBe(expectedPath);

    expect(html).toContain(
      `await start(${JSON.stringify(mountPath)}, ${JSON.stringify(generatedAssets)})`,
    );
  }
});

test("compiled startup remains import-safe and takes the host-selected mount", () => {
  const channelDefaults = normalizeChannelProjectDefaults();
  const source = browserStartupSource(true, channelDefaults);
  const startDeclaration = source.indexOf(
    "export async function start(mountPath: string, generatedAssets: ResolvedGeneratedAssets)",
  );
  const bootstrapCall = source.indexOf("await bootstrapApplication(window");

  expect(startDeclaration).toBeGreaterThanOrEqual(0);

  expect(bootstrapCall).toBeGreaterThan(startDeclaration);

  expect(source).toContain(
    `}, { mountPath, channelDefaults: ${JSON.stringify(channelDefaults)}, generatedAssets });`,
  );

  expect(source).not.toContain("/dashboard");
});
