import { createHash } from "node:crypto";
import { dependencyClosure, type SourceImpact } from "./source-impact.ts";

// These readers are reviewed together with golden/server.ts's fixed fixture roots.
// A changed reader needs a new review; filename identity alone grants no exemption.
const REVIEWED_READERS: Readonly<Record<string, string>> = {
  "golden/playwright-server-owner/owner.mjs":
    "cf96f365bd90b14d78ebd61b7a5ef9f80523baf06f8492687cebe626fbdf4603",
  "golden/server.ts": "539548c129e83c2c3a126ce0bf7368c433c48ef08c547fd2198156a7c48f00e0",
  "golden/tests/public-values.spec.ts":
    "7b45d0e7cba91a28d39cdca9fcbabb4cce4e4d140f6d20e07ed67718bffbecf9",
  "golden/verify-aeolia-inputs.ts":
    "14f0040f0b47a8ecb26a8fe6622d4c0d4f8c59d9b2fdf5a18bb74e610854e4a8",
  "golden/verify-packages.ts": "faba5b597d9ea7c741c6be1b1a73ad0d3aebdc4371bffc139676ebcc506b261f",
  "packages/compiler/src/checking-inputs.ts":
    "9dc1dd6654e14a54ea2357828b9fa15a5276152cf76a397287c24ecddea903db",
  "packages/compiler/src/checking.ts":
    "50bb0d6d796ca30ea92ff8683c68ef378593598b7aaa04fd5a4f94c31db9aa4d",
  "packages/compiler/src/module-resolution.ts":
    "398174a067f6c600cb3745481480bd9be812b766aec17dcd5b3832b520b9d610",
  "packages/compiler/src/native-module-resolution.ts":
    "38ca0e11eb1dc9a65f7d5e0366923fc7757b2dd7f19706d245d81ba8c2034454",
  "packages/compiler/src/scanner.ts":
    "699e3c81e01a7c51152e8b831e002105ad173bc2325b333cbc1969fed7e907ea",
  "packages/elysia/src/app-analysis.ts":
    "15f77404085c009a4c258d548e14827a958d846df8318f99fcf62d29254a2423",
  "packages/elysia/src/effect-analysis.ts":
    "2d6d0ee863bba250bc9204c83b822720466507a6d6ee6891e732bd1036a1c1a5",
  "packages/hosting/src/read-build.ts":
    "804e710adbe9d6b2fcaa128fd25501c51fa38b3139fb48e9fc977c0172302e78",
  "packages/tooling/src/configuration.ts":
    "84355d92702967586ef54beb31c696f20c072dbd19b274bc4a914fdd8af5339f",
  "packages/tooling/src/css-bundling.ts":
    "3d10e1a4b1688e38a005c3c5b1799e87d4ee3017e16dc009830392cccdbb76c5",
  "packages/tooling/src/page-types.ts":
    "3410ab86fdd56b6a7b6bfcdccc00857b818bca1b01786a2e551f77b098a5bd8a",
  "packages/tooling/src/plugin-pipeline.ts":
    "26a20a54f86b6ac8bcfc75006bd18689cb1b34822100332d2db07ed07a5079d1",
  "packages/tooling/src/project-worker-client.ts":
    "2b14809f974f518cad95722c59cdbd5e7a59091efab0cba6f6b1bcc665e830d4",
  "packages/tooling/src/project.ts":
    "f769402016c05eb89e5d5918fec106ca23dabe346d4405371c40aabd188a2762",
  "packages/tooling/src/public-files.ts":
    "3041b3db6c77a1840036dfcd0331a9edd833999141283d4d585820548b960bf0",
  "packages/tooling/src/targeted-publication.ts":
    "47efe3c6525decac6a8257e50dbba52b065bb27a00673f9e35e5eee49033037b",
  // The browser helper only stats the executable selected by the environment.
  "tests/support/browser-launch.mjs":
    "916d49574a1626213b3c15d91f680c5e3030bc3e779c5eec1e579a691f3e4282",
};

// Server entrypoints and project roots are finite. Each domain owns every case in
// its suite, including inputs discovered through configuration or directory scans.
const FIXTURE_SUITES: Readonly<Record<string, string>> = {
  "blob-attributes": "tests/blob-attributes.spec.ts",
  checklist: "tests/checklist.spec.ts",
  "component-css": "tests/component-css.spec.ts",
  "embed-security": "tests/embed-security.spec.ts",
  lifecycle: "tests/lifecycle.spec.ts",
  "native-events": "tests/native-events.spec.ts",
  "native-identity": "tests/native-identity.spec.ts",
  "optional-styling": "tests/optional-styling.spec.ts",
  "public-values": "tests/public-values.spec.ts",
  "task-cancellation": "tests/task-cancellation.spec.ts",
};

const sharedCheckingSuites = new Set([
  FIXTURE_SUITES["blob-attributes"]!,
  FIXTURE_SUITES["embed-security"]!,
  FIXTURE_SUITES.lifecycle!,
  FIXTURE_SUITES["native-events"]!,
  FIXTURE_SUITES["native-identity"]!,
  FIXTURE_SUITES["task-cancellation"]!,
]);

function readerIssues(impact: SourceImpact, readers: readonly string[]): string[] {
  const fallbackReasons: string[] = [];

  for (const path of readers) {
    const expected = REVIEWED_READERS[path];

    if (!expected) {
      fallbackReasons.push(`golden input reader has no reviewed input contract: ${path}`);
      continue;
    }

    for (const [side, snapshot] of [
      ["base", impact.baseSnapshot],
      ["head", impact.headSnapshot],
    ] as const) {
      const source = snapshot.sourceFiles.get(path);
      const actual =
        source === undefined
          ? undefined
          : createHash("sha256").update(source.replaceAll("\r\n", "\n")).digest("hex");

      if (actual !== expected)
        fallbackReasons.push(`golden input reader contract is stale in ${side}: ${path}`);
    }
  }

  return fallbackReasons;
}

const reviewedMetadata: Readonly<Record<string, string>> = {
  "golden/catalog.json": "125a8ca0df8757f11a2fb97b857bf7c2d661847ed71c176ca98ce552bc4db40c",
  "golden/dependency-graph.json":
    "8f8bb9dd5a05950954354e74545b79abbc74ca5e16535168cef6fa583893a16d",
};

export function standaloneTestsOutsideGolden(impact: SourceImpact): boolean {
  if (impact.reasons.length || !impact.changedPaths.length) return false;

  for (const { path, status } of impact.changedPaths) {
    if (
      status !== "M" ||
      !/^tests\/(?:compiler|runtime|data|tooling|routing|editor|hosting|ci|package)\/[^/]+\.test\.ts$/u.test(
        path,
      ) ||
      !impact.baseSnapshot.sourceFiles.has(path) ||
      !impact.headSnapshot.sourceFiles.has(path) ||
      impact.graph.reverseDependencies.get(path)?.length
    )
      return false;
  }

  for (const snapshot of [impact.baseSnapshot, impact.headSnapshot]) {
    for (const [path, expected] of Object.entries(reviewedMetadata)) {
      const source = snapshot.jsonFiles.get(path);

      if (
        !source ||
        createHash("sha256").update(source.replaceAll("\r\n", "\n")).digest("hex") !== expected
      )
        return false;
    }
  }

  const reachable = dependencyClosure(
    [...impact.paths].filter((path) => path.startsWith("golden/")),
    impact.graph.dependenciesByConsumer,
  );

  if (impact.graph.incompleteDependencies.some((item) => reachable.has(item.path))) return false;
  const readers = [...impact.graph.opaqueConsumers].filter((path) => reachable.has(path));

  return readers.length > 0 && readerIssues(impact, readers).length === 0;
}

/** Assess non-import inputs without treating arbitrary filesystem access as a graph edge. */
export function assessGoldenReaders(input: {
  readonly impact: SourceImpact;
  readonly behaviors: readonly { readonly id: string; readonly paths: readonly string[] }[];
  readonly cases: readonly {
    readonly id: string;
    readonly suite: string;
    readonly behaviors: readonly string[];
  }[];
}): {
  readonly fallbackReasons: readonly string[];
  readonly affectedBehaviors: readonly { readonly id: string; readonly reason: string }[];
} {
  const reachable = dependencyClosure(
    input.behaviors.flatMap((behavior) => behavior.paths),
    input.impact.graph.dependenciesByConsumer,
  );
  const readers = [...input.impact.graph.opaqueConsumers].filter(
    (path) => reachable.has(path) || path.startsWith("golden/fixtures/"),
  );
  const fallbackReasons: string[] = [];
  const affectedBehaviors: { id: string; reason: string }[] = [];

  if (readers.length === 0) return { fallbackReasons, affectedBehaviors };

  fallbackReasons.push(...readerIssues(input.impact, readers));

  for (const changed of input.impact.changedPaths) {
    const match = /^golden\/fixtures\/([^/]+)\//u.exec(changed.path);
    const scenario = match?.[1];
    const suite = scenario ? FIXTURE_SUITES[scenario] : undefined;

    if (!suite) {
      fallbackReasons.push(
        `opaque golden readers require full verification outside reviewed fixture input domains: ${changed.path}`,
      );
      continue;
    }

    const cases = input.cases.filter((item) => item.suite === suite);
    const owned = input.behaviors.some(
      (behavior) =>
        behavior.paths.some((path) => path.startsWith(`golden/fixtures/${scenario}/`)) &&
        cases.some((item) => item.behaviors.includes(behavior.id)),
    );

    if (!owned || cases.length === 0) {
      fallbackReasons.push(`reviewed golden fixture domain has no catalog owner: ${changed.path}`);
      continue;
    }

    const shared = sharedCheckingSuites.has(suite);
    const selected = shared
      ? input.cases.filter((item) => sharedCheckingSuites.has(item.suite))
      : cases;

    for (const id of new Set(selected.flatMap((item) => item.behaviors))) {
      affectedBehaviors.push({
        id,
        reason: shared
          ? `changed input ${changed.path} shares a compiler session with the bundled fixtures`
          : `changed input ${changed.path} belongs to reviewed fixture domain ${scenario} and its complete suite ${suite}`,
      });
    }
  }

  return { fallbackReasons: [...new Set(fallbackReasons)], affectedBehaviors };
}
