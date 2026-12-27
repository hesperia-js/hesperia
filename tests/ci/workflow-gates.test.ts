import assert from "node:assert/strict";
import { describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const workflow = Bun.YAML.parse(
  await Bun.file(new URL("../../.github/workflows/verify.yml", import.meta.url)).text(),
) as {
  jobs: Record<string, { steps: { name?: string; run?: string; env?: Record<string, string> }[] }>;
};

function workflowScript(
  job: string,
  name: string,
  env: Record<string, string>,
  condition?: string,
) {
  const steps = workflow.jobs[job]?.steps.filter((step) => step.name === name);

  assert.equal(steps?.length, 1, `Expected one workflow gate: ${name}`);

  const run = steps[0]?.run;

  assert.ok(run, `Missing executable workflow gate: ${name}`);

  assert.deepEqual(steps[0], { name, ...(condition ? { if: condition } : {}), env, run });

  const match = /^bun -e '\s*([\s\S]*?)\s*'\s*$/.exec(run);

  assert.ok(match?.[1], `Expected an inline Bun gate: ${name}`);

  return { script: match[1], key: Object.keys(env)[0]! };
}

const branchGate = workflowScript(
  "checks",
  "Check repository branch name",
  { HESPERIA_HEAD_BRANCH: "${{ github.event.pull_request.head.ref }}" },
  "github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository",
);
const resultGate = workflowScript("result", "Require every selected verification job", {
  RESULTS: "${{ toJSON(needs) }}",
});
const scopeExpression = workflow.jobs.checks!.steps.find(
  (step) => step.name === "Resolve verification scope",
)!.env!.FULL!;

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

type GateCase = { input: string; error: string | null };

async function checkGate({ script, key }: ReturnType<typeof workflowScript>, cases: GateCase[]) {
  async function execute(input: string) {
    const child = Bun.spawn([process.execPath, "-e", script], {
      cwd: root,
      env: { ...process.env, [key]: input },
      stdout: "ignore",
      stderr: "pipe",
    });
    const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);

    return { code, stderr };
  }

  const allowed = cases.find(({ error }) => error === null);
  const denied = cases.find(({ error }) => error !== null);

  assert.ok(allowed && denied?.error);

  const [accepted, rejected] = await Promise.all([execute(allowed.input), execute(denied.input)]);

  expect(accepted.code, accepted.stderr).toBe(0);

  expect(rejected.code, rejected.stderr).toBe(1);

  expect(rejected.stderr).toContain(denied.error);

  const runner = `
    const { script, key, inputs } = await Bun.stdin.json();
    const source = new Blob([script], { type: "text/javascript" });
    const errors = [];

    for (const input of inputs) {
      process.env[key] = input;
      const url = URL.createObjectURL(source);

      try {
        await import(url);
        errors.push(null);
      } catch (error) {
        if (error.code !== "ERR_ASSERTION") throw error;
        errors.push(error.message);
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    console.log(JSON.stringify(errors));
  `;
  const rows = [...cases, allowed];
  const inputs = rows.map(({ input }) => input);
  const probe = Bun.spawnSync([process.execPath, "-e", runner], {
    cwd: root,
    stdin: Buffer.from(JSON.stringify({ script, key, inputs })),
    stdout: "pipe",
    stderr: "pipe",
  });

  expect(probe.exitCode, probe.stderr.toString()).toBe(0);

  const errors = JSON.parse(probe.stdout.toString());

  expect(errors).toHaveLength(rows.length);

  for (const [index, { input, error }] of rows.entries()) {
    if (error === null) expect(errors[index], input).toBeNull();
    else expect(errors[index], input).toContain(error);
  }
}

test.concurrent("repository branch gate checks names and the authored release version", async () => {
  const { version } = await Bun.file(new URL("../../package.json", import.meta.url)).json();

  await checkGate(branchGate, [
    ...[`release/${version}`, "feature/compiler", "feature/compiler/scopes", "fix/hotfix"].map(
      (input) => ({ input, error: null }),
    ),
    ...["main", "feature/", "fix/", "hotfix/parser"].map((input) => ({
      input,
      error: "Use feature/<name>, fix/<name>, or release/<VERSION> for repository branches",
    })),
    ...["v1.0.0", "01.0.0", "1.0.0+build"].map((invalid) => ({
      input: `release/${invalid}`,
      error: `Expected a stable, alpha, beta, or rc version without build metadata: ${invalid}`,
    })),
    {
      input: `release/${version === "999.0.0" ? "998.0.0" : "999.0.0"}`,
      error: "The release branch version must match package.json",
    },
  ]);
});

type Result = "success" | "failure" | "cancelled" | "skipped";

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
      ["browser", "package", "vscode", "golden-plan", "golden"].map((name) => [
        name,
        { result: (integrations ? "success" : "skipped") as Result },
      ]),
    ),
  } as Record<string, { result: Result; outputs?: Record<string, string> }>;
}

test.concurrent("verification result gate checks successful, failed, cancelled and skipped jobs in full and partial runs", async () => {
  const cases: GateCase[] = [
    verification(true, true),
    verification(false, true),
    verification(false, false),
    verification(false, false, false),
  ].map((jobs) => ({ input: JSON.stringify(jobs), error: null }));

  function reject(
    jobs: ReturnType<typeof verification>,
    name: string,
    result: Exclude<Result, "success">,
  ) {
    jobs[name]!.result = result;

    cases.push({
      input: JSON.stringify(jobs),
      error: `${name} must succeed when selected; received ${result}`,
    });
  }

  for (const name of Object.keys(verification(true, true))) {
    for (const result of ["failure", "cancelled", "skipped"] as const) {
      if (name === "source-quality" && result === "skipped") continue;

      reject(verification(true, true), name, result);
    }
  }

  for (const name of Object.keys(verification(false, true)).filter(
    (name) => !["coverage-groups", "coverage-platform", "combined-coverage"].includes(name),
  )) {
    reject(verification(false, true), name, "skipped");
  }

  for (const name of [
    "coverage-groups",
    "coverage-platform",
    "combined-coverage",
    "browser",
    "package",
    "vscode",
    "golden-plan",
    "golden",
  ]) {
    for (const result of ["failure", "cancelled"] as const) {
      reject(verification(false, false), name, result);
    }
  }

  await checkGate(resultGate, cases);
});
