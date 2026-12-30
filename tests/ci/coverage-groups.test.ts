import { afterAll, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, win32 } from "node:path";
import {
  createCoverageArtifact,
  mergeCoverageArtifacts,
  relocateCoverageArtifact,
  seedCoverageSources,
  writeCoverageFragment,
  type CoverageArtifact,
} from "../../scripts/ci/coverage-collector.ts";
import {
  coverageFamilies,
  readCoverageGroups,
  writeCoverageGroup,
} from "../../scripts/ci/coverage-group-artifacts.ts";
import { withCoverageWorkerBuild } from "../../scripts/ci/coverage-worker-build.ts";
import { ordinaryCoverageProgress } from "../../scripts/ci/run-final-coverage.ts";

const temporaryRoots: string[] = [];
const execution = { revision: "a".repeat(40), runId: "12345", attempt: "1" };
const source = "packages/sample/src/value.ts";
const supportSource = "scripts/support.ts";
const authored = "export function value(input: number) { return input > 0 ? input : 0; }\n";
const report = "TN:sample\n".repeat(14000) + "end_of_record\n";
const boundary = "x".repeat(64 * 1024);

afterAll(() => {
  for (const root of temporaryRoots) {
    rmSync(root, { recursive: true, force: true });
  }
});

async function captures() {
  const root = mkdtempSync(join(tmpdir(), "hesperia-coverage-groups-"));

  temporaryRoots.push(root);

  const producer = join(root, "producer");
  const consumer = join(root, "consumer");
  const bundles = join(root, "bundles");

  for (const checkout of [producer, consumer]) {
    mkdirSync(join(checkout, "packages/sample/src"), { recursive: true });

    writeFileSync(join(checkout, source), authored);

    mkdirSync(join(checkout, "scripts"));

    writeFileSync(join(checkout, supportSource), "export function support() { return 3; }\n");
  }

  mkdirSync(bundles);

  const seeded = await seedCoverageSources([source, supportSource], producer);
  const originals: CoverageArtifact[] = [];

  for (const family of coverageFamilies) {
    const runId = randomUUID();
    const relativeDirectory =
      family === "native-editor"
        ? "ec"
        : family === "browser-css"
          ? "coverage/browser-css-runs"
          : "coverage/runs";
    const outputDirectory = join(producer, ".hesperia", relativeDirectory, runId);
    const seed = createCoverageArtifact({
      repoPath: producer,
      kind: "seed",
      runId,
      ownerId: "sample",
      populationFingerprint: seeded.population.fingerprint,
      population: seeded.population,
      coverage: seeded.coverage,
    });
    const hitCoverage = structuredClone(seeded.coverage);

    delete hitCoverage[resolve(producer, supportSource)];

    for (const record of Object.values(hitCoverage)) {
      for (const id of Object.keys(record.s)) record.s[id] = 1;

      for (const id of Object.keys(record.f)) record.f[id] = 1;
    }

    const hits = createCoverageArtifact({
      repoPath: producer,
      kind: "hits",
      runId,
      ownerId: "sample",
      populationFingerprint: seeded.population.fingerprint,
      sourcePopulation: seeded.population,
      coverage: hitCoverage,
    });

    for (const artifact of [seed, hits]) {
      writeCoverageFragment({
        directory: outputDirectory,
        contextId: artifact.kind,
        pid: process.pid,
        threadId: 0,
        repoPath: producer,
        artifact,
        sourcePopulation: seeded.population,
      });
    }

    writeFileSync(join(outputDirectory, "lcov.info"), report);
    writeFileSync(join(outputDirectory, "empty.log"), "");
    writeFileSync(join(outputDirectory, "boundary.log"), boundary);

    writeCoverageGroup({
      repoPath: producer,
      bundlePath: join(bundles, family),
      family,
      runId,
      outputDirectory,
      summary: {
        status: "completed",
        runId,
        outputDirectory,
        lcovPath: join(outputDirectory, "lcov.info"),
      },
      execution,
      captureSupport: (directory) => {
        for (const artifact of [seed, hits]) {
          const support = createCoverageArtifact({
            repoPath: producer,
            kind: artifact.kind,
            runId,
            ownerId: "final-coverage-driver",
            populationFingerprint: seeded.population.fingerprint,
            sourcePopulation: seeded.population,
            coverage: {
              [resolve(producer, supportSource)]: (() => {
                const record = structuredClone(seeded.coverage[resolve(producer, supportSource)]!);

                if (artifact.kind === "hits") {
                  for (const id of Object.keys(record.s)) record.s[id] = 1;

                  for (const id of Object.keys(record.f)) record.f[id] = 1;
                }

                return record;
              })(),
            },
          });

          writeCoverageFragment({
            directory,
            contextId: support.kind,
            pid: process.pid,
            threadId: 0,
            repoPath: producer,
            artifact: support,
            sourcePopulation: seeded.population,
          });
        }
      },
    });

    originals.push(seed, hits);
  }

  return { producer, consumer, bundles, originals };
}

test("group transport preserves original bytes and transform identities across checkout paths", async () => {
  const fixture = await captures();
  const groups = readCoverageGroups({
    repoPath: fixture.consumer,
    bundleRoot: fixture.bundles,
    execution,
  });

  expect(groups.map((group) => group.family).sort()).toEqual([...coverageFamilies].sort());

  for (const group of groups) {
    const artifacts = [group.outputDirectory, group.supportDirectory].flatMap((directory) =>
      readdirSync(directory)
        .filter((name) => name.endsWith(".json"))
        .map((name) => {
          const bytes = readFileSync(join(directory, name));
          const originalDirectory =
            directory === group.supportDirectory
              ? join(fixture.producer, ".hesperia/coverage/final-runs", String(group.summary.runId))
              : String(group.summary.outputDirectory);

          expect(bytes.equals(readFileSync(join(originalDirectory, name)))).toBe(true);

          return JSON.parse(bytes.toString("utf8")) as CoverageArtifact;
        }),
    );
    const relocated = artifacts.map((artifact) =>
      relocateCoverageArtifact(artifact, fixture.producer, fixture.consumer),
    );
    const merged = await mergeCoverageArtifacts({
      repoPath: fixture.consumer,
      expectedSources: [source, supportSource],
      seeds: relocated.filter((artifact) => artifact.kind === "seed"),
      fragments: relocated.filter((artifact) => artifact.kind === "hits"),
    });
    const record = merged.fileCoverageFor(resolve(fixture.consumer, source)).toJSON();

    expect(Object.values(record.s).every((count) => count > 0)).toBe(true);

    expect(Object.values(record.f)).toEqual([1]);

    const wrapperRecord = merged.fileCoverageFor(resolve(fixture.consumer, supportSource)).toJSON();

    expect(Object.values(wrapperRecord.f)).toEqual([1]);

    expect(Object.values(wrapperRecord.s).every((count) => count > 0)).toBe(true);

    expect(relocated.map((artifact) => artifact.ownerFiles)).toEqual(
      artifacts.map((artifact) => artifact.ownerFiles),
    );

    expect(relocated.map((artifact) => artifact.runId)).toEqual(
      artifacts.map((artifact) => artifact.runId),
    );

    const manifest = JSON.parse(
      readFileSync(join(fixture.bundles, group.family, "coverage-group.json"), "utf8"),
    );

    expect(manifest.files["lcov.info"]).toBe(createHash("sha256").update(report).digest("hex"));
    expect(manifest.files["empty.log"]).toBe(createHash("sha256").digest("hex"));
    expect(manifest.files["boundary.log"]).toBe(
      createHash("sha256").update(boundary).digest("hex"),
    );
    expect(readFileSync(join(group.outputDirectory, "lcov.info"), "utf8")).toBe(report);
    expect(readFileSync(join(group.outputDirectory, "boundary.log"), "utf8")).toBe(boundary);
  }

  expect(fixture.originals[0]!.coverage[resolve(fixture.producer, source)]!.path).toBe(
    resolve(fixture.producer, source),
  );
});

test("group admission rejects missing, foreign, stale, duplicate, failed, and changed evidence", async () => {
  const fixture = await captures();
  const group = join(fixture.bundles, coverageFamilies[0]!);
  const path = join(group, "coverage-group.json");
  const original = readFileSync(path, "utf8");
  const manifest = JSON.parse(original);
  const read = () =>
    readCoverageGroups({ repoPath: fixture.consumer, bundleRoot: fixture.bundles, execution });

  function rejectChange(file: string, replacement: string, message: RegExp) {
    const bytes = readFileSync(file);

    try {
      writeFileSync(file, replacement);

      expect(read).toThrow(message);
    } finally {
      writeFileSync(file, bytes);
    }
  }

  rejectChange(
    join(group, "evidence/coverage/runs", manifest.runId, "boundary.log"),
    boundary.slice(0, -1) + "!",
    /evidence changed/u,
  );

  rejectChange(
    join(group, "evidence/coverage/runs", manifest.runId, "lcov.info"),
    report.slice(0, -1) + "!",
    /evidence changed/u,
  );

  rejectChange(
    join(
      group,
      "evidence/coverage/final-runs",
      manifest.runId,
      Object.keys(manifest.supportFiles)[0]!,
    ),
    "{}",
    /evidence changed/u,
  );

  const unexpected = join(group, "unexpected.json");

  writeFileSync(unexpected, "{}");
  expect(read).toThrow(/foreign evidence/u);
  rmSync(unexpected);

  for (const change of [
    { status: "failed" },
    { execution: { ...manifest.execution, revision: "b".repeat(40) } },
    { execution: { ...manifest.execution, attempt: "2" } },
    { execution: { ...manifest.execution, runId: "999" } },
    { platform: process.platform === "win32" ? "linux" : "win32" },
    { family: coverageFamilies[1] },
  ]) {
    rejectChange(
      path,
      JSON.stringify({ ...manifest, ...change }),
      /failed, foreign, stale, or duplicated/u,
    );
  }

  rejectChange(
    path,
    JSON.stringify({
      ...manifest,
      summary: { ...manifest.summary, outputDirectory: resolve(fixture.producer, "elsewhere") },
    }),
    /escaped/u,
  );

  const parked = join(fixture.producer, "missing-group");

  renameSync(group, parked);
  expect(read).toThrow(/exactly four/u);
  renameSync(parked, group);

  expect(read()).toHaveLength(coverageFamilies.length);

  const artifact = structuredClone(fixture.originals[0]!);
  const record = Object.values(artifact.coverage)[0]!;

  record.inputSourceMap = {
    ...record.inputSourceMap!,
    sources: [resolve(fixture.producer, "../foreign.ts")],
  };

  expect(() => relocateCoverageArtifact(artifact, fixture.producer, fixture.consumer)).toThrow(
    /outside the repository/u,
  );

  writeFileSync(join(fixture.consumer, source), authored + "export const changed = true;\n");

  expect(() =>
    relocateCoverageArtifact(fixture.originals[0]!, fixture.producer, fixture.consumer),
  ).toThrow(/embedded|source content/u);
});

const ordinaryTestPath = "tests/tooling/hosting-production-http.test.ts";

interface ObservedProgress {
  readonly ordinaryCoverageProgress:
    | "file"
    | "progress"
    | "failure"
    | "file-end"
    | "creator-refusal"
    | "routing-phase";
  readonly creatorReceiptField?: string;
  readonly creatorCaptureStage?: string;
  readonly routingPhase?: string;
  readonly file: string;
  readonly frames?: readonly string[];
  readonly clipped?: boolean;
  readonly support?: unknown;
  readonly observed: number;
  readonly last?: string;
}

function collectOrdinaryProgress(paths: readonly string[] = [ordinaryTestPath]) {
  const written: string[] = [];
  const observe = ordinaryCoverageProgress(paths, (record) => {
    written.push(Buffer.from(record).toString("utf8"));

    return record.byteLength;
  });

  return {
    observe,
    written,
    observations: (): ObservedProgress[] =>
      written.map((value) => JSON.parse(value) as ObservedProgress),
  };
}

async function readObservedBytes(
  observe: ReturnType<typeof ordinaryCoverageProgress>,
  bytes: Uint8Array<ArrayBuffer>,
  chunkSize: number,
): Promise<Uint8Array<ArrayBuffer>> {
  let offset = 0;
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (offset === bytes.length) {
        controller.close();
        return;
      }

      const end = Math.min(offset + chunkSize, bytes.length);

      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
    },
  });

  return new Uint8Array(await new Response(observe(stream)).arrayBuffer());
}

test("ordinary progress reports raw colored Bun rows before EOF and preserves every byte", async () => {
  const { observe, written, observations } = collectOrdinaryProgress();
  const encoder = new TextEncoder();
  const terminal = String.fromCharCode(27);
  const title = "original café ::warning:: ##[group]";
  const nativePath = win32.normalize(ordinaryTestPath);
  const body = encoder.encode(
    `::group::${nativePath}:\r\n` +
      "(pass) plain result [1.2ms]\r\n".repeat(15) +
      `${terminal}[33m»${terminal}[0m skipped row\r\n` +
      `${terminal}[0m${terminal}[31m✗${terminal}[0m ${title}\r\n`,
  );
  const footer = encoder.encode("::endgroup::\r\n(fail) repeated summary [1ms]\n");
  const channel = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>();
  const writer = channel.writable.getWriter();
  const received = new Response(observe(channel.readable)).arrayBuffer();

  try {
    for (let index = 0; index < body.length; index++) {
      await writer.write(body.subarray(index, index + 1));
    }

    expect(observations()).toEqual([
      { ordinaryCoverageProgress: "file", file: ordinaryTestPath, observed: 0 },
      {
        ordinaryCoverageProgress: "progress",
        file: ordinaryTestPath,
        observed: 16,
        last: "» skipped row",
      },
      {
        ordinaryCoverageProgress: "failure",
        file: ordinaryTestPath,
        observed: 17,
        last: `✗ ${title}`,
      },
    ]);
    expect(written[2]).not.toContain("::warning::");
    expect(written[2]).not.toContain("##[group]");

    await writer.write(footer);
  } finally {
    await writer.close();
  }

  expect(new Uint8Array(await received)).toEqual(new Uint8Array(Buffer.concat([body, footer])));
  expect(observations().slice(3)).toEqual([
    {
      ordinaryCoverageProgress: "file-end",
      file: ordinaryTestPath,
      observed: 17,
      last: `✗ ${title}`,
    },
  ]);
});

test("ordinary progress keeps rendered readback and filters unrelated or incomplete raw records", async () => {
  const { observe, observations } = collectOrdinaryProgress();
  const renderedFailure =
    "(fail) captures only a value default import for the selected static entries route [2564.99ms]";
  const input = new TextEncoder().encode(
    `##[group]${ordinaryTestPath}:\n${renderedFailure}\n##[endgroup]\n` +
      `::group::${ordinaryTestPath}:\n✓ pass\n✎ todo\n(pending) pending\n` +
      "::error title=error::annotation\n" +
      `(fail) ${"x".repeat(1100)}\n` +
      "::endgroup::\n" +
      "::group::tests/tooling/unselected.test.ts:\n(fail) wrong fixture\n::endgroup::\n" +
      `::group::${ordinaryTestPath}:\n(fail) unterminated`,
  );

  expect(await readObservedBytes(observe, input, 103)).toEqual(input);
  expect(observations()).toEqual([
    { ordinaryCoverageProgress: "file", file: ordinaryTestPath, observed: 0 },
    {
      ordinaryCoverageProgress: "failure",
      file: ordinaryTestPath,
      observed: 1,
      last: renderedFailure,
    },
    {
      ordinaryCoverageProgress: "file-end",
      file: ordinaryTestPath,
      observed: 1,
      last: renderedFailure,
    },
    { ordinaryCoverageProgress: "file", file: ordinaryTestPath, observed: 0 },
    {
      ordinaryCoverageProgress: "file-end",
      file: ordinaryTestPath,
      observed: 2,
      last: "✎ todo",
    },
    { ordinaryCoverageProgress: "file", file: ordinaryTestPath, observed: 0 },
  ]);
});

test("ordinary progress reports only the first recognized Creator receipt field across both streams", async () => {
  const creator = "tests/tooling/create-hesperia.test.ts";
  const { observe, observations } = collectOrdinaryProgress([ordinaryTestPath, creator]);
  const encoder = new TextEncoder();
  const error =
    "error: Creator CLI coverage failed after natural child exit 1: Creator CLI child capture receipt is missing, malformed, or stale";
  const first = encoder.encode(
    `::group::${ordinaryTestPath}:\n${error} (execPath)\n::endgroup::\n` +
      `::group::${win32.normalize(creator)}:\r\n` +
      `${error} (unknownField)\r\n${error} (pid) extra\r\n` +
      `${error} (cwd)\r\n(fail) original failure\r\n::endgroup::\r\n`,
  );
  const second = encoder.encode(`##[group]${creator}:\n${error} (version)\n##[endgroup]\n`);

  expect(await readObservedBytes(observe, first, 1)).toEqual(first);
  expect(await readObservedBytes(observe, second, 17)).toEqual(second);
  expect(
    observations().filter((row) => row.ordinaryCoverageProgress === "creator-refusal"),
  ).toEqual([
    {
      ordinaryCoverageProgress: "creator-refusal",
      file: creator,
      observed: 0,
      creatorReceiptField: "cwd",
    },
  ]);
  expect(observations().filter((row) => row.ordinaryCoverageProgress === "failure")).toEqual([
    {
      ordinaryCoverageProgress: "failure",
      file: creator,
      observed: 1,
      last: "(fail) original failure",
    },
  ]);
});

test("ordinary progress attaches only a recognized stage to the first Creator capture error", async () => {
  const creator = "tests/tooling/create-hesperia.test.ts";
  const { observe, observations } = collectOrdinaryProgress([ordinaryTestPath, creator]);
  const encoder = new TextEncoder();
  const error =
    "error: Creator CLI coverage failed after natural child exit 1: Creator CLI child capture receipt is missing, malformed, or stale";
  const first = encoder.encode(
    `::group::${ordinaryTestPath}:\n${error} (captureErrors) [stage=profile]\n::endgroup::\n` +
      `::group::${win32.normalize(creator)}:\r\n` +
      `${error} (captureErrors) [stage=raw-message]\r\n` +
      `${error} (cwd) [stage=owner]\r\n` +
      `${error} (captureErrors) [stage=source-hits] extra\r\n` +
      `${error} (captureErrors) [stage=source-maps]\r\n(fail) original failure\r\n::endgroup::\r\n`,
  );
  const second = encoder.encode(
    `##[group]${creator}:\n${error} (captureErrors) [stage=source-hits]\n##[endgroup]\n`,
  );

  expect(await readObservedBytes(observe, first, 1)).toEqual(first);
  expect(await readObservedBytes(observe, second, 17)).toEqual(second);
  expect(
    observations().filter((row) => row.ordinaryCoverageProgress === "creator-refusal"),
  ).toEqual([
    {
      ordinaryCoverageProgress: "creator-refusal",
      file: creator,
      observed: 0,
      creatorReceiptField: "captureErrors",
      creatorCaptureStage: "source-maps",
    },
  ]);
  expect(observations().filter((row) => row.ordinaryCoverageProgress === "failure")).toEqual([
    {
      ordinaryCoverageProgress: "failure",
      file: creator,
      observed: 1,
      last: "(fail) original failure",
    },
  ]);
});

const routingFlowsTestPath = "tests/tooling/routing-public-flows.test.ts";
const routingFlowsMarker = "HESPERIA_ROUTING_PUBLIC_FLOWS_V1 ";

test("ordinary progress streams only ordered routing milestones from the selected file", async () => {
  const { observe, observations } = collectOrdinaryProgress([
    routingFlowsTestPath,
    ordinaryTestPath,
  ]);
  const encoder = new TextEncoder();
  const routingGroup = "::group::" + routingFlowsTestPath + ":\n";
  const start = routingFlowsMarker + "setup-start\n";
  const build = routingFlowsMarker + "build-start\n";
  const guard = routingFlowsMarker + "guard-1-start\n";
  const other = encoder.encode(
    "::group::" + ordinaryTestPath + ":\n" + start + build + guard + "::endgroup::\n",
  );

  expect(await readObservedBytes(observe, other, 5)).toEqual(other);

  const stream = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>();
  const writer = stream.writable.getWriter();
  const received = new Response(observe(stream.readable)).arrayBuffer();
  const opening = encoder.encode(
    routingGroup +
      build +
      routingFlowsMarker +
      "setup-start extra\n" +
      start +
      guard +
      start +
      build,
  );
  const ending = encoder.encode(
    "x".repeat(1025) +
      "\n" +
      routingFlowsMarker +
      "preview-ready\n" +
      "::endgroup::\n" +
      routingFlowsMarker +
      "cleanup-done\n",
  );

  try {
    for (let offset = 0; offset < opening.length; offset += 7) {
      await writer.write(opening.subarray(offset, offset + 7));
    }

    expect(
      observations().filter((row) => row.ordinaryCoverageProgress === "routing-phase"),
    ).toEqual([
      {
        ordinaryCoverageProgress: "routing-phase",
        file: routingFlowsTestPath,
        observed: 0,
        routingPhase: "setup-start",
      },
      {
        ordinaryCoverageProgress: "routing-phase",
        file: routingFlowsTestPath,
        observed: 0,
        routingPhase: "build-start",
      },
    ]);

    await writer.write(ending);
  } finally {
    await writer.close();
  }

  expect(new Uint8Array(await received)).toEqual(new Uint8Array(Buffer.concat([opening, ending])));
  expect(
    observations().filter((row) => row.ordinaryCoverageProgress === "routing-phase"),
  ).toHaveLength(2);
});

test("ordinary progress shares its record limit with routing milestones across streams", async () => {
  const { observe, observations } = collectOrdinaryProgress([
    routingFlowsTestPath,
    ordinaryTestPath,
  ]);
  const encoder = new TextEncoder();
  const otherGroup = "::group::" + ordinaryTestPath + ":\n::endgroup::\n";
  const other = encoder.encode(otherGroup.repeat(255));
  const routing = encoder.encode(
    "::group::" +
      routingFlowsTestPath +
      ":\n" +
      routingFlowsMarker +
      "setup-start\n" +
      routingFlowsMarker +
      "build-start\n::endgroup::\n",
  );

  expect(await readObservedBytes(observe, other, 407)).toEqual(other);
  expect(await readObservedBytes(observe, routing, 17)).toEqual(routing);
  expect(observations()).toHaveLength(512);
  expect(observations().slice(-2)).toEqual([
    { ordinaryCoverageProgress: "file", file: routingFlowsTestPath, observed: 0 },
    {
      ordinaryCoverageProgress: "routing-phase",
      file: routingFlowsTestPath,
      observed: 0,
      routingPhase: "setup-start",
    },
  ]);
});

test("routing distinguishes supervisor exit from either pipe ending", async () => {
  const exit = Promise.withResolvers<number>();
  const rows: Record<string, unknown>[] = [];
  const observe = ordinaryCoverageProgress(
    [routingFlowsTestPath],
    (bytes) => {
      rows.push(JSON.parse(Buffer.from(bytes).toString("utf8")));

      return bytes.length;
    },
    exit.promise,
  );
  const phases = [
    "setup-start",
    "build-start",
    "wrapper-ready",
    "prepare-enter",
    "guard-1-start",
    "guard-1-mapped",
    "guard-1-return",
    "guard-2-start",
    "guard-2-return",
    "main-start",
    "main-mapped",
  ];
  const group = "::group::" + routingFlowsTestPath + ":\n";
  const opening =
    group +
    phases.map((phase) => routingFlowsMarker + phase + "\n").join("") +
    routingFlowsMarker +
    "main-start\n" +
    routingFlowsMarker +
    "main-return extra\n";
  const input = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>();
  const writer = input.writable.getWriter();
  const received = new Response(observe(input.readable, "stderr")).text();
  const encoder = new TextEncoder();
  const ending = routingFlowsMarker + "build-refused\n(fail) original failure\n::endgroup::\n";

  try {
    await writer.write(encoder.encode(opening));

    const empty = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        controller.close();
      },
    });

    expect(await new Response(observe(empty, "stdout")).text()).toBe("");
    expect(rows.at(-1)).toMatchObject({
      ordinaryCoverageProgress: "routing-sample",
      routingPhase: "main-mapped",
      supervisor: "pending",
      stdoutEof: true,
      stderrEof: false,
    });

    exit.resolve(143);

    expect(await exit.promise).toBe(143);
    expect(rows.at(-1)).toMatchObject({
      supervisor: "nonzero",
      stdoutEof: true,
      stderrEof: false,
      elapsedMs: expect.any(Number),
    });

    await writer.write(encoder.encode(ending));
  } finally {
    await writer.close();
  }

  expect(await received).toBe(opening + ending);
  expect(rows.filter((row) => row.ordinaryCoverageProgress === "routing-sample")).toHaveLength(2);
  expect(
    rows
      .filter((row) => row.ordinaryCoverageProgress === "routing-phase")
      .map((row) => row.routingPhase),
  ).toEqual([...phases, "build-refused"]);
  expect(rows.slice(-2)).toEqual([
    {
      ordinaryCoverageProgress: "failure",
      file: routingFlowsTestPath,
      observed: 1,
      last: "(fail) original failure",
    },
    {
      ordinaryCoverageProgress: "file-end",
      file: routingFlowsTestPath,
      observed: 1,
      last: "(fail) original failure",
    },
  ]);
});

test("a throwing routing observer preserves the build refusal and restores Bun.build", async () => {
  const root = mkdtempSync(join(tmpdir(), "hesperia-coverage-groups-"));

  temporaryRoots.push(root);

  const dist = join(root, "packages/hesperia/dist");
  const originalPath = join(dist, "test.js");
  const compiledPath = join(root, "compiled.js");
  const failure = new Error("original preparation refused");
  const original = Bun.build;
  const phases: string[] = [];

  mkdirSync(dist, { recursive: true });
  writeFileSync(originalPath, authored);
  writeFileSync(compiledPath, authored);

  await expect(
    withCoverageWorkerBuild({
      repoPath: root,
      buildDirectory: root,
      projectRoot: root,
      packageNames: ["hesperia"],
      outputs: [{ originalPath, compiledPath }],

      onRoutingPhase(phase) {
        phases.push(phase);

        throw new Error("diagnostic sink closed");
      },

      async build() {
        phases.push("callback");

        throw failure;
      },
    }),
  ).rejects.toBe(failure);

  expect(phases).toEqual(["wrapper-ready", "callback"]);
  expect(Bun.build).toBe(original);
});

const conditionalCaptureTestPath = "tests/compiler/conditional-capture.test.ts";
const archivedQueryFailure =
  "(fail) ordinary generated Query rejects a projected marker before invoking its projector [1113.99ms]";
const nearbyFeedFailure =
  "(fail) ordinary generated metadata restores two Feed calls sharing one positioned Store [1345.06ms]";

test("ordinary progress attaches the archived Query locations only on their own stream", async () => {
  const creatorPath = "tests/tooling/create-hesperia.test.ts";
  const { observe, observations, written } = collectOrdinaryProgress([
    conditionalCaptureTestPath,
    creatorPath,
  ]);
  const encoder = new TextEncoder();
  const archive = String.raw`RenderFault: A source event stream cannot preserve checked call order
      at D:\a\hesperia\hesperia\packages\hesperia\dist\runtime\host.js:10190:27
      at map (native:1:11)
      at buildOrdinaryResumeCapture (D:\a\hesperia\hesperia\packages\hesperia\dist\runtime\host.js:11165:32)
      at prepareOrdinaryResumeCapture (D:\a\hesperia\hesperia\packages\hesperia\dist\runtime\host.js:11290:16)
      at renderBufferedServer (D:\a\hesperia\hesperia\packages\hosting\src\server-render.ts:50855:28)
      at D:\a\hesperia\hesperia\tests\compiler\conditional-capture.test.ts:1959:28`;
  const stderrOpening = encoder.encode(
    `::group::${win32.normalize(conditionalCaptureTestPath)}:\r\n` +
      `${archive.replaceAll("\n", "\r\n")}\r\n`,
  );
  const stderrEnding = encoder.encode(`${archivedQueryFailure}\r\n::endgroup::\r\n`);
  const stdout = encoder.encode(
    `##[group]${conditionalCaptureTestPath}:\n${nearbyFeedFailure}\n##[endgroup]\n` +
      `::group::${creatorPath}:\n` +
      "error: Creator CLI coverage failed after natural child exit 1: " +
      "Creator CLI child capture receipt is missing, malformed, or stale (cwd)\n" +
      "::endgroup::\n",
  );
  const stderr = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>();
  const stderrWriter = stderr.writable.getWriter();
  const receivedStderr = new Response(observe(stderr.readable)).arrayBuffer();

  try {
    for (let offset = 0; offset < stderrOpening.length; offset += 11) {
      await stderrWriter.write(stderrOpening.subarray(offset, offset + 11));
    }

    expect(await readObservedBytes(observe, stdout, 7)).toEqual(stdout);
    expect(observations().find((row) => row.last === archivedQueryFailure)).toBeUndefined();
    const otherFailure = observations().find(
      (row) => row.ordinaryCoverageProgress === "failure" && row.last === nearbyFeedFailure,
    );

    expect(otherFailure).toMatchObject({
      file: conditionalCaptureTestPath,
      observed: 1,
      frames: [],
    });
    expect(
      observations().find((row) => row.ordinaryCoverageProgress === "creator-refusal"),
    ).toEqual({
      ordinaryCoverageProgress: "creator-refusal",
      file: creatorPath,
      observed: 0,
      creatorReceiptField: "cwd",
    });

    for (let offset = 0; offset < stderrEnding.length; offset += 13) {
      await stderrWriter.write(stderrEnding.subarray(offset, offset + 13));
    }

    expect(
      observations().filter(
        (row) => row.ordinaryCoverageProgress === "failure" && row.last === archivedQueryFailure,
      ),
    ).toEqual([
      {
        ordinaryCoverageProgress: "failure",
        file: conditionalCaptureTestPath,
        observed: 1,
        last: archivedQueryFailure,
        frames: [
          "runtime/host.js:10190:27",
          "runtime/host.js:11165:32",
          "runtime/host.js:11290:16",
          "server-render.ts:50855:28",
          "conditional-capture.test.ts:1959:28",
        ],
        clipped: false,
      },
    ]);
    const diagnostics = written.join("");

    expect(diagnostics).not.toContain("A source event stream cannot preserve checked call order");
    expect(diagnostics).not.toContain("D:\\");
  } finally {
    await stderrWriter.close();
  }

  expect(new Uint8Array(await receivedStderr)).toEqual(
    new Uint8Array(Buffer.concat([stderrOpening, stderrEnding])),
  );
});

test.each(["result", "raw group", "rendered group"] as const)(
  "ordinary progress drops stale locations after discarding an overlong %s line",
  async (boundary) => {
    const { observe, observations } = collectOrdinaryProgress([conditionalCaptureTestPath]);
    const group = `::group::${conditionalCaptureTestPath}:\n`;
    const longText = "x".repeat(1024);
    const groupHeader = boundary === "raw group" ? "::group::" : "##[group]";
    const discarded =
      boundary === "result"
        ? `(pass) ${longText}\n`
        : `${groupHeader}tests/compiler/${longText}.test.ts:\n`;
    const unownedFrame =
      boundary === "result" ? "" : "    at step (/other/dist/runtime/async.js:4:5)\n";
    const input = new TextEncoder().encode(
      group +
        "    at step (/workspace/dist/runtime/host.js:3:4)\n" +
        discarded +
        unownedFrame +
        `${nearbyFeedFailure}\n::endgroup::\n` +
        group +
        "    at step (/workspace/dist/runtime/resume.js:9:4)\n" +
        `${archivedQueryFailure}\n::endgroup::\n`,
    );

    expect(await readObservedBytes(observe, input, 31)).toEqual(input);

    const failures = observations().filter((row) => row.ordinaryCoverageProgress === "failure");
    const afterDiscard = failures.find((row) => row.last === nearbyFeedFailure);

    expect(afterDiscard).toMatchObject({ file: conditionalCaptureTestPath, observed: 1 });

    if (boundary === "result") expect(afterDiscard).toMatchObject({ frames: [], clipped: true });
    else expect(afterDiscard?.frames).toBeUndefined();

    expect(failures.filter((row) => row.last === archivedQueryFailure)).toEqual([
      {
        ordinaryCoverageProgress: "failure",
        file: conditionalCaptureTestPath,
        observed: 1,
        last: archivedQueryFailure,
        frames: ["runtime/resume.js:9:4"],
        clipped: false,
      },
    ]);
  },
);

const supportMarker = "HESPERIA_SUPPORT_RESUME_V1 ";
const supportAbsentTitle =
  "a page adopts the existing Support Channel and leaves it live after unmount";
const supportCommittedTitle =
  "an already active empty Support call keeps its absence over a committed server value";
const supportAbsent = {
  serverBase: "absent",
  stage: "checking",
  initial: "empty",
  readerSamples: ["empty", "7"],
  readerTruncated: true,
  readerUnavailable: false,
  subscriptionSamples: ["7"],
  subscriptionTruncated: false,
  receiverAvailable: "yes",
  receiverValue: "7",
  dom: "empty",
  sameOutput: "yes",
};
const supportCommitted = {
  ...supportAbsent,
  serverBase: "committed",
  initial: "8",
  readerSamples: [],
  readerTruncated: false,
  readerUnavailable: true,
  subscriptionSamples: [],
  receiverAvailable: "no",
  receiverValue: "empty",
  dom: "8",
};

test("ordinary progress relays the two original Support failures on their own pipes", async () => {
  const { observe, observations, written } = collectOrdinaryProgress([conditionalCaptureTestPath]);
  const encoder = new TextEncoder();
  const absentFailure = `(fail) ${supportAbsentTitle} [565.82ms]`;
  const committedFailure = `(fail) ${supportCommittedTitle} [0.54s]`;
  const stderrStart = encoder.encode(
    `::group::${win32.normalize(conditionalCaptureTestPath)}:\r\n` +
      `${supportMarker}${JSON.stringify(supportAbsent)}\n`,
  );
  const stderrEnd = encoder.encode(`${absentFailure}\r\n::endgroup::\r\n`);
  const stdout = encoder.encode(
    `##[group]${conditionalCaptureTestPath}:\n${absentFailure}\n` +
      `${supportMarker}${JSON.stringify(supportCommitted)}\n` +
      `${committedFailure}\n##[endgroup]\n`,
  );
  const stderr = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>();
  const writer = stderr.writable.getWriter();
  const received = new Response(observe(stderr.readable)).arrayBuffer();

  try {
    for (let offset = 0; offset < stderrStart.length; offset += 9) {
      await writer.write(stderrStart.subarray(offset, offset + 9));
    }

    expect(await readObservedBytes(observe, stdout, 11)).toEqual(stdout);
    expect(observations().filter((row) => row.ordinaryCoverageProgress === "failure")).toEqual([
      {
        ordinaryCoverageProgress: "failure",
        file: conditionalCaptureTestPath,
        observed: 1,
        last: absentFailure,
      },
      {
        ordinaryCoverageProgress: "failure",
        file: conditionalCaptureTestPath,
        observed: 2,
        last: committedFailure,
        support: supportCommitted,
      },
    ]);

    for (let offset = 0; offset < stderrEnd.length; offset += 13) {
      await writer.write(stderrEnd.subarray(offset, offset + 13));
    }

    expect(
      observations()
        .filter((row) => row.ordinaryCoverageProgress === "failure")
        .at(-1),
    ).toEqual({
      ordinaryCoverageProgress: "failure",
      file: conditionalCaptureTestPath,
      observed: 1,
      last: absentFailure,
      support: supportAbsent,
    });
    expect(written.join("")).not.toContain(supportMarker);
  } finally {
    await writer.close();
  }

  expect(new Uint8Array(await received)).toEqual(
    new Uint8Array(Buffer.concat([stderrStart, stderrEnd])),
  );
});

const absentSupportLine = `${supportMarker}${JSON.stringify(supportAbsent)}\n`;

test.each([
  ["a mismatched server base", `${supportMarker}${JSON.stringify(supportCommitted)}\n`],
  ["a duplicate line", absentSupportLine.repeat(2)],
  ["an intervening result", `${absentSupportLine}(pass) other test [1ms]\n`],
  ["an overlong intervening result", `${absentSupportLine}(pass) ${"x".repeat(1024)}\n`],
  ["a new file group", `${absentSupportLine}::group::${conditionalCaptureTestPath}:\n`],
  ["noncanonical JSON", `${supportMarker}${JSON.stringify(supportAbsent)} \n`],
  ["an oversized marker", `${supportMarker}${" ".repeat(512)}${JSON.stringify(supportAbsent)}\n`],
  [
    "an extra field",
    `${supportMarker}${JSON.stringify({ ...supportAbsent, privateText: "omitted" })}\n`,
  ],
  [
    "an unavailable reader with samples",
    `${supportMarker}${JSON.stringify({ ...supportAbsent, readerUnavailable: true })}\n`,
  ],
  [
    "too many reader samples",
    `${supportMarker}${JSON.stringify({ ...supportAbsent, readerSamples: Array(5).fill("7") })}\n`,
  ],
  [
    "an unrecognized sample",
    `${supportMarker}${JSON.stringify({ ...supportAbsent, readerSamples: ["omitted"] })}\n`,
  ],
] as const)("ordinary progress refuses Support attribution after %s", async (_label, prelude) => {
  const { observe, observations, written } = collectOrdinaryProgress([conditionalCaptureTestPath]);
  const failure = `(fail) ${supportAbsentTitle} [565.82ms]`;
  const input = new TextEncoder().encode(
    `::group::${conditionalCaptureTestPath}:\n${prelude}${failure}\n::endgroup::\n`,
  );

  expect(await readObservedBytes(observe, input, 17)).toEqual(input);

  const failures = observations().filter((row) => row.ordinaryCoverageProgress === "failure");

  expect(failures).toHaveLength(1);
  expect(failures[0]).toMatchObject({ file: conditionalCaptureTestPath, last: failure });
  expect(failures[0]?.support).toBeUndefined();
  expect(written.join("")).not.toContain("omitted");
});

test("ordinary progress limits GraphQL failure frames to the selected test file", async () => {
  const file = "tests/data/graphql.integration.test.ts";
  const absolute = resolve(import.meta.dir, "../..", file).replaceAll("\\", "/");
  const windows = absolute.replaceAll("/", "\\");
  const { observe, observations, written } = collectOrdinaryProgress([file, ordinaryTestPath]);
  const frame = (path: string, line: number) => `      at <anonymous> (${path}:${line}:25)\r\n`;
  const header = `::group::${win32.normalize(file)}:\r\n`;
  const input = new TextEncoder().encode(
    header +
      frame(absolute, 1) +
      "(pass) preceding result\r\n" +
      "error: private error text\r\n" +
      frame(`/other/${file}`, 2) +
      frame(`D:\\other\\${win32.normalize(file)}`, 3) +
      frame(absolute + ".bak", 4) +
      frame(absolute, 0) +
      frame(absolute, 1_000_000_000) +
      frame(windows, 1946) +
      frame(absolute, 1946) +
      "(fail) deferred completion\r\n" +
      frame(absolute, 5) +
      "::endgroup::\r\n" +
      `##[group]${ordinaryTestPath}:\n` +
      frame(absolute, 6) +
      "(fail) foreign group\n##[endgroup]\n" +
      `##[group]${file}:\n` +
      "(fail) no location\n" +
      frame(absolute, 7) +
      "x".repeat(1025) +
      "\n(fail) discarded line\n" +
      Array.from({ length: 7 }, (_, index) => frame(absolute, 100 + index)).join("") +
      "✗ bounded failure\n##[endgroup]\n",
  );

  expect(await readObservedBytes(observe, input, 7)).toEqual(input);
  const rows = observations();
  const failures = rows.filter((row) => row.ordinaryCoverageProgress === "failure");

  expect(failures).toHaveLength(5);
  expect(failures[0]).toMatchObject({
    file,
    observed: 2,
    frames: ["graphql.integration.test.ts:1946"],
    clipped: false,
  });
  expect(failures[1]?.frames).toBeUndefined();
  expect(failures[2]).toMatchObject({ frames: [], clipped: false });
  expect(failures[3]).toMatchObject({ frames: [], clipped: true });
  expect(failures[4]).toMatchObject({
    frames: Array.from({ length: 6 }, (_, index) => `graphql.integration.test.ts:${100 + index}`),
    clipped: true,
  });
  expect(rows.filter((row) => row.frames !== undefined)).toHaveLength(4);
  expect(written.join("")).not.toContain("private error text");
  expect(written.join("")).not.toContain("<anonymous>");
  expect(written.join("")).not.toContain("1946:25");
});

test("ordinary progress shares its bounded record budget across both stream readers", async () => {
  const { observe, observations } = collectOrdinaryProgress();
  const input = new TextEncoder().encode(
    `::group::${ordinaryTestPath}:\n` + "(fail) measured row\n".repeat(300) + "::endgroup::\n",
  );

  expect(await readObservedBytes(observe, input, 257)).toEqual(input);
  expect(observations()).toHaveLength(302);
  expect(await readObservedBytes(observe, input, 71)).toEqual(input);
  expect(observations()).toHaveLength(512);
  expect(observations().at(-1)).toEqual({
    ordinaryCoverageProgress: "failure",
    file: ordinaryTestPath,
    observed: 209,
    last: "(fail) measured row",
  });
});

test.each(["throw", "short write"] as const)(
  "ordinary progress leaves raw streams intact when the log sink reports %s",
  async (mode) => {
    let writes = 0;
    const observe = ordinaryCoverageProgress([ordinaryTestPath], (record) => {
      writes++;

      if (mode === "throw") throw new Error("diagnostic sink closed");

      return record.byteLength - 1;
    });
    const input = new TextEncoder().encode(
      `::group::${ordinaryTestPath}:\n(fail) original error row\n::endgroup::\n`,
    );

    expect(await readObservedBytes(observe, input, 7)).toEqual(input);
    expect(await readObservedBytes(observe, input, 19)).toEqual(input);
    expect(writes).toBe(1);
  },
);

test("ordinary progress preserves the original stream error", async () => {
  const { observe, observations } = collectOrdinaryProgress();
  const failure = new Error("original pipe error");
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.error(failure);
    },
  });

  await expect(new Response(observe(source)).arrayBuffer()).rejects.toBe(failure);
  expect(observations()).toEqual([]);
});
