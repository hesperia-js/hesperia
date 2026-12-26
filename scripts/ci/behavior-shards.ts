export const behaviorShards = [
  "ordinary",
  "http",
  "development",
  "build",
  "compiler",
  "checking",
  "ci",
  "integration",
] as const;

export type BehaviorShard = (typeof behaviorShards)[number];

export function behaviorShard(path: string): BehaviorShard {
  switch (path) {
    case "tests/tooling/hosting-production-http.test.ts":
      return "http";
    case "tests/tooling/development-deletion.test.ts":
    case "tests/tooling/project.test.ts":
    case "tests/tooling/development-browser.test.ts":
    case "tests/tooling/development-watch-deletion.test.ts":
      return "development";
    case "tests/tooling/builtin-assets.test.ts":
    case "tests/tooling/hosting-production.test.ts":
    case "tests/tooling/routing-public-flows.test.ts":
    case "tests/tooling/stylex-integration.test.ts":
    case "tests/tooling/module-resolution.test.ts":
    case "tests/tooling/route-style-build.test.ts":
    case "tests/tooling/direct-css-build.test.ts":
      return "build";
    case "tests/compiler/compile.test.ts":
    case "tests/compiler/native-event-options.test.ts":
    case "tests/compiler/native-types.test.ts":
      return "checking";
    case "tests/ci/coverage-runner.test.ts":
      return "ci";
    case "tests/package/check-installed.test.ts":
      return "ordinary";
  }

  if (path.startsWith("tests/tooling/")) return "ordinary";
  if (path.startsWith("tests/compiler/")) return "compiler";

  return "integration";
}
