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
import { ordinaryCoverageProgress } from "../../scripts/ci/run-final-coverage.ts";
import { classifyCreatorCallbackExit } from "../../scripts/ci/coverage-installed-cli.ts";
import {
  classifyCreatorCliExitProbe,
  classifyCreatorCliInterrupt,
  classifyCreatorCliProbe,
} from "../tooling/create-hesperia-conpty-helper.ts";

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
  readonly creatorCancellation?: string;
  readonly creatorArmProbe?: string;
  readonly creatorCallbackExit?: string;
  readonly creatorReceiptField?: string;
  readonly creatorCaptureStage?: string;
  readonly creatorSourceSet?: {
    invocation: number;
    command: string;
    sourceIndex: number;
    reason: string;
  };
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

test("Creator ConPTY interrupt evidence binds the checked CLI and fallback sample", () => {
  const nonce = "527de90a-b2c6-447d-8180-9ea929dac5d3";
  const invocation = "creator-cli-1-ac194038-ff37-4b97-80b8-a1c97f112183";
  const parent = {
    invocationId: invocation,
    wrapperNonce: nonce,
    runId: "12345",
    parentPid: 10,
    childPid: 20,
    command: "admitted",
    inherited: true,
    exitCode: 1,
  };
  const callback = { nonce, parentPid: 10, pid: 20, installerPid: 30, signal: "SIGINT" };
  const input = {
    invocation,
    nonce,
    runId: "12345",
    wrapperPid: 10,
    exitCode: 1,
    fallback: "saw-etx",
    parent,
    callback,
    sample: { ...callback },
    ambiguous: false,
  };

  expect(classifyCreatorCliInterrupt(input)).toBe("before-fallback-exit");
  expect(classifyCreatorCliInterrupt({ ...input, sample: undefined })).toBe(
    "observed-order-unknown",
  );

  for (const refusal of [
    { callback: undefined, sample: undefined },
    { callback: null },
    { callback: { ...callback, signal: "SIGTERM" } },
    { callback: { ...callback, nonce: invocation } },
    { callback: { ...callback, pid: 21 } },
    { callback: { ...callback, parentPid: 11 } },
    { callback: { ...callback, installerPid: 20 } },
    { callback: { ...callback, raw: "unapproved" } },
    { parent: { ...parent, invocationId: nonce } },
    { parent: { ...parent, runId: "54321" } },
    { parent: { ...parent, command: "metadata" } },
    { parent: { ...parent, inherited: false } },
    { parent: { ...parent, exitCode: 130 } },
    { parent: { ...parent, parentPid: 11 } },
    { sample: null },
    { sample: { ...callback, installerPid: 31 } },
    { sample: { ...callback, pid: 21 } },
    { sample: { ...callback, nonce: invocation } },
    { ambiguous: true },
    { fallback: "fired" },
  ]) {
    expect(classifyCreatorCliInterrupt({ ...input, ...refusal })).toBe("unknown");
  }

  const arm = { nonce, parentPid: 10, pid: 20, installerPid: 30 };
  const loc = { start: { line: 226, column: 34 }, end: { line: 226, column: 48 } };
  const cli = {
    f: { "14": 1 },
    fnMap: { "14": { name: "(anonymous_14)", decl: loc, loc } },
    inputSourceMap: {
      version: 3,
      sources: ["cli.ts"],
      names: [],
      mappings: "",
      sourcesContent: ["\n".repeat(225) + '  const onInterrupt = (): void => stop("SIGINT");'],
    },
  };
  const snapshot = { nonce, installerSpawns: 1, installerPid: 30, write: "write-threw" };
  const checkedExitParent = {
    ...parent,
    fragment: `12345-bun-tests-${invocation}-hits-20-0-cb01b8bb.json`,
    sha256: "a".repeat(64),
  };

  for (const verdict of ["write-succeeded", "write-threw", "predicate-refused"] as const) {
    const observed = classifyCreatorCallbackExit(cli, { ...snapshot, write: verdict }, nonce);

    expect(observed).toEqual({ nonce, installerPid: 30, verdict });
    expect(
      classifyCreatorCliExitProbe({
        ...input,
        arm,
        parent: { ...checkedExitParent, callbackExit: observed },
        ambiguous: verdict === "write-threw",
      }),
    ).toBe(verdict);
  }

  expect(
    classifyCreatorCallbackExit(
      { ...cli, f: { "14": 0 } },
      { ...snapshot, write: "unobserved" },
      nonce,
    ),
  ).toEqual({ nonce, installerPid: 30, verdict: "hook-unobserved" });
  expect(
    classifyCreatorCallbackExit(cli, { ...snapshot, write: "unobserved" }, nonce)?.verdict,
  ).toBe("unknown");
  expect(classifyCreatorCallbackExit({ ...cli, f: { "14": 0 } }, snapshot, nonce)?.verdict).toBe(
    "unknown",
  );
  expect(classifyCreatorCallbackExit({ ...cli, fnMap: {} }, snapshot, nonce)?.verdict).toBe(
    "unknown",
  );
  expect(
    classifyCreatorCallbackExit(cli, { ...snapshot, installerSpawns: 2 }, nonce),
  ).toBeUndefined();
  expect(
    classifyCreatorCallbackExit(cli, { ...snapshot, nonce: invocation }, nonce),
  ).toBeUndefined();

  for (const end of [undefined, null, { line: 227, column: 48 }, { line: 226, column: 49 }]) {
    const callback = {
      ...cli.fnMap["14"],
      loc: { start: loc.start, ...(end === undefined ? {} : { end }) },
    };
    const result = classifyCreatorCallbackExit(
      { ...cli, fnMap: { "14": callback } },
      snapshot,
      nonce,
    );

    expect(result).toEqual({ nonce, installerPid: 30, verdict: "unknown" });
  }

  const exitEvidence = { nonce, installerPid: 30, verdict: "write-threw" };

  expect(
    classifyCreatorCliExitProbe({
      ...input,
      arm,
      parent: { ...parent, callbackExit: exitEvidence },
    }),
  ).toBe("unknown");

  for (const bad of [
    {},
    { ...exitEvidence, nonce: invocation },
    { ...exitEvidence, installerPid: 31 },
    { ...exitEvidence, raw: "unapproved" },
  ]) {
    expect(
      classifyCreatorCliExitProbe({
        ...input,
        arm,
        parent: { ...checkedExitParent, callbackExit: bad },
      }),
    ).toBe("unknown");
  }

  expect(
    classifyCreatorCliExitProbe({
      ...input,
      arm,
      parent: { ...checkedExitParent, childPid: 21, callbackExit: exitEvidence },
    }),
  ).toBe("unknown");
  const armed = { ...input, arm };

  expect(classifyCreatorCliProbe(armed)).toEqual({
    interrupt: "before-fallback-exit",
    probe: "armed-matched",
  });
  expect(classifyCreatorCliProbe({ ...armed, sample: undefined })).toEqual({
    interrupt: "observed-order-unknown",
    probe: "armed-matched",
  });

  const missing = { ...armed, callback: undefined, sample: undefined };

  expect(classifyCreatorCliProbe(missing)).toEqual({
    interrupt: "unknown",
    probe: "armed-missing",
  });

  for (const badArm of [
    undefined,
    null,
    { ...arm, nonce: invocation },
    { ...arm, pid: 21 },
    { ...arm, parentPid: 11 },
    { ...arm, installerPid: 20 },
    { ...arm, raw: "unapproved" },
  ]) {
    expect(classifyCreatorCliProbe({ ...missing, arm: badArm })).toEqual({
      interrupt: "unknown",
      probe: "arm-unconfirmed",
    });
  }

  for (const refused of [
    { callback: null, sample: undefined },
    { callback: undefined },
    { arm: { ...arm, installerPid: 31 } },
    { callback: { ...callback, nonce: invocation } },
    { sample: { ...callback, pid: 21 } },
  ]) {
    expect(classifyCreatorCliProbe({ ...armed, ...refused })).toEqual({
      interrupt: "unknown",
      probe: "armed-rejected",
    });
  }

  for (const refused of [
    { ambiguous: true },
    { parent: undefined },
    { parent: { ...parent, exitCode: 130 } },
  ]) {
    expect(classifyCreatorCliProbe({ ...armed, ...refused })).toEqual({
      interrupt: "unknown",
      probe: "unknown",
    });
  }
});

function creatorCancellationFixture() {
  const creator = "tests/tooling/create-hesperia.test.ts";
  const title = "cancels an explicit Elysia JSON install after the local postinstall starts";
  const fields =
    "readyAttempt=1 etx=one watchError=0 deadline=0 receipt=match signal=seen result=1 failure=0 " +
    "cli=1 cliSettlement=natural-1 out=1 err=1 wrapper=ok terminal=ok closed=1 handle=1 closeError=0 finish=1 errors=0";
  const marker = "HESPERIA_CREATOR_CANCEL_V1 " + fields + "\r\n";
  const start = "::group::" + creator + ":\n" + "(pass) prior\n".repeat(8);
  const failure = "(fail) " + title + " [8517.83ms]\n";

  return { creator, fields, marker, start, failure };
}

test("ordinary progress pairs a bounded Creator cancellation observation with its failure", async () => {
  const { creator, fields, marker, start, failure } = creatorCancellationFixture();
  const encoder = new TextEncoder();
  const { observe, observations } = collectOrdinaryProgress([creator]);
  const bytes = encoder.encode(
    start + marker + failure + "::endgroup::\n" + start + marker + failure + "::endgroup::\n",
  );

  expect(await readObservedBytes((stream) => observe(stream, "stderr"), bytes, 1)).toEqual(bytes);
  expect(observations().filter((row) => row.ordinaryCoverageProgress === "failure")).toEqual(
    Array.from({ length: 2 }, () => ({
      ordinaryCoverageProgress: "failure",
      file: creator,
      observed: 9,
      last: failure.trim(),
      creatorCancellation: fields,
    })),
  );

  const details = "signals=0 outcome=install-9 retirement=complete fallback=saw-etx";
  const extended = marker
    .replace("HESPERIA_CREATOR_CANCEL_V1", "HESPERIA_CREATOR_CANCEL_V2")
    .replace("signal=seen", "signal=none")
    .replace("errors=0", "errors=1 " + details);

  const unclassified = extended.replace(
    details,
    "signals=0 outcome=unknown retirement=unknown fallback=unknown",
  );
  const refused = unclassified
    .replace("result=1 failure=0 cli=1 ", "result=0 failure=1 cli=absent ")
    .replace("out=1 err=1 wrapper=ok terminal=ok", "out=0 err=0 wrapper=other terminal=other")
    .replace("finish=1 errors=1", "finish=0 errors=5");
  const timedOut = unclassified
    .replace("readyAttempt=1 etx=one", "readyAttempt=0 etx=absent")
    .replace("deadline=0", "deadline=1")
    .replace("errors=1", "errors=3")
    .replace("fallback=unknown", "fallback=fired");
  const noReceipt = timedOut
    .replace("receipt=match signal=none", "receipt=absent signal=missing")
    .replace(
      "result=1 failure=0 cli=1 cliSettlement=natural-1",
      "result=0 failure=0 cli=absent cliSettlement=unavailable",
    )
    .replace("out=1 err=1", "out=0 err=0")
    .replace("signals=0", "signals=unknown");

  for (const example of [
    extended,
    extended.replace("install-9", "install-1").replace("saw-etx", "fired"),
    extended
      .replace("signal=none", "signal=seen")
      .replace("signals=0", "signals=1")
      .replace("install-9", "install-other")
      .replace("retirement=complete", "retirement=incomplete"),
    extended.replace("install-9", "failed").replace("saw-etx", "unknown"),
    extended
      .replace("cli=1 cliSettlement=natural-1", "cli=130 cliSettlement=natural-130")
      .replace("install-9", "cancelled"),
    unclassified,
    unclassified.replace("cli=1 cliSettlement=natural-1", "cli=130 cliSettlement=natural-130"),
    unclassified.replace("cli=1 cliSettlement=natural-1", "cli=other cliSettlement=natural-other"),
    unclassified.replace("natural-1", "direct-unobserved"),
    refused,
    refused.replace("natural-1", "natural-130"),
    refused.replace("natural-1", "natural-other"),
    refused.replace("natural-1", "signal-int"),
    refused.replace("natural-1", "signal-other"),
    refused.replace("natural-1", "rejected"),
    refused.replace("natural-1", "unavailable"),
    refused.replace("natural-1", "direct-unobserved"),
    timedOut,
    noReceipt,
    noReceipt.replace("receipt=absent", "receipt=foreign"),
    extended.replace("fallback=saw-etx", "fallback=unknown"),
  ]) {
    const control = collectOrdinaryProgress([creator]);
    const input = encoder.encode(start + example + failure);

    expect(
      await readObservedBytes((stream) => control.observe(stream, "stderr"), input, 1),
    ).toEqual(input);
    expect(
      control.observations().find((row) => row.ordinaryCoverageProgress === "failure")
        ?.creatorCancellation,
    ).toBe(example.trim().slice("HESPERIA_CREATOR_CANCEL_V2 ".length));
  }

  const v3 = (record: string, consoleInput: string) =>
    record
      .replace("HESPERIA_CREATOR_CANCEL_V2", "HESPERIA_CREATOR_CANCEL_V3")
      .replace("\r\n", " consoleInput=" + consoleInput + "\r\n");

  for (const example of [
    v3(extended, "processed"),
    v3(extended, "unprocessed"),
    v3(refused, "absent"),
    v3(refused, "unknown"),
    v3(noReceipt, "unknown"),
    v3(noReceipt.replace("receipt=absent", "receipt=foreign"), "unknown"),
  ]) {
    const control = collectOrdinaryProgress([creator]);
    const input = encoder.encode(start + example + failure);

    expect(
      await readObservedBytes((stream) => control.observe(stream, "stderr"), input, 1),
    ).toEqual(input);
    expect(
      control.observations().find((row) => row.ordinaryCoverageProgress === "failure")
        ?.creatorCancellation,
    ).toBe(example.trim().slice("HESPERIA_CREATOR_CANCEL_V3 ".length));
  }

  const v4 = (record: string, cliInterrupt: string) =>
    v3(record, "processed")
      .replace("HESPERIA_CREATOR_CANCEL_V3", "HESPERIA_CREATOR_CANCEL_V4")
      .replace("\r\n", " cliInterrupt=" + cliInterrupt + "\r\n");

  for (const example of [
    v4(extended, "before-fallback-exit"),
    v4(unclassified, "observed-order-unknown"),
    v4(refused, "unknown"),
    v4(noReceipt, "unknown").replace("consoleInput=processed", "consoleInput=unknown"),
  ]) {
    const control = collectOrdinaryProgress([creator]);
    const input = encoder.encode(start + example + failure);

    expect(
      await readObservedBytes((stream) => control.observe(stream, "stderr"), input, 1),
    ).toEqual(input);
    expect(
      control.observations().find((row) => row.ordinaryCoverageProgress === "failure")
        ?.creatorCancellation,
    ).toBe(example.trim().slice("HESPERIA_CREATOR_CANCEL_V4 ".length));
  }

  const probeLine = (state: string) => "HESPERIA_CREATOR_ARM_PROBE " + state + "\r\n";
  const unknownV4 = v4(extended, "unknown");
  const matchedV4 = v4(extended, "before-fallback-exit");
  const otherFile = start.replace(creator, "other.test.ts");

  for (const [v4Line, state] of [
    [unknownV4, "arm-unconfirmed"],
    [unknownV4, "armed-missing"],
    [unknownV4, "armed-rejected"],
    [matchedV4, "armed-matched"],
  ] as const) {
    const control = collectOrdinaryProgress([creator]);
    const input = encoder.encode(start + v4Line + probeLine(state) + failure);

    expect(
      await readObservedBytes((stream) => control.observe(stream, "stderr"), input, 1),
    ).toEqual(input);
    expect(
      control.observations().find((row) => row.ordinaryCoverageProgress === "failure"),
    ).toMatchObject({
      creatorCancellation: v4Line.trim().slice("HESPERIA_CREATOR_CANCEL_V4 ".length),
      creatorArmProbe: state,
    });
  }

  for (const [v4Line, probe, channel, scope, terminal] of [
    [unknownV4, probeLine("armed-matched"), "stderr", start, failure],
    [matchedV4, probeLine("armed-missing"), "stderr", start, failure],
    [unknownV4, probeLine("unapproved/raw"), "stderr", start, failure],
    [unknownV4, probeLine("armed-missing").repeat(2), "stderr", start, failure],
    [unknownV4, "unrelated\n" + probeLine("armed-missing"), "stderr", start, failure],
    [unknownV4, probeLine("armed-missing"), "stdout", start, failure],
    [unknownV4, probeLine("armed-missing"), "stderr", otherFile, failure],
    [unknownV4, probeLine("armed-missing"), "stderr", start, "(fail) wrong title\n"],
    [unknownV4, probeLine("armed-missing"), "stderr", start + "(pass) extra\n", failure],
    [v4(refused, "unknown"), probeLine("armed-missing"), "stderr", start, failure],
    [extended, probeLine("armed-missing"), "stderr", start, failure],
  ] as const) {
    const control = collectOrdinaryProgress([creator]);
    const input = encoder.encode(scope + v4Line + probe + terminal);

    expect(await readObservedBytes((stream) => control.observe(stream, channel), input, 1)).toEqual(
      input,
    );
    expect(control.observations().some((row) => row.creatorArmProbe !== undefined)).toBe(false);

    if (scope === start && channel === "stderr" && terminal === failure) {
      const fields = v4Line.trim().replace(/^HESPERIA_CREATOR_CANCEL_V[24] /u, "");

      expect(
        control.observations().find((row) => row.ordinaryCoverageProgress === "failure")
          ?.creatorCancellation,
      ).toBe(fields);
    }
  }

  for (const [v4Line, suffix, expected] of [
    [unknownV4, "hook-unobserved", "hook-unobserved"],
    [unknownV4, "predicate-refused", "predicate-refused"],
    [unknownV4, "write-threw", "write-threw"],
    [unknownV4, "write-succeeded", "write-succeeded"],
    [unknownV4, "unknown", "unknown"],
    [unknownV4, "exit-unavailable", "exit-unavailable"],
    [matchedV4, "write-threw", undefined],
    [unknownV4, "write-threw exit=write-succeeded", undefined],
    [unknownV4, "unapproved/path", undefined],
  ] as const) {
    const control = collectOrdinaryProgress([creator]);
    const arm = v4Line === matchedV4 ? "armed-matched" : "armed-missing";
    const evidence = probeLine(arm).replace("\r\n", " exit=" + suffix + "\r\n");
    const input = encoder.encode(start + v4Line + evidence + failure);

    expect(
      await readObservedBytes((stream) => control.observe(stream, "stderr"), input, 1),
    ).toEqual(input);

    const row = control.observations().find((item) => item.ordinaryCoverageProgress === "failure");

    expect(row?.creatorCallbackExit).toBe(expected);
    expect(row?.creatorCancellation).toBe(
      v4Line.trim().slice("HESPERIA_CREATOR_CANCEL_V4 ".length),
    );
  }

  const callbackLine = probeLine("armed-missing").replace("\r\n", " exit=write-threw\r\n");

  for (const [source, channel] of [
    [start + unknownV4 + callbackLine + failure, "stdout"],
    [start + unknownV4 + callbackLine + "(fail) wrong title\n", "stderr"],
    [start + unknownV4 + callbackLine.repeat(2) + failure, "stderr"],
  ] as const) {
    const control = collectOrdinaryProgress([creator]);
    const input = encoder.encode(source);

    expect(await readObservedBytes((stream) => control.observe(stream, channel), input, 1)).toEqual(
      input,
    );
    expect(control.observations().some((row) => row.creatorCallbackExit !== undefined)).toBe(false);
  }

  const foreign = marker
    .replace(
      "receipt=match signal=seen result=1 failure=0 cli=1 cliSettlement=natural-1 out=1 err=1",
      "receipt=foreign signal=missing result=0 failure=0 cli=absent cliSettlement=unavailable out=0 err=0",
    )
    .replace("errors=0", "errors=2");

  const foreignControl = collectOrdinaryProgress([creator]);
  const foreignInput = encoder.encode(start + foreign + failure);

  await readObservedBytes((stream) => foreignControl.observe(stream, "stderr"), foreignInput, 17);
  expect(
    foreignControl.observations().find((row) => row.ordinaryCoverageProgress === "failure")
      ?.creatorCancellation,
  ).toBe(foreign.trim().slice("HESPERIA_CREATOR_CANCEL_V1 ".length));

  for (const [from, to] of [
    ["signal=missing", "signal=seen"],
    ["result=0", "result=1"],
    ["failure=0", "failure=1"],
    ["cli=absent", "cli=1"],
    ["cliSettlement=unavailable", "cliSettlement=natural-1"],
    ["out=0", "out=1"],
    ["err=0", "err=1"],
  ] as const) {
    const control = collectOrdinaryProgress([creator]);
    const input = encoder.encode(start + foreign.replace(from, to) + failure);

    await readObservedBytes((stream) => control.observe(stream, "stderr"), input, 17);
    expect(control.observations().some((row) => row.creatorCancellation !== undefined)).toBe(false);
  }

  for (const body of [
    start + v4(extended, "unknown cliInterrupt=before-fallback-exit") + failure,
    start + v4(extended, "secret") + failure,
    start + v4(extended, "unknown").replace(" consoleInput=processed", "") + failure,
    start + v4(extended, "unknown").replace(" cliInterrupt=unknown", "") + failure,
    start + v4(extended, "unknown").replace("CANCEL_V4", "CANCEL_V3") + failure,
    start +
      v4(extended, "before-fallback-exit").replace("fallback=saw-etx", "fallback=fired") +
      failure,
    start +
      v4(extended, "observed-order-unknown").replace("natural-1", "direct-unobserved") +
      failure,
    start +
      v4(noReceipt, "before-fallback-exit").replace(
        "consoleInput=processed",
        "consoleInput=unknown",
      ) +
      failure,
    start +
      v4(noReceipt, "observed-order-unknown")
        .replace("receipt=absent", "receipt=foreign")
        .replace("consoleInput=processed", "consoleInput=unknown") +
      failure,
    start + v4(refused, "observed-order-unknown") + failure,
    start + v4(extended, "unknown") + v4(extended, "before-fallback-exit") + failure,
    start + v4(extended, "before-fallback-exit") + failure.replace("starts", "starts early"),
    start.replace(creator, ordinaryTestPath) + v4(extended, "before-fallback-exit") + failure,
    start + "(pass) unexpected\n" + v4(extended, "before-fallback-exit") + failure,
    start + v3(extended, "arbitrary") + failure,
    start + v3(extended, "processed consoleInput=unknown") + failure,
    start + v3(extended, "processed").replace(" consoleInput=processed", "") + failure,
    start + v3(extended, "processed").replace("CANCEL_V3", "CANCEL_V2") + failure,
    start + v3(noReceipt, "processed") + failure,
    start + v3(noReceipt.replace("receipt=absent", "receipt=foreign"), "unprocessed") + failure,
    start + v3(extended, "processed") + failure.replace("starts", "starts early"),
    start.replace(creator, ordinaryTestPath) + v3(extended, "processed") + failure,
    start + unclassified.replace("cli=1 ", "cli=130 ") + failure,
    start + unclassified.replace("natural-1", "natural-130") + failure,
    start + unclassified.replace("natural-1", "natural-other") + failure,
    start + unclassified.replace("natural-1", "signal-int") + failure,
    start + unclassified.replace("natural-1", "signal-other") + failure,
    start + unclassified.replace("natural-1", "rejected") + failure,
    start + unclassified.replace("natural-1", "unavailable") + failure,
    start + unclassified.replace("result=1", "result=0") + failure,
    start + unclassified.replace("failure=0", "failure=1") + failure,
    start + refused.replace("failure=1", "failure=0") + failure,
    start + refused.replace("cli=absent", "cli=1") + failure,
    start + refused.replace("out=0", "out=1") + failure,
    start + refused.replace("err=0", "err=1") + failure,
    start + noReceipt.replace("receipt=absent", "receipt=match") + failure,
    start + timedOut.replace("fallback=fired", "fallback=saw-etx") + failure,
    start + extended + extended + failure,
    start + extended.replace("HESPERIA_CREATOR_CANCEL_V2", "HESPERIA_CREATOR_CANCEL_V1") + failure,
    start + marker.replace("HESPERIA_CREATOR_CANCEL_V1", "HESPERIA_CREATOR_CANCEL_V2") + failure,
    start + extended.replace("signals=0", "signals=unknown") + failure,
    start + extended.replace("signal=none", "signal=seen") + failure,
    start + extended + marker + failure,
    start + extended.replace("signals=0", "signals=100") + failure,
    start + extended.replace("install-9", "install-99") + failure,
    start + extended.replace("retirement=complete", "retirement=secret") + failure,
    start + extended.replace("receipt=match", "receipt=foreign") + failure,
    start + extended.replace("receipt=match", "receipt=absent") + failure,
    start + extended.replace("failure=0", "failure=1") + failure,
    start + extended + failure.replace("(fail)", "(pass)"),
    start + extended + failure.replace("starts", "starts early"),
    start + extended.replace("signals=0", "signals=1") + failure,
    start + extended.replace("cliSettlement=natural-1", "cliSettlement=natural-130") + failure,
    start + extended.replace("cliSettlement=natural-1", "cliSettlement=signal-int") + failure,
    start + extended.replace("cli=1", "cli=130") + failure,
    start + extended.replace("readyAttempt=1", "readyAttempt=0") + failure,
    start + extended.replace("outcome=install-9", "outcome=unknown") + failure,
    start + extended.replace("fallback=saw-etx", "fallback=before") + failure,
    start + extended.replace("etx=one", "etx=short") + failure,
    start + extended.replace("outcome=install-9", "outcome=cancelled") + failure,
    start + extended.replace("retirement=complete", "retirement=unknown") + failure,
    start + extended.replace("outcome=install-9", "outcome=secret") + failure,
    start + extended.replace("result=1", "result=0") + failure,
    start + extended.replace("errors=1", "errors=1 secret") + failure,
    start + marker + marker + failure,
    start + marker + failure.replace("(fail)", "(pass)") + failure,
    start + marker + failure.replace("(fail)", "(skip)") + failure,
    start + marker.trim() + " secret\n" + failure,
    start + marker.replace("cliSettlement=natural-1", "cliSettlement=unknown") + failure,
    start + marker.replace("receipt=match", "receipt=foreign") + failure,
    start + marker.replace("receipt=match", "receipt=absent") + failure,
    start + marker.replace("cliSettlement=natural-1", "cliSettlement=secret") + failure,
    start + marker + "x".repeat(1025) + "\n" + failure,
    start + marker + "(fail) unrelated\n" + failure,
    start + marker + "::endgroup::\n" + start + failure,
    start + marker + "(pass) prior\n" + failure,
    start + failure,
    start + marker + failure.replace("starts", "starts early"),
    start + marker + failure.replace("(fail)", "(pass)"),
    start.replace(creator, ordinaryTestPath) + marker + failure,
  ]) {
    const control = collectOrdinaryProgress([creator, ordinaryTestPath]);
    const input = encoder.encode(body);

    expect(
      await readObservedBytes((stream) => control.observe(stream, "stderr"), input, 17),
    ).toEqual(input);
    expect(control.observations().some((row) => row.creatorCancellation !== undefined)).toBe(false);
  }

  for (const width of [0, 8]) {
    const stale = collectOrdinaryProgress([creator]);
    const previous = start.slice(0, -"(pass) prior\n".length);

    const header = "::group::" + "x".repeat(1100) + ":\n";
    const before = encoder.encode(previous + header.slice(0, width));
    const rest = encoder.encode(header.slice(width) + "(pass) prior\n" + marker + failure);
    const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        controller.enqueue(before);
        controller.enqueue(rest);
        controller.close();
      },
    });

    await new Response(stale.observe(stream, "stderr")).arrayBuffer();
    expect(stale.observations().some((row) => row.creatorCancellation !== undefined)).toBe(false);
  }

  for (const input of [
    bytes,
    encoder.encode(start + v3(extended, "processed") + failure),
    encoder.encode(start + v4(extended, "before-fallback-exit") + failure),
  ]) {
    const wrongStream = collectOrdinaryProgress([creator]);

    expect(
      await readObservedBytes((stream) => wrongStream.observe(stream, "stdout"), input, 17),
    ).toEqual(input);
    expect(wrongStream.observations().some((row) => row.creatorCancellation !== undefined)).toBe(
      false,
    );
  }

  const split = collectOrdinaryProgress([creator]);

  await readObservedBytes(
    (stream) => split.observe(stream, "stderr"),
    encoder.encode(start + marker),
    5,
  );
  await readObservedBytes(
    (stream) => split.observe(stream, "stderr"),
    encoder.encode(start + failure),
    3,
  );

  expect(split.observations().some((row) => row.creatorCancellation !== undefined)).toBe(false);
});

test("ordinary progress projects only bounded Creator source-set diagnostics", async () => {
  const creator = "tests/tooling/create-hesperia.test.ts";
  const encoder = new TextEncoder();
  const error =
    "error: Creator CLI coverage failed after natural child exit 0: Creator CLI child capture receipt is missing, malformed, or stale";
  const valid = [
    ["metadata", 0, "unexpected"],
    ["refused", 1, "missing"],
    ["admitted", 2, "duplicate"],
    ["admitted", 3, "identity"],
    ["admitted", 4, "missing"],
  ] as const;

  for (const [command, sourceIndex, reason] of valid) {
    const { observe, observations } = collectOrdinaryProgress([creator]);
    const input = encoder.encode(
      `::group::${creator}:\n${error} (captureErrors) [stage=source-set] [source-set invocation=1 command=${command} sourceIndex=${sourceIndex} reason=${reason}]\n(fail) original failure\n::endgroup::\n`,
    );

    expect(await readObservedBytes(observe, input, 1)).toEqual(input);
    expect(
      observations().filter((row) => row.ordinaryCoverageProgress === "creator-refusal"),
    ).toEqual([
      {
        ordinaryCoverageProgress: "creator-refusal",
        file: creator,
        observed: 0,
        creatorReceiptField: "captureErrors",
        creatorCaptureStage: "source-set",
        creatorSourceSet: { invocation: 1, command, sourceIndex, reason },
      },
    ]);
    expect(observations().filter((row) => row.ordinaryCoverageProgress === "failure")).toHaveLength(
      1,
    );
  }

  const invalid = [
    "[source-set invocation=0 command=admitted sourceIndex=1 reason=missing]",
    "[source-set invocation=20 command=admitted sourceIndex=1 reason=missing]",
    "[source-set invocation=1 command=admitted sourceIndex=5 reason=missing]",
    "[source-set invocation=1 command=other sourceIndex=1 reason=missing]",
    "[source-set invocation=1 command=admitted sourceIndex=1 reason=other]",
    "[source-set invocation=1 command=admitted sourceIndex=1 reason=missing] extra",
    "[source-set invocation=1 command=admitted sourceIndex=1 reason=missing] [source-set invocation=1 command=admitted sourceIndex=1 reason=missing]",
  ];

  for (const suffix of invalid) {
    const { observe, observations } = collectOrdinaryProgress([creator]);
    const input = encoder.encode(
      `::group::${creator}:\n${error} (captureErrors) [stage=source-set] ${suffix}\n` +
        `${error} (captureErrors) [stage=source-set]\n::endgroup::\n`,
    );

    expect(await readObservedBytes(observe, input, 17)).toEqual(input);
    expect(
      observations().filter((row) => row.ordinaryCoverageProgress === "creator-refusal"),
    ).toEqual([
      {
        ordinaryCoverageProgress: "creator-refusal",
        file: creator,
        observed: 0,
        creatorReceiptField: "captureErrors",
        creatorCaptureStage: "source-set",
      },
    ]);
  }

  const { observe, observations } = collectOrdinaryProgress([ordinaryTestPath, creator]);
  const suffix = "[source-set invocation=1 command=admitted sourceIndex=2 reason=missing]";
  const first = encoder.encode(
    `::group::${ordinaryTestPath}:\n${error} (captureErrors) [stage=source-set] ${suffix}\n::endgroup::\n` +
      `::group::${creator}:\n${error} (cwd) [stage=source-set] ${suffix}\n` +
      `${error} (captureErrors) [stage=source-hits] ${suffix}\n` +
      `${error} (captureErrors) [stage=source-set]\n::endgroup::\n`,
  );
  const second = encoder.encode(
    `##[group]${creator}:\n${error} (captureErrors) [stage=source-set] ${suffix}\n##[endgroup]\n`,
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
      creatorCaptureStage: "source-set",
    },
  ]);
});

const routingFlowsTestPath = "tests/tooling/routing-public-flows.test.ts";
const routingFlowsMarker = "HESPERIA_ROUTING_PUBLIC_FLOWS_V1 ";

test("a routing milestone can exhaust the shared budget before a Creator failure", async () => {
  const { creator, fields, start, marker, failure } = creatorCancellationFixture();
  const encoder = new TextEncoder();
  const close = "::endgroup::\n";
  const setup = routingFlowsMarker + "setup-start\n";
  const build = routingFlowsMarker + "build-start\n";

  for (const atCap of [false, true]) {
    const rows: Record<string, unknown>[] = [];
    const observe = ordinaryCoverageProgress(
      [ordinaryTestPath, routingFlowsTestPath, creator],
      (bytes) => {
        rows.push(JSON.parse(Buffer.from(bytes).toString("utf8")));

        return bytes.length;
      },
    );
    const stdout = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>();
    const stderr = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>();
    const stdoutWriter = stdout.writable.getWriter();
    const stderrWriter = stderr.writable.getWriter();
    const receivedStdout = new Response(observe(stdout.readable, "stdout")).arrayBuffer();
    const receivedStderr = new Response(observe(stderr.readable, "stderr")).arrayBuffer();
    const group = `::group::${ordinaryTestPath}:\n${close}`;
    const routing = `::group::${routingFlowsTestPath}:\n${setup}`;
    const stdoutStart = group.repeat(atCap ? 127 : 126) + routing;
    const stderrStart = group.repeat(127) + start + marker;
    const stderrEnd = failure + close;

    try {
      await stdoutWriter.write(encoder.encode(stdoutStart));
      await stderrWriter.write(encoder.encode(stderrStart));
      expect(rows).toHaveLength(atCap ? 511 : 509);
      await stdoutWriter.write(encoder.encode(build));
      expect(rows).toHaveLength(atCap ? 512 : 510);
      expect(rows.at(-1)).toMatchObject({
        ordinaryCoverageProgress: "routing-phase",
        file: routingFlowsTestPath,
        routingPhase: "build-start",
      });
      await stderrWriter.write(encoder.encode(stderrEnd));
      await stdoutWriter.write(encoder.encode(close));
    } finally {
      await Promise.all([stdoutWriter.close(), stderrWriter.close()]);
    }

    expect(new Uint8Array(await receivedStdout)).toEqual(
      encoder.encode(stdoutStart + build + close),
    );
    expect(new Uint8Array(await receivedStderr)).toEqual(encoder.encode(stderrStart + stderrEnd));
    expect(rows).toHaveLength(512);
    expect(rows.filter((row) => row.ordinaryCoverageProgress === "failure")).toEqual(
      atCap
        ? []
        : [
            {
              ordinaryCoverageProgress: "failure",
              file: creator,
              observed: 9,
              last: failure.trim(),
              creatorCancellation: fields,
            },
          ],
    );
  }
});

test("ordinary progress streams only ordered routing milestones from the selected file", async () => {
  const { observe, observations } = collectOrdinaryProgress([
    routingFlowsTestPath,
    ordinaryTestPath,
  ]);
  const encoder = new TextEncoder();
  const routingGroup = "::group::" + routingFlowsTestPath + ":\n";
  const start = routingFlowsMarker + "setup-start\n";
  const build = routingFlowsMarker + "build-start\n";
  const other = encoder.encode("::group::" + ordinaryTestPath + ":\n" + start + "::endgroup::\n");

  expect(await readObservedBytes(observe, other, 5)).toEqual(other);

  const stream = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>();
  const writer = stream.writable.getWriter();
  const received = new Response(observe(stream.readable)).arrayBuffer();
  const opening = encoder.encode(
    routingGroup + build + routingFlowsMarker + "setup-start extra\n" + start + start + build,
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
