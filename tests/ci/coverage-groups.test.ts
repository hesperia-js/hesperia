import { afterAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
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

const temporaryRoots: string[] = [];
const execution = { revision: "a".repeat(40), runId: "12345", attempt: "1" };
const source = "packages/sample/src/value.ts";
const supportSource = "scripts/support.ts";
const authored = "export function value(input: number) { return input > 0 ? input : 0; }\n";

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

    writeFileSync(join(outputDirectory, "lcov.info"), "original family report\n");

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

    expect(readFileSync(join(group.outputDirectory, "lcov.info"), "utf8")).toBe(
      "original family report\n",
    );
  }

  expect(fixture.originals[0]!.coverage[resolve(fixture.producer, source)]!.path).toBe(
    resolve(fixture.producer, source),
  );
});

test("group admission rejects missing, foreign, stale, duplicate, failed, and changed evidence", async () => {
  const fixture = await captures();
  const controls = [
    {
      label: "missing",
      change: (root: string) => rmSync(join(root, coverageFamilies[0]!), { recursive: true }),
      message: /exactly four/u,
    },
    {
      label: "changed",
      change: (root: string) => {
        const manifest = JSON.parse(
          readFileSync(join(root, coverageFamilies[0]!, "coverage-group.json"), "utf8"),
        );

        writeFileSync(
          join(
            root,
            coverageFamilies[0]!,
            "evidence",
            "coverage/runs",
            manifest.runId,
            "lcov.info",
          ),
          "changed",
        );
      },
      message: /evidence changed/u,
    },
    {
      label: "wrapper-changed",
      change: (root: string) => {
        const manifest = JSON.parse(
          readFileSync(join(root, coverageFamilies[0]!, "coverage-group.json"), "utf8"),
        );
        const name = Object.keys(manifest.supportFiles)[0]!;

        writeFileSync(
          join(root, coverageFamilies[0]!, "evidence/coverage/final-runs", manifest.runId, name),
          "{}",
        );
      },
      message: /evidence changed/u,
    },
    {
      label: "foreign",
      change: (root: string) =>
        writeFileSync(join(root, coverageFamilies[0]!, "unexpected.json"), "{}"),
      message: /foreign evidence/u,
    },
    ...["status", "revision", "attempt", "execution", "platform", "duplicate", "escaped"].map(
      (label) => ({
        label,
        change: (root: string) => {
          const path = join(root, coverageFamilies[0]!, "coverage-group.json");
          const manifest = JSON.parse(readFileSync(path, "utf8"));

          if (label === "status") manifest.status = "failed";

          if (label === "revision") manifest.execution.revision = "b".repeat(40);

          if (label === "attempt") manifest.execution.attempt = "2";

          if (label === "execution") manifest.execution.runId = "999";

          if (label === "platform")
            manifest.platform = process.platform === "win32" ? "linux" : "win32";

          if (label === "duplicate") manifest.family = coverageFamilies[1];

          if (label === "escaped")
            manifest.summary.outputDirectory = resolve(fixture.producer, "elsewhere");

          writeFileSync(path, JSON.stringify(manifest));
        },
        message: label === "escaped" ? /escaped/u : /failed, foreign, stale, or duplicated/u,
      }),
    ),
  ];

  for (const control of controls) {
    const root = mkdtempSync(join(tmpdir(), `hesperia-coverage-${control.label}-`));

    temporaryRoots.push(root);

    cpSync(fixture.bundles, root, { recursive: true });

    control.change(root);

    expect(() =>
      readCoverageGroups({ repoPath: fixture.consumer, bundleRoot: root, execution }),
    ).toThrow(control.message);
  }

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
    | "creator-refusal";
  readonly creatorReceiptField?: string;
  readonly file: string;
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
