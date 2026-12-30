import assert from "node:assert/strict";
import { describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { selectedBehaviorBatches } from "../../scripts/ci/select-verification.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));

interface WorkflowStep {
  id?: string;
  name?: string;
  "working-directory"?: string;
  if?: string;
  run?: string;
  env?: Record<string, string>;
  uses?: string;
  with?: {
    "fetch-depth"?: number;
    name?: string;
    path?: string;
    "include-hidden-files"?: boolean;
    "retention-days"?: number;
  };
}

const workflow = Bun.YAML.parse(
  await Bun.file(new URL("../../.github/workflows/verify.yml", import.meta.url)).text(),
) as {
  jobs: Record<string, { steps: WorkflowStep[]; env?: Record<string, string> }>;
};

function workflowScript(job: string, name: string) {
  const run = workflow.jobs[job]?.steps.find((step) => step.name === name)?.run;

  assert.ok(run, `Missing executable workflow gate: ${name}`);

  const match = /^bun -e '\s*([\s\S]*?)\s*'\s*$/.exec(run);

  assert.ok(match?.[1], `Expected an inline Bun gate: ${name}`);

  return match[1];
}

const branchScript = workflowScript("checks", "Check repository branch name");
const resultScript = workflowScript("result", "Require every selected verification job");
const scopeExpression = workflow.jobs.checks!.steps.find(
  (step) => step.name === "Resolve verification scope",
)!.env!.FULL!;

test("selectors and first-parent tests keep history while consumers fetch one revision", () => {
  const needsHistory = ["checks", "golden-plan", "source-quality", "coverage-groups"];

  for (const [name, job] of Object.entries(workflow.jobs)) {
    if (name === "result") continue;
    const checkout = job.steps.find((step) => step.uses?.startsWith("actions/checkout@"));

    expect(checkout?.with?.["fetch-depth"]).toBe(needsHistory.includes(name) ? 0 : 1);
  }
});

test("full coverage runs four independent groups per OS before platform and combined admission", () => {
  const jobs = workflow.jobs as unknown as Record<
    string,
    {
      needs?: string | string[];
      strategy?: { "fail-fast": boolean; matrix: { platform: string[]; group?: string[] } };
      steps: { uses?: string; with?: { ref?: string } }[];
    }
  >;
  const groups = jobs["coverage-groups"]!;

  expect(groups.strategy?.matrix.platform).toEqual(["ubuntu-24.04", "windows-2025"]);

  expect(groups.strategy?.matrix.group).toEqual([
    "bun-tests-ordinary",
    "project-worker-owner",
    "browser-css",
    "native-editor",
  ]);

  expect(groups.strategy?.["fail-fast"]).toBe(false);

  expect(jobs["coverage-platform"]!.needs).toContain("coverage-groups");

  expect(jobs["coverage-platform"]!.strategy?.["fail-fast"]).toBe(false);

  expect(jobs["combined-coverage"]!.needs).toContain("coverage-platform");

  for (const name of ["coverage-groups", "coverage-platform", "combined-coverage"]) {
    expect(
      jobs[name]!.steps.find((step) => step.uses?.startsWith("actions/checkout@"))?.with?.ref,
    ).toBe("${{ needs.checks.outputs.revision }}");

    expect(jobs.result!.needs).toContain(name);
  }
});

test("parallel checks still require the build and all three project scripts", async () => {
  const steps = workflow.jobs.checks!.steps;
  const build = steps.findIndex((step) => step.run === "bun run build");
  const gate = steps.findIndex(
    (step) => step.run === "bun run --parallel typecheck lint fmt:check",
  );
  const prepare = steps.findIndex((step) => step.name === "Prepare the package candidate");
  const { scripts } = await Bun.file(new URL("../../package.json", import.meta.url)).json();

  expect(build).toBeGreaterThanOrEqual(0);
  expect(gate).toBeGreaterThan(build);
  expect(prepare).toBeGreaterThan(gate);
  expect(steps[gate]).not.toHaveProperty("continue-on-error");
  for (const key of ["typecheck", "lint", "fmt:check"]) expect(scripts[key]).toBeTruthy();
});

test("golden jobs install and require pinned Chrome only for Chromium", () => {
  const golden = workflow.jobs.golden as {
    env: Record<string, string>;
    steps: { uses?: string; if?: string; run?: string }[];
  };
  const setup = golden.steps.findIndex((step) => step.uses === "./.github/actions/setup-chrome");
  const run = golden.steps.findIndex((step) =>
    step.run?.includes(
      'node ../node_modules/@playwright/test/cli.js test --project="$GOLDEN_PROJECT" "${suites[@]}"',
    ),
  );

  expect(setup).toBeGreaterThanOrEqual(0);
  expect(run).toBeGreaterThan(setup);
  expect(golden.steps[setup]!.if).toBe("matrix.project == 'chromium'");
  expect(golden.env.HESPERIA_REQUIRE_CHROME_EXECUTABLE_PATH).toBe(
    "${{ matrix.project == 'chromium' && '1' || '0' }}",
  );
});

test("the golden runner passes suites separately and rejects empty or malformed input", () => {
  const run = workflow.jobs.golden!.steps.find(
    (step) => step.name === "Run every selected suite in the matrix browser",
  )!.run!;
  const parse = /suites_text=\$\(node -e '([\s\S]*?)'\)/.exec(run)?.[1];

  assert.ok(parse);
  expect(run).toContain('mapfile -t suites <<< "$suites_text"');
  const decode = (json: string) => {
    let output = "";

    new Function("process", parse)({
      env: { GOLDEN_SUITES_JSON: json },
      stdout: {
        write: (value: string) => {
          output += value;
        },
      },
    });
    return output;
  };

  const suites = ["tests/checklist.spec.ts", "tests/another case.spec.ts"];

  expect(decode(JSON.stringify(suites))).toBe(suites.join("\n"));

  for (const invalid of [
    "[",
    "[]",
    "{}",
    '""',
    "[null]",
    '["--list"]',
    '["tests/a\\nb.spec.ts"]',
    '["tests/a\\u0000b.spec.ts"]',
  ]) {
    expect(() => decode(invalid)).toThrow();
  }
});

test("installed native Oxlint must pass on both selected editor platforms", () => {
  const jobs = workflow.jobs as unknown as Record<
    string,
    {
      needs?: string | string[];
      if?: string;
      strategy?: { "fail-fast": boolean; matrix: { platform: string[] } };
      steps: { uses?: string; with?: { ref?: string } }[];
    }
  >;
  const name = "vscode-installed-oxlint";
  const installed = jobs[name]!;

  expect(installed.if).toBe("needs.checks.outputs.vscode == 'true'");
  expect(installed.strategy?.matrix.platform).toEqual(["ubuntu-24.04", "windows-2025"]);
  expect(installed.strategy?.["fail-fast"]).toBe(false);
  expect(
    installed.steps.find((step) => step.uses?.startsWith("actions/checkout@"))?.with?.ref,
  ).toBe("${{ needs.checks.outputs.revision }}");
  expect(jobs.result!.needs).toContain(name);
  expect(jobs["coverage-platform"]!.needs).not.toContain(name);
});

test("headless installs keep all selected engines and Linux system dependencies", async () => {
  const all = "chromium firefox webkit";

  for (const [name, engines] of [
    ["source-quality", [all]],
    ["browser", [all]],
    ["package", [all]],
    ["coverage-groups", [all, "chromium"]],
    ["golden", ['"$GOLDEN_PROJECT"']],
  ] as const) {
    const commands = workflow.jobs[name]!.steps.map((step) => step.run);

    for (const selection of engines) {
      expect(commands).toContain(`bash scripts/ci/install-playwright-linux.sh ${selection}`);

      expect(commands).toContain(
        `node node_modules/playwright/cli.js install --only-shell ${selection}`,
      );
    }
  }

  const linux = await Bun.file(
    new URL("../../scripts/ci/install-playwright-linux.sh", import.meta.url),
  ).text();

  expect(linux).toContain('install --with-deps --only-shell "$@"');
  expect(linux).toContain('install-deps "$@"');
  expect(linux).toContain('install --only-shell "$@"');
});

test("browser-bearing jobs require the selected Chrome before running tests", () => {
  const jobs = workflow.jobs as unknown as Record<
    string,
    {
      env?: Record<string, string>;
      steps: { name?: string; uses?: string; if?: string; run?: string }[];
    }
  >;
  const setup = "./.github/actions/setup-chrome";

  for (const [name, command] of [
    ["source-quality", "bun test --timeout=45000 tests/tooling"],
    ["browser", "bun run test:browser"],
    ["package", "bun test --timeout=60000 tests/package"],
  ] as const) {
    const job = jobs[name]!;
    const setupIndex = job.steps.findIndex((step) => step.uses === setup);
    const testIndex = job.steps.findIndex((step) => step.run?.includes(command));

    expect(job.env?.HESPERIA_REQUIRE_CHROME_EXECUTABLE_PATH).toBe("1");
    expect(setupIndex).toBeGreaterThanOrEqual(0);
    expect(testIndex).toBeGreaterThan(setupIndex);

    if (name !== "source-quality") {
      expect(job.steps[setupIndex]!.if).toBeUndefined();
      continue;
    }

    const installs = job.steps.filter((step) => step.name?.startsWith("Install browser engines"));
    const enabled = (condition: string, suite: string, os: string) =>
      new Function("matrix", "runner", `return (${condition});`)(
        { batch: { suite } },
        { os },
      ) as boolean;

    expect(installs).toHaveLength(2);

    for (const os of ["Linux", "Windows"]) {
      for (const suite of ["tooling", "other", "compiler", "ci", "unknown"]) {
        const required = suite !== "compiler" && suite !== "ci";
        const selected = installs.filter((step) => enabled(step.if!, suite, os));

        expect(enabled(job.steps[setupIndex]!.if!, suite, os)).toBe(required);
        expect(selected).toHaveLength(required ? 1 : 0);

        if (required) {
          expect(selected[0]!.run).toContain(
            os === "Linux" ? "install-playwright-linux.sh" : "playwright/cli.js",
          );
          expect(job.steps.indexOf(selected[0]!)).toBeLessThan(setupIndex);
        }
      }
    }
  }

  const coverage = jobs["coverage-groups"]!;
  const setupIndex = coverage.steps.findIndex((step) => step.uses === setup);
  const testIndex = coverage.steps.findIndex(
    (step) => step.name === "Run the original coverage group",
  );

  expect(setupIndex).toBeGreaterThanOrEqual(0);
  expect(testIndex).toBeGreaterThan(setupIndex);

  const setupCondition = coverage.steps[setupIndex]!.if!;
  const requiredExpression = coverage.env!.HESPERIA_REQUIRE_CHROME_EXECUTABLE_PATH!;
  const evaluate = (expression: string, group: string) =>
    new Function("matrix", `return (${expression.replace(/^\$\{\{\s*|\s*\}\}$/g, "")});`)({
      group,
    });

  for (const group of [
    "bun-tests-ordinary",
    "project-worker-owner",
    "browser-css",
    "native-editor",
  ]) {
    const hasBrowser = group === "bun-tests-ordinary" || group === "browser-css";

    expect(Boolean(evaluate(setupCondition, group))).toBe(hasBrowser);
    expect(evaluate(requiredExpression, group)).toBe(hasBrowser ? "1" : "0");
  }
});

test("full coverage retains Saxe evidence after running the original group", () => {
  const steps = workflow.jobs["coverage-groups"]!.steps as {
    name?: string;
    if?: string;
    run?: string;
    uses?: string;
    "continue-on-error"?: boolean;
    with?: { path?: string; "include-hidden-files"?: boolean };
  }[];
  const evidenceIndex = steps.findIndex((step) => step.name === "Retain Saxe coverage evidence");
  const ordinaryIndex = steps.findIndex((step) => step.name === "Run the original coverage group");

  expect(ordinaryIndex).toBeGreaterThanOrEqual(0);

  expect(steps[ordinaryIndex]?.run).toContain("scripts/ci/run-final-coverage.ts");

  expect(steps[ordinaryIndex]?.["continue-on-error"]).not.toBe(true);

  expect(evidenceIndex).toBeGreaterThan(ordinaryIndex);

  expect(steps[evidenceIndex]?.if).toBe("always() && matrix.group == 'bun-tests-ordinary'");

  expect(steps[evidenceIndex]?.uses).toBe(
    "actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a",
  );

  expect(steps[evidenceIndex]?.with?.["include-hidden-files"]).toBe(true);

  expect(steps[evidenceIndex]?.with?.path).toContain(".hesperia/saxe-integration-coverage/");

  expect(steps[evidenceIndex]?.with?.path).toContain(".hesperia/coverage/runs/");
});

test("selected behavior schedules every shard and one job for supporting checks per OS", () => {
  const job = workflow.jobs["source-quality"] as unknown as {
    strategy: { "fail-fast": boolean; matrix: { platform: string[]; batch: string } };
    steps: { if?: string; run?: string }[];
  };

  expect(job.strategy["fail-fast"]).toBe(false);
  expect(job.strategy.matrix.platform).toEqual(["ubuntu-24.04", "windows-2025"]);
  expect(job.strategy.matrix.batch).toBe("${{ fromJSON(needs.checks.outputs.batches) }}");

  const roots = [
    "compiler",
    "runtime",
    "data",
    "tooling",
    "routing",
    "editor",
    "hosting",
    "ci",
  ] as const;

  for (let mask = 0; mask < 1 << roots.length; mask++) {
    const selected = roots.filter((_, index) => mask & (1 << index));
    const batches = selectedBehaviorBatches(selected);

    for (const suite of ["compiler", "tooling", "ci"] as const) {
      const count = suite === "tooling" ? 5 : 2;

      expect(batches.filter((batch) => batch.suite === suite)).toEqual(
        Array.from({ length: selected.includes(suite) ? count : 0 }, (_, i) => ({
          suite,
          index: i + 1,
          count,
        })),
      );
    }

    const other = batches.filter((batch) => batch.suite === "other");

    expect(other).toHaveLength(
      Number(selected.some((suite) => !["compiler", "ci"].includes(suite))),
    );
  }

  for (const suite of ["compiler", "tooling", "ci"]) {
    const command = job.steps.find((step) =>
      step.run?.startsWith(`bun test --timeout=45000 tests/${suite} `),
    );

    expect(command?.if).toBe(`matrix.batch.suite == '${suite}'`);
    expect(command?.run).toContain(
      "--shard=${{ matrix.batch.index }}/${{ matrix.batch.count }} --timings=.github/test-timings.json",
    );
  }

  for (const suite of ["runtime", "data", "routing", "editor", "hosting"]) {
    const command = job.steps.find(
      (step) => step.run === `bun test --timeout=45000 tests/${suite}`,
    );

    expect(command?.if).toBe(
      `matrix.batch.suite == 'other' && needs.checks.outputs.${suite} == 'true'`,
    );
  }

  expect(job.steps.find((step) => step.run?.includes("q10-public-source-swap"))?.if).toBe(
    "matrix.batch.suite == 'other' && needs.checks.outputs.tooling == 'true'",
  );
});

test("each selected CI shard prepares and retains its own worker checkout", () => {
  const steps = workflow.jobs["source-quality"]!.steps as {
    id?: string;
    if?: string;
    run?: string;
    env?: Record<string, string>;
    with?: { name?: string; path?: string };
  }[];
  const prepare = steps.findIndex((step) => step.id === "worker-checkout");
  const run = steps.findIndex((step) => step.run?.includes(" tests/ci --shard="));
  const retain = steps.findIndex((step) =>
    step.with?.name?.startsWith("hesperia-native-worker-focused-selected-"),
  );

  expect(prepare).toBeGreaterThanOrEqual(0);
  expect(run).toBeGreaterThan(prepare);
  expect(retain).toBeGreaterThan(run);
  expect(steps[prepare]!.run).toBe("bun run scripts/ci/prepare-native-worker-checkout.ts");

  for (const index of [prepare, run]) {
    expect(steps[index]!.if).toBe("matrix.batch.suite == 'ci'");
    expect(steps[index]!.env?.HESPERIA_CI_COVERAGE_REVISION).toBe(
      "${{ needs.checks.outputs.revision }}",
    );
  }

  expect(steps[retain]!.if).toBe("always() && steps.worker-checkout.outputs.path != ''");
  expect(steps[retain]!.with?.name).toBe(
    "hesperia-native-worker-focused-selected-${{ matrix.platform }}-${{ matrix.batch.index }}-${{ github.run_attempt }}",
  );
  expect(steps[retain]!.with?.path).toContain("${{ steps.worker-checkout.outputs.path }}");
  expect(steps[retain]!.with?.path).toContain("worker-invocations.json");
  expect(steps[retain]!.with?.path).toContain("native-adoption/*.json");
});

test("nested worker drivers bind separate stages and retain both on failure", () => {
  const revision = "${{ needs.checks.outputs.revision }}";
  const focusedRoot = "${{ steps.worker-checkout.outputs.path }}";
  const typingRoot = "${{ steps.typing-checkout.outputs.path }}";
  const prepare = "bun run scripts/ci/prepare-native-worker-checkout.ts";
  const groups = workflow.jobs["coverage-groups"]!;
  const matrix = "matrix.group == 'project-worker-owner'";

  for (const selected of [true, false]) {
    const job = selected ? workflow.jobs["source-quality"]! : groups;
    const steps = job.steps;
    const typing = steps.findIndex((step) => step.id === "typing-checkout");
    const focused = steps.findIndex((step) => step.id === "worker-checkout");
    const run = steps.findIndex((step) =>
      selected
        ? step.run?.includes(" tests/ci --shard=")
        : step.name === "Run the original coverage group",
    );
    const condition = selected
      ? "matrix.batch.suite == 'ci'"
      : "matrix.group == 'bun-tests-ordinary'";

    expect(steps.filter((step) => step.run?.startsWith(prepare))).toHaveLength(2);
    expect(typing).toBeGreaterThanOrEqual(0);
    expect(focused).toBeGreaterThan(typing);
    expect(run).toBeGreaterThan(focused);
    expect(steps[typing]!.if).toBe(condition);
    expect(steps[typing]!.run).toBe(prepare + " --elysia");
    expect(steps[run]!.run).toContain(selected ? " tests/ci --shard=" : "--group");
    expect(steps[run]!.env?.HESPERIA_NATIVE_WORKER_COVERAGE_ROOT).toBe(focusedRoot);
    expect(steps[run]!.env?.HESPERIA_TYPING_WORKER_COVERAGE_ROOT).toBe(typingRoot);

    if (selected) {
      expect(steps[typing]!.env?.HESPERIA_CI_COVERAGE_REVISION).toBe(revision);
    } else {
      expect(groups.env?.HESPERIA_CI_COVERAGE_REVISION).toBe(revision);
      expect(steps[focused]!.if).toBe(condition + " || " + matrix);
      expect(steps[focused]!.run).toBe(prepare + " ${{ " + matrix + " && '--elysia' || '' }}");
      expect(steps[run]!["working-directory"]).toBe(
        "${{ " + matrix + " && steps.worker-checkout.outputs.path || github.workspace }}",
      );
    }

    const suffix = selected
      ? "${{ matrix.platform }}-${{ matrix.batch.index }}-${{ github.run_attempt }}"
      : "${{ matrix.platform }}-${{ github.run_attempt }}";
    const primary = selected
      ? "focused-selected"
      : "${{ matrix.group == 'project-worker-owner' && 'elysia' || 'focused-ordinary' }}";

    for (const [id, role, output] of [
      ["worker-checkout", primary, focusedRoot],
      ["typing-checkout", selected ? "typing-selected" : "typing-ordinary", typingRoot],
    ] as const) {
      const name = `hesperia-native-worker-${role}-${suffix}`;
      const retain = steps.findIndex((step) => step.with?.name === name);

      expect(retain).toBeGreaterThan(run);
      expect(steps[retain]!.if).toBe(`always() && steps.${id}.outputs.path != ''`);
      expect(steps[retain]!.uses).toBe(
        "actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a",
      );
      expect(steps[retain]!.with?.["include-hidden-files"]).toBe(true);
      expect(steps[retain]!.with?.["retention-days"]).toBe(14);
      expect(steps[retain]!.with?.path?.trim().split("\n")).toEqual([
        output + "/.hesperia/native-worker-*",
        output + "/.hesperia/coverage/runs/*/worker-invocations.json",
        output + "/.hesperia/coverage/worker-builds/*/native-adoption/*.json",
      ]);
    }
  }
});

test("selected tooling verification runs the Saxe gate and retains its evidence", () => {
  const steps = workflow.jobs["source-quality"]!.steps as {
    name?: string;
    if?: string;
    run?: string;
    uses?: string;
    "continue-on-error"?: boolean;
    with?: { path?: string; "include-hidden-files"?: boolean };
  }[];
  const gateIndex = steps.findIndex((step) => step.name === "Check Saxe supported-mode coverage");
  const evidenceIndex = steps.findIndex((step) => step.name === "Retain Saxe coverage evidence");

  expect(gateIndex).toBeGreaterThanOrEqual(0);
  expect(steps[gateIndex]?.if).toBe(
    "matrix.batch.suite == 'other' && needs.checks.outputs.tooling == 'true'",
  );
  expect(steps[gateIndex]?.run).toBe(
    "bun run scripts/ci/check-saxe-integration-coverage.ts --capture",
  );
  expect(steps[gateIndex]?.["continue-on-error"]).not.toBe(true);
  expect(evidenceIndex).toBeGreaterThan(gateIndex);
  expect(steps[evidenceIndex]?.if).toBe(
    "always() && matrix.batch.suite == 'other' && needs.checks.outputs.tooling == 'true'",
  );
  expect(steps[evidenceIndex]?.uses).toBe(
    "actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a",
  );
  expect(steps[evidenceIndex]?.with?.["include-hidden-files"]).toBe(true);
  expect(steps[evidenceIndex]?.with?.path).toContain(".hesperia/saxe-integration-coverage/");
  expect(steps[evidenceIndex]?.with?.path).toContain(".hesperia/coverage/runs/");
});

function requestsFull(outcome: string, outputs: Record<string, string>, full = false) {
  const expression = scopeExpression
    .slice("${{ ".length, -" }}".length)
    .replaceAll(" != ", " !== ")
    .replaceAll(" == ", " === ");

  return new Function("inputs", "steps", `return (${expression});`)(
    { full },
    { paths: { outcome, outputs } },
  ) as boolean;
}

describe("verification scope fallback", () => {
  const known = { all_count: "1", full: "false", policy: "false", scope_complete: "true" };

  test("only explicit full runs bypass ordinary change selection", () => {
    const selector = workflow.jobs.checks!.steps.find((step) => step.id === "paths")!;
    const shouldSelect = new Function("inputs", `return (${selector.if});`);

    expect(shouldSelect({ full: false })).toBe(true);
    expect(shouldSelect({ full: true })).toBe(false);
    expect(requestsFull("skipped", {}, true)).toBe(true);
  });

  test("retains partial verification only after a nonempty known comparison", () => {
    expect(requestsFull("success", known)).toBe(false);
  });

  test("requests full verification for uncertainty, policy changes, and explicit full runs", () => {
    for (const outcome of ["failure", "cancelled", "skipped"]) {
      expect(requestsFull(outcome, known)).toBe(true);
    }

    for (const outputs of [
      {},
      { ...known, all_count: "" },
      { ...known, all_count: "0" },
      { ...known, full: "" },
      { ...known, full: "true" },
      { ...known, policy: "true" },
      { ...known, scope_complete: "" },
      { ...known, scope_complete: "false" },
    ]) {
      expect(requestsFull("success", outputs)).toBe(true);
    }

    expect(requestsFull("success", known, true)).toBe(true);
  });
});

function execute(script: string, env: Record<string, string>) {
  return Bun.spawnSync([process.execPath, "-e", script], {
    cwd: root,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
}

const { version } = await Bun.file(new URL("../../package.json", import.meta.url)).json();

describe("repository branch gate", () => {
  test("accepts feature, fix, work, and the authored release version", () => {
    for (const branch of [
      "feature/compiler",
      "feature/compiler/scopes",
      "fix/hotfix",
      "work/x",
      "work/cli-checks",
      "work/cli/checks",
      `release/${version}`,
    ]) {
      expect(execute(branchScript, { HESPERIA_HEAD_BRANCH: branch }).exitCode).toBe(0);
    }
  });

  test("rejects wrong prefixes and invalid or mismatched release versions", () => {
    for (const branch of [
      "main",
      "feature/",
      "fix/",
      "hotfix/parser",
      "work/",
      "workspace/cli",
      "release/v1.0.0",
      "release/01.0.0",
      "release/1.0.0+build",
      "release/999.0.0",
    ]) {
      expect(execute(branchScript, { HESPERIA_HEAD_BRANCH: branch }).exitCode).not.toBe(0);
    }
  });
});

type Result = "success" | "failure" | "cancelled" | "skipped";

const integrationJobs = [
  "browser",
  "package",
  "vscode",
  "vscode-installed-linux",
  "vscode-installed-oxlint",
  "golden-plan",
  "golden",
];

function verification(full: boolean, integrations: boolean, behavior = true) {
  const outputs = Object.fromEntries(
    ["browser", "package", "vscode", "golden"].map((key) => [key, String(integrations)]),
  );

  return {
    checks: {
      result: "success" as Result,
      outputs: { ...outputs, full: String(full), behavior: String(behavior) },
    },
    "source-quality": { result: (!full && behavior ? "success" : "skipped") as Result },
    "coverage-groups": { result: (full ? "success" : "skipped") as Result },
    "coverage-platform": { result: (full ? "success" : "skipped") as Result },
    "combined-coverage": { result: (full ? "success" : "skipped") as Result },
    ...Object.fromEntries(
      integrationJobs.map((name) => [
        name,
        { result: (integrations ? "success" : "skipped") as Result },
      ]),
    ),
  } as Record<string, { result: Result; outputs?: Record<string, string> }>;
}

function aggregate(jobs: ReturnType<typeof verification>) {
  return execute(resultScript, { RESULTS: JSON.stringify(jobs) });
}

describe("verification result gate", () => {
  test("accepts successful full verification and explicitly excluded partial gates", () => {
    expect(aggregate(verification(true, true)).exitCode).toBe(0);

    expect(aggregate(verification(false, true)).exitCode).toBe(0);

    expect(aggregate(verification(false, false)).exitCode).toBe(0);

    expect(aggregate(verification(false, false, false)).exitCode).toBe(0);
  });

  test("rejects failure, cancellation, and every unexpected skip on full verification", () => {
    for (const name of Object.keys(verification(true, true))) {
      for (const result of ["failure", "cancelled", "skipped"] as const) {
        if (name === "source-quality" && result === "skipped") continue;
        const jobs = verification(true, true);

        jobs[name]!.result = result;
        const probe = aggregate(jobs);

        expect(probe.exitCode).not.toBe(0);

        expect(probe.stderr.toString()).toContain(name);
      }
    }
  });

  test("rejects selected partial skips and failures even on excluded gates", () => {
    for (const name of Object.keys(verification(false, true)).filter(
      (name) => !["coverage-groups", "coverage-platform", "combined-coverage"].includes(name),
    )) {
      const jobs = verification(false, true);

      jobs[name]!.result = "skipped";

      expect(aggregate(jobs).exitCode).not.toBe(0);
    }

    for (const name of [
      "coverage-groups",
      "coverage-platform",
      "combined-coverage",
      ...integrationJobs,
    ]) {
      for (const result of ["failure", "cancelled"] as const) {
        const jobs = verification(false, false);

        jobs[name]!.result = result;

        expect(aggregate(jobs).exitCode).not.toBe(0);
      }
    }
  });
});
