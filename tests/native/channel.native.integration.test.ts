import { expect, test } from "bun:test";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(import.meta.dir, "../..");
const clientSource = join(repositoryRoot, "tests/native/channel-native.mts");
const typecheckConfigSource = join(repositoryRoot, "tests/native/channel-native.tsconfig.json");
const peerSource = join(repositoryRoot, "tests/native/fixtures/grpc-channel-server.fixture.mjs");
const descriptorSource = join(repositoryRoot, "tests/native/fixtures/grpc/service-all_pb.ts");
const runtimeVersion = "22.23.2";
const typeScriptVersion = "7.0.2";
const nodeTypesVersion = "22.20.2";
const childTimeoutMs = 35_000;
const cleanupTimeoutMs = 2_000;
const outputLimitBytes = 96 * 1024;
const expectedBackpressureFrameReceipt = {
  byteLength: 700_009,
  sha256: "851705480d84ed85ca95f5b13a2511351f626945da59cdacee32e712e345b17c",
};

type JsonRecord = Record<string, unknown>;

interface CapturedOutput {
  readonly text: string;
  readonly truncated: boolean;
}

interface ChildExecution {
  readonly exitCode: number;
  readonly stdout: CapturedOutput;
  readonly stderr: CapturedOutput;
}

interface ActiveChild {
  readonly process: ReturnType<typeof Bun.spawn>;
  readonly captures: Promise<[CapturedOutput, CapturedOutput]>;
}

function requiredAbsoluteEnvironmentPath(name: string): string {
  const value = process.env[name]?.trim();

  if (value === undefined || value.length === 0) {
    throw new Error(`${name} must name an explicitly selected absolute path`);
  }

  if (!isAbsolute(value)) throw new Error(`${name} must be absolute, received ${value}`);

  return resolve(value);
}

function isPathWithin(parent: string, candidate: string): boolean {
  const relativeCandidate = relative(parent, candidate);

  return (
    relativeCandidate.length > 0 &&
    relativeCandidate !== ".." &&
    !relativeCandidate.startsWith(`..${sep}`) &&
    !isAbsolute(relativeCandidate)
  );
}

async function capture(stream: ReadableStream<Uint8Array>): Promise<CapturedOutput> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let retained = 0;
  let truncated = false;

  try {
    while (true) {
      const result = await reader.read();

      if (result.done) break;

      const available = outputLimitBytes - retained;

      if (available > 0) {
        const kept = result.value.subarray(0, available);

        chunks.push(kept);
        retained += kept.byteLength;
      }

      if (result.value.byteLength > available) truncated = true;
    }
  } finally {
    reader.releaseLock();
  }

  return {
    text: Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8"),
    truncated,
  };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

async function stopChild(child: ReturnType<typeof Bun.spawn>): Promise<string | undefined> {
  if (child.exitCode !== null) return undefined;

  try {
    child.kill();

    await withTimeout(child.exited, cleanupTimeoutMs, "Public channel child did not terminate");

    return undefined;
  } catch (firstError) {
    try {
      child.kill("SIGKILL");

      await withTimeout(
        child.exited,
        cleanupTimeoutMs,
        "Public channel child survived forced termination",
      );

      return `Public channel child required forced termination: ${String(firstError)}`;
    } catch (secondError) {
      return `${String(firstError)}; ${String(secondError)}`;
    }
  }
}

function jsonRecords(text: string): JsonRecord[] {
  return text
    .split(/\r?\n/u)
    .filter((line) => line.length > 0)
    .map((line) => {
      const value: unknown = JSON.parse(line);

      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error("Public channel fixture emitted a non-object record");
      }

      return value as JsonRecord;
    });
}

function requireRecord(records: readonly JsonRecord[], event: string): JsonRecord {
  const matches = records.filter((record) => record.event === event);

  expect(matches, `expected exactly one ${event} record`).toHaveLength(1);

  return matches[0]!;
}

function comparablePath(value: string): string {
  const normalized = resolve(value).replaceAll("\\", "/");

  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

async function canonicalModulePath(value: unknown, label: string): Promise<string> {
  if (typeof value !== "string") throw new Error(`${label} omitted its resolved module URL`);

  const url = new URL(value);

  if (url.protocol !== "file:" || url.host !== "" || url.search !== "" || url.hash !== "") {
    throw new Error(`${label} must resolve to a local file URL`);
  }

  return comparablePath(await realpath(fileURLToPath(url)));
}

test("public native gRPC covers channels, unary calls, and server streams", async () => {
  const selectedNode = await realpath(requiredAbsoluteEnvironmentPath("HESPERIA_GRPC_NODE"));
  const outputRoot = await realpath(
    requiredAbsoluteEnvironmentPath("HESPERIA_GRPC_CHANNEL_OUTPUT_ROOT"),
  );
  const typeScriptCli = join(outputRoot, "node_modules/typescript/bin/tsc");
  const typeScriptPackage = join(outputRoot, "node_modules/typescript/package.json");
  const nodeTypesPackage = join(outputRoot, "node_modules/@types/node/package.json");
  const grpcPackageDirectory = join(outputRoot, "node_modules/@hesperia/grpc");
  const hesperiaPackageDirectory = join(outputRoot, "node_modules/hesperia");
  const publicEntries = {
    grpc: join(grpcPackageDirectory, "dist/index.js"),
    grpcNative: join(grpcPackageDirectory, "dist/native.js"),
    hesperia: join(hesperiaPackageDirectory, "dist/index.js"),
    hesperiaAeolia: join(hesperiaPackageDirectory, "dist/aeolia/index.js"),
  };
  const packageDirectories = {
    grpc: grpcPackageDirectory,
    hesperia: hesperiaPackageDirectory,
    aeolia: join(outputRoot, "node_modules/aeolia"),
    protobuf: join(outputRoot, "node_modules/@bufbuild/protobuf"),
    connect: join(outputRoot, "node_modules/@connectrpc/connect"),
    connectNode: join(outputRoot, "node_modules/@connectrpc/connect-node"),
  };
  const publicDeclarations = [
    join(grpcPackageDirectory, "dist/index.d.ts"),
    join(grpcPackageDirectory, "dist/native.d.ts"),
    join(hesperiaPackageDirectory, "dist/index.d.ts"),
    join(hesperiaPackageDirectory, "dist/aeolia/index.d.ts"),
  ];
  const temporaryRoot = join(outputRoot, ".hesperia");

  const temporaryRootEntry = await lstat(temporaryRoot).catch((cause: unknown) => {
    if (cause instanceof Error && Reflect.get(cause, "code") === "ENOENT") return undefined;

    throw cause;
  });

  if (temporaryRootEntry?.isSymbolicLink()) {
    const linkedTemporaryRoot = await realpath(temporaryRoot);

    if (!isPathWithin(outputRoot, linkedTemporaryRoot)) {
      throw new Error("Native channel temporary root must remain under the selected output root");
    }
  }

  await mkdir(temporaryRoot, { recursive: true });

  const actualTemporaryRoot = await realpath(temporaryRoot);

  if (!isPathWithin(outputRoot, actualTemporaryRoot)) {
    throw new Error("Native channel temporary root must remain under the selected output root");
  }

  const createdRunRoot = await mkdtemp(join(actualTemporaryRoot, "channel-native-"));
  const runRoot = await realpath(createdRunRoot);

  if (!isPathWithin(actualTemporaryRoot, runRoot)) {
    throw new Error(
      `Native channel run root must remain under the selected temporary root (created ${createdRunRoot}; resolved ${runRoot})`,
    );
  }

  const childTemp = join(runRoot, "temp");
  const childCompileCache = join(runRoot, "node-compile-cache");
  const clientPath = join(runRoot, "tests/native/channel-native.mts");
  const typecheckConfigPath = join(runRoot, "tests/native/channel-native.tsconfig.json");
  const peerPath = join(runRoot, "tests/native/fixtures/grpc-channel-server.fixture.mjs");
  const descriptorPath = join(runRoot, "tests/native/fixtures/grpc/service-all_pb.ts");
  let activeChild: ActiveChild | undefined;
  let childDeadline: number | undefined;
  let cleanupError: string | undefined;
  let testFailure: { readonly cause: unknown } | undefined;
  const cleanupFailures: unknown[] = [];

  try {
    for (const requiredPath of [
      typeScriptCli,
      typeScriptPackage,
      nodeTypesPackage,
      ...Object.values(publicEntries),
      ...publicDeclarations,
      ...Object.values(packageDirectories).map((directory) => join(directory, "package.json")),
    ]) {
      try {
        await stat(requiredPath);
      } catch (cause) {
        throw new Error(`The explicitly selected channel output root lacks ${requiredPath}`, {
          cause,
        });
      }
    }

    const [typeScriptMetadata, nodeTypesMetadata] = await Promise.all([
      readFile(typeScriptPackage, "utf8").then((contents) => JSON.parse(contents) as JsonRecord),
      readFile(nodeTypesPackage, "utf8").then((contents) => JSON.parse(contents) as JsonRecord),
    ]);

    expect(typeScriptMetadata.version).toBe(typeScriptVersion);
    expect(nodeTypesMetadata.version).toBe(nodeTypesVersion);

    await mkdir(dirname(clientPath), { recursive: true });
    await mkdir(dirname(descriptorPath), { recursive: true });
    await Promise.all([
      mkdir(childTemp, { recursive: true }),
      mkdir(childCompileCache, { recursive: true }),
    ]);
    await writeFile(
      join(runRoot, "package.json"),
      `${JSON.stringify({ type: "module" })}\n`,
      "utf8",
    );
    await Promise.all([
      copyFile(clientSource, clientPath),
      copyFile(typecheckConfigSource, typecheckConfigPath),
      copyFile(peerSource, peerPath),
      copyFile(descriptorSource, descriptorPath),
    ]);

    const childEnvironment = {
      ...process.env,
      TEMP: childTemp,
      TMP: childTemp,
      TMPDIR: childTemp,
      NODE_COMPILE_CACHE: childCompileCache,
    };
    const runChild = async (args: string[], description: string): Promise<ChildExecution> => {
      const deadline = childDeadline;

      if (deadline === undefined) throw new Error("Native channel child budget was not started");

      const availableBeforeSpawn = Math.ceil(deadline - performance.now());

      if (availableBeforeSpawn <= 0) {
        throw new Error(`${description} was not started because the shared child budget expired`);
      }

      const process = Bun.spawn(args, {
        cwd: runRoot,
        env: childEnvironment,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const captures = Promise.all([
        capture(process.stdout as ReadableStream<Uint8Array>),
        capture(process.stderr as ReadableStream<Uint8Array>),
      ]);
      const completion = Promise.all([process.exited, captures] as const);

      void completion.catch(() => undefined);

      activeChild = { process, captures };

      let completed: [number, [CapturedOutput, CapturedOutput]];

      try {
        const remainingMs = Math.ceil(deadline - performance.now());

        if (remainingMs <= 0) throw new Error("Shared native channel child budget was exhausted");

        completed = await withTimeout(
          completion,
          remainingMs,
          `${description} exceeded the shared child-process budget`,
        );
      } catch (cause) {
        throw new Error(`${description} failed to finish: ${String(cause)}`);
      }

      activeChild = undefined;

      const [exitCode, [stdout, stderr]] = completed;

      expect(
        exitCode,
        `${description} failed\nstdout:\n${stdout.text}\nstderr:\n${stderr.text}`,
      ).toBe(0);
      expect(stdout.truncated, `${description} stdout exceeded its capture limit`).toBe(false);
      expect(stderr.truncated, `${description} stderr exceeded its capture limit`).toBe(false);

      return { exitCode, stdout, stderr };
    };

    childDeadline = performance.now() + childTimeoutMs;

    const typecheck = await runChild(
      [
        selectedNode,
        typeScriptCli,
        "--pretty",
        "false",
        "--noEmit",
        "--project",
        typecheckConfigPath,
        "--listFiles",
      ],
      "Strict native channel declaration check",
    );
    const listedFiles = new Set(
      typecheck.stdout.text
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((line) => comparablePath(line)),
    );

    for (const declaration of publicDeclarations) {
      const candidates = [resolve(declaration), await realpath(declaration)].map(comparablePath);

      expect(candidates.some((candidate) => listedFiles.has(candidate))).toBe(true);
    }

    process.stdout.write(typecheck.stdout.text);

    const runtime = await runChild(
      [selectedNode, "--experimental-strip-types", clientPath, peerPath, outputRoot],
      "Public channel Node fixture",
    );
    const { stdout } = runtime;

    const records = jsonRecords(stdout.text);
    const ready = requireRecord(records, "server-ready");
    const completed = requireRecord(records, "completed");

    expect(ready.nodeVersion).toBe(runtimeVersion);
    expect(completed.nodeVersion).toBe(runtimeVersion);
    expect(ready.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);

    for (const record of [ready, completed]) {
      expect(typeof record.nodeExecutable).toBe("string");
      expect(comparablePath(await realpath(record.nodeExecutable as string))).toBe(
        comparablePath(selectedNode),
      );
    }

    expect(completed.serverCleanup).toBe("complete");
    expect(completed.transportManagerStateAfterCleanup).toBe("closed");
    expect(completed.closedRequests).toEqual([
      "public-a",
      "public-b",
      "held",
      "held-null",
      "backpressure",
      "default-capacity",
      "deadline-before-handoff",
      "native-error",
      "success",
      "zero-responses",
      "two-responses",
      "unary-query",
      "unary-mutation",
      "server-success",
      "server-late-error",
      "public-c",
    ]);
    expect(completed.checks).toEqual([
      "inert-public-declaration",
      "raw-and-crossed-member-refusal",
      "shared-public-operation",
      "independent-public-sends",
      "sibling-lifetime-isolation",
      "finish-before-native-terminal",
      "fixed-terminal-capture-across-successor",
      "late-transport-message-discarded-during-cleanup",
      "last-scope-cancellation-of-live-native-call",
      "replacement-scope-runs-after-old-call-retirement",
      "last-scope-abort-null-preserves-observable-cause",
      "shared-send-capacity-at-admission",
      "queued-cancellation-preserves-cause-before-payload-access",
      "reentrant-cancellation-preserves-sibling-send",
      "public-payload-alias-reuse-after-success-and-rejection",
      "post-handoff-cancellation-preserves-settlement",
      "default-send-capacity-64-before-handoff",
      "fixed-send-deadline-before-native-handoff",
      "native-options-preserves-null-and-undefined-failures",
      "public-channel-native-error-code-message-metadata-callbacks",
      "settled-send-survives-later-native-error",
      "client-streaming-terminal-cardinality-and-input",
      "public-unary-query-and-mutation",
      "public-server-stream-value-sequence-and-completion",
      "public-server-stream-visible-value-before-connect-error",
      "late-registered-connect-opening-returns-original-iterator",
      "late-registered-connect-completion-skips-authored-trailer",
      "public-lifetime-and-peer-cleanup",
    ]);

    expect(completed.publicSemantics).toMatchObject({
      lateTransportOpening: {
        originalCancellation: true,
        responseIteratorAcquisitions: 1,
        responseIteratorReturnLookups: 1,
        responseIteratorReturns: 1,
        responseIteratorPulls: 0,
        headerCallbacks: 0,
        graphRetirementPendingWhileReturnHeld: true,
        graphRetirementJoinedAfterReturn: true,
      },
    });

    const resolutions = completed.moduleResolutions as Record<string, unknown>;

    for (const [label, path] of Object.entries(publicEntries)) {
      expect(await canonicalModulePath(resolutions[label], label)).toBe(
        comparablePath(await realpath(path)),
      );
    }

    for (const [label, directory] of Object.entries(packageDirectories)) {
      expect(
        (await canonicalModulePath(resolutions[label], label)).startsWith(
          `${comparablePath(await realpath(directory))}/`,
        ),
      ).toBe(true);
    }

    const semantics = completed.publicSemantics as Record<string, unknown>;

    expect(semantics).toMatchObject({
      keyCalls: 5,
      clientStreaming: {
        keyCalls: 3,
        metadataLabels: ["success", "zero-responses", "two-responses"],
        noIncomingValue: true,
        successResult: 7,
        zeroResponseRejected: true,
        multipleResponseRejected: true,
      },
      finiteGrpc: {
        unaryQuery: 7,
        unaryMutation: 7,
        serverStreamValues: [7, 0],
        serverStreamStatus: "closed",
        lateErrorValues: [7],
        lateErrorStatus: "failed",
        lateErrorCode: 7,
        lateErrorRawMessage: "permission denied",
        lateErrorMetadata: "after-first-value",
      },
      foreignKeyCalls: 0,
      metadataLabels: ["public-a", "public-b", "held", "public-c"],
      nativeCallbackEvents: [
        "public-a:header",
        "public-a:trailer",
        "public-b:header",
        "public-b:trailer",
        "held:header",
        "public-c:header",
        "public-c:trailer",
      ],
      oldTerminal: "void",
      successorTerminal: "void",
      oldValue: 8,
      oldAvailable: true,
      successorValue: 7,
      successorAvailable: true,
      oldProjection: [7, 8],
      successorProjection: [0, 7],
      lastScopeCancellation: {
        originalCausePreserved: true,
        transitionRefusalBeforeKey: true,
        nativeSignalAborted: true,
        oldRequestClosedBeforeReplacement: true,
        replacementValue: 7,
      },
      sendCapacity: {
        maxPendingSends: 2,
        twoSendTicketsAcceptedBeforeThirdRefusal: true,
        thirdSendRefusal: "Channel send capacity is exhausted; waitForCapacity is advisory",
        capacityWaitResolved: true,
        queuedCancellationPreservedCause: true,
        queuedCancellationAvoidedPayloadAccess: true,
        reentrantCancellationPreservedCause: true,
        siblingSendAfterCancellation: true,
        successfulObjectAndByteAliasesMutatedAfterSend: true,
        rejectedObjectAndByteAliasesReusedAfterSend: true,
        postHandoffCancellationPreservedSettlement: true,
      },
      defaultSendCapacity: {
        accepted: 64,
        refusal: "Channel send capacity is exhausted; waitForCapacity is advisory",
        sixtyFifthSendRefusedSynchronously: true,
      },
    });

    const capacitySendIds = (semantics.sendCapacity as Record<string, unknown>).sendIds as number[];

    expect(capacitySendIds).toHaveLength(7);
    expect(capacitySendIds.every((id) => Number.isSafeInteger(id) && id > 0)).toBe(true);
    expect(new Set(capacitySendIds).size).toBe(7);
    expect(capacitySendIds).toEqual([...capacitySendIds].sort((left, right) => left - right));

    const sendIds = semantics.firstSendIds as number[];

    expect(sendIds).toHaveLength(2);
    expect(sendIds.every((id) => Number.isSafeInteger(id) && id > 0)).toBe(true);
    expect(sendIds[0]).not.toBe(sendIds[1]);
    const rawDenial = semantics.rawDenial;

    if (typeof rawDenial !== "string") {
      throw new Error("The public channel fixture omitted its raw carrier refusal kind");
    }

    expect(["TypeError", "contract"]).toContain(rawDenial);

    const observations = completed.observations as {
      calls: Array<{
        label: string;
        path: string;
        requestHeaders: Array<[string, string]>;
        requestFrames: Array<string | { byteLength: number; sha256: string }>;
        requestBytesReceived: number;
        responseHeaders: Array<[string, string | number]>;
        responseFrames: string[];
        responseTrailers: Array<[string, string]>;
        requestErrors: string[];
        closeCode: number;
      }>;
      serverErrors: string[];
    };

    expect(observations.calls.map((call) => call.label)).toEqual([
      "public-a",
      "public-b",
      "held",
      "public-c",
      "held-null",
      "backpressure",
      "default-capacity",
      "deadline-before-handoff",
      "native-error",
      "success",
      "zero-responses",
      "two-responses",
      "unary-query",
      "unary-mutation",
      "server-success",
      "server-late-error",
      "held-opening",
    ]);

    const earlierCalls = observations.calls.slice(0, -1);
    const heldOpening = observations.calls.at(-1);

    expect(heldOpening).toMatchObject({
      path: "/spec.ServiceAll/Bidi",
      requestFrames: [],
      requestBytesReceived: 0,
      responseFrames: ["00000000020807"],
      responseTrailers: [],
      closeCode: expect.any(Number),
    });
    expect(heldOpening?.requestHeaders.filter(([name]) => name === "x-fixture-case")).toEqual([
      ["x-fixture-case", "held-opening"],
    ]);

    expect(
      earlierCalls
        .filter((call) => !["default-capacity", "deadline-before-handoff"].includes(call.label))
        .map((call) => call.requestFrames),
    ).toEqual([
      ["00000000070a056669727374", "00000000080a067365636f6e64", "00000000060a046b657074"],
      ["00000000060a046e657874"],
      ["00000000060a0468656c64"],
      ["00000000050a036e6577"],
      ["00000000030a016e"],
      [
        expectedBackpressureFrameReceipt,
        "00000000060a046b657074",
        "00000000060a0173a00607",
        "00000000030a0168",
        "00000000060a0172a8060a",
      ],
      ["00000000030a0166"],
      ["00000000070a056669727374", "00000000080a067365636f6e64"],
      ["00000000060a046b657074"],
      ["00000000060a046e657874"],
      ["00000000050a036e6577"],
      ["00000000060a046b657074"],
      ["00000000070a056669727374"],
      ["00000000060a046e657874"],
    ]);
    expect(earlierCalls.map((call) => call.requestBytesReceived)).toEqual([
      36, 11, 11, 10, 8, 700_050, 640, 0, 8, 25, 11, 11, 10, 11, 12, 11,
    ]);
    const defaultCapacityCall = earlierCalls.find((call) => call.label === "default-capacity");
    const deadlineCall = earlierCalls.find((call) => call.label === "deadline-before-handoff");

    expect(defaultCapacityCall?.requestFrames).toEqual(
      Array.from({ length: 64 }, (_unused, index) => {
        const value = `p${String(index).padStart(2, "0")}`;

        return `00000000050a03${Buffer.from(value).toString("hex")}`;
      }),
    );
    expect(deadlineCall?.requestFrames).toEqual([]);
    expect(earlierCalls.map((call) => call.responseFrames)).toEqual([
      ["00000000020807", "00000000020808"],
      ["0000000000", "00000000020807"],
      ["00000000020807", "00000000020808"],
      ["00000000020808", "00000000020807"],
      ["00000000020807"],
      ["00000000020807"],
      ["00000000020807"],
      ["00000000020807"],
      [],
      ["00000000020807"],
      [],
      ["00000000020807", "0000000000"],
      ["00000000020807"],
      ["00000000020807"],
      ["00000000020807", "0000000000"],
      ["00000000020807"],
    ]);

    const clientStreamingLabels = new Set(["success", "zero-responses", "two-responses"]);
    const unaryLabels = new Set(["unary-query", "unary-mutation"]);
    const serverStreamingLabels = new Set(["server-success", "server-late-error"]);

    for (const call of earlierCalls) {
      const clientStreaming = clientStreamingLabels.has(call.label);
      const unary = unaryLabels.has(call.label);
      const serverStreaming = serverStreamingLabels.has(call.label);

      expect(call.path).toBe(
        clientStreaming
          ? "/spec.ServiceAll/ClientStream"
          : unary
            ? "/spec.ServiceAll/Unary"
            : serverStreaming
              ? "/spec.ServiceAll/ServerStream"
              : "/spec.ServiceAll/Bidi",
      );
      expect(call.requestHeaders.filter(([name]) => name === "x-fixture-case")).toEqual([
        ["x-fixture-case", call.label],
      ]);

      if (call.label === "native-error") {
        const trailerValues = new Map<string, string[]>();

        for (const [name, value] of call.responseTrailers) {
          const values = trailerValues.get(name) ?? [];

          values.push(value);
          trailerValues.set(name, values);
        }

        expect(trailerValues.get("grpc-status")).toEqual(["7"]);
        expect(trailerValues.get("grpc-message")).toEqual(["permission%20denied"]);
        expect(new Set(trailerValues.get("x-fixture-repeat"))).toEqual(
          new Set(["error-one", "error-two"]),
        );
        expect(trailerValues.get("x-fixture-data-bin-bin")).toEqual(["AwD/"]);
        expect(
          new Set(
            call.responseHeaders
              .filter(([name]) => name === "x-fixture-head")
              .map(([, value]) => value),
          ),
        ).toEqual(new Set(["error-head-one", "error-head-two"]));
      } else {
        expect(call.responseTrailers).toEqual(
          call.label === "success"
            ? [
                ["grpc-status", "0"],
                ["x-fixture-repeat", "tail-one"],
                ["x-fixture-repeat", "tail-two"],
                ["x-fixture-data-bin-bin", "AAH+"],
              ]
            : call.label === "server-late-error"
              ? [
                  ["grpc-status", "7"],
                  ["grpc-message", "permission%20denied"],
                  ["x-fixture-late-error", "after-first-value"],
                ]
              : call.label === "held" || call.label === "held-null"
                ? []
                : [["grpc-status", "0"]],
        );
      }

      if (call.label === "zero-responses" || call.label === "two-responses") {
        expect([0, 8]).toContain(call.closeCode);
      } else if (call.label === "held" || call.label === "held-null") {
        expect(typeof call.closeCode).toBe("number");
      } else {
        expect(call.requestErrors).toEqual([]);
        expect(call.closeCode).toBe(0);
      }
    }

    expect(observations.serverErrors).toEqual([]);

    process.stdout.write(stdout.text);
  } catch (cause) {
    testFailure = { cause };
  } finally {
    try {
      if (activeChild !== undefined) {
        const current = activeChild;

        if (current.process.exitCode === null) cleanupError = await stopChild(current.process);

        let capturesSettled = false;

        try {
          await withTimeout(
            current.captures,
            cleanupTimeoutMs,
            "Native channel child output did not finish during cleanup",
          );

          capturesSettled = true;
        } catch (cause) {
          cleanupFailures.push(cause);
        }

        if (current.process.exitCode !== null && capturesSettled) activeChild = undefined;
      }
    } catch (cause) {
      cleanupFailures.push(cause);
    }

    try {
      const cleanupTarget = await realpath(runRoot);

      if (
        comparablePath(cleanupTarget) !== comparablePath(runRoot) ||
        !isPathWithin(actualTemporaryRoot, cleanupTarget) ||
        !isPathWithin(outputRoot, cleanupTarget)
      ) {
        cleanupFailures.push(
          new Error(
            `Refusing to remove a redirected or out-of-scope native channel run root (expected ${runRoot}; resolved ${cleanupTarget})`,
          ),
        );
      } else {
        await rm(cleanupTarget, { recursive: true, force: true });
      }
    } catch (cause) {
      if (!(cause instanceof Error && Reflect.get(cause, "code") === "ENOENT")) {
        cleanupFailures.push(cause);
      }
    }

    if (cleanupError !== undefined) cleanupFailures.push(new Error(cleanupError));
  }

  if (cleanupFailures.length > 0) {
    throw new AggregateError(
      testFailure ? [testFailure.cause, ...cleanupFailures] : cleanupFailures,
      "Public channel scenario or child cleanup failed",
      { cause: testFailure?.cause },
    );
  }

  if (testFailure) throw testFailure.cause;
}, 45_000);
