import { realpath } from "node:fs/promises";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  snapshotCloudflareAdapterBuildInput,
  type CloudflareAdapterBuildInputV1,
} from "./cloudflare-adapter-build-input.ts";
import { readConfiguration } from "./configuration.ts";
import {
  checkProjectCommandLocal,
  checkProjectLocal,
  finalizeDevelopmentBrowserBuild,
  prepareBuildLocal,
  prepareDevelopmentProjectLocal,
  preparePluginEditorWire,
  readDevelopmentBrowserPreparation,
  readProjectLintEngineLocal,
  type BrowserBuild,
  type ManagedDevelopmentBrowserFinalizationV1,
  type DevelopmentSsrBuildResultV1,
  type DevelopmentSsrBuildSessionV1,
  type PreparedBuild,
} from "./project.ts";
import {
  validateDevelopmentWorkerIpcMessage,
  type DevelopmentWorkerIpcMessageLane,
} from "./cli-startup.ts";
import {
  assertDevelopmentBrowserFinalizeAcknowledgement,
  createDevelopmentWorkerIpcBodyTable,
  createDevelopmentBrowserFinalizedFrame,
  createDevelopmentBrowserPreparedFrame,
  decodeDevelopmentBrowserFinalizeFrame,
  developmentBrowserPreparedFrameDigest,
  encodePreparedBuild,
  encodeProductionBuildForIpc,
  readDevelopmentWorkerIpcFrame,
  writeDevelopmentWorkerIpcFrame,
  type EncodedWorkerBuildResult,
  type ManagedBrowserPreparationV1,
} from "./project-worker-client.ts";

type ProjectWorkerProfile = "default" | "development";

type Request =
  | {
      readonly kind: "check-command" | "check-lint-selection";
      readonly selectedWorkerUrl: string;
      readonly workerProfile: ProjectWorkerProfile;
    }
  | {
      readonly kind: "check";
      readonly selectedWorkerUrl: string;
      readonly workerProfile: ProjectWorkerProfile;
    }
  | {
      readonly kind: "build";
      readonly development: boolean;
      readonly requestId: string;
      readonly adapter?: CloudflareAdapterBuildInputV1;
      readonly selectedWorkerUrl: string;
      readonly workerProfile: ProjectWorkerProfile;
    }
  | {
      readonly kind: "development";
      readonly requestId: string;
      readonly selectedWorkerUrl: string;
      readonly workerProfile: ProjectWorkerProfile;
    }
  | {
      readonly kind: "editor";
      readonly sources: readonly (readonly [string, string])[];
      readonly selectedWorkerUrl: string;
      readonly workerProfile: ProjectWorkerProfile;
    };

const PREFIX = "\nHESPERIA_PROJECT_WORKER:";
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const inputLines = input[Symbol.asyncIterator]();
let response: unknown;
let status = 0;
let selectedWorkerUrl: string | undefined;
let framedRequestId: string | undefined;
let developmentIpcMode = false;
let productionIpcMode = false;
let productionBodies: ReadonlyMap<Blob, string> | undefined;
const developmentMessages: Record<DevelopmentWorkerIpcMessageLane, unknown[]> = {
  frame: [],
  acknowledgement: [],
};
const developmentMessageReceivers: Partial<
  Record<DevelopmentWorkerIpcMessageLane, (message: unknown) => void>
> = {};
const developmentMessageRejectors: Partial<
  Record<DevelopmentWorkerIpcMessageLane, (error: unknown) => void>
> = {};
let developmentMessagesClosed = false;
let developmentMessageFailure: unknown;
let nextDevelopmentWorkerFrameId = 0;
let nextDevelopmentParentFrameId = 0;
let developmentBodyTable: ReturnType<typeof createDevelopmentWorkerIpcBodyTable> | undefined;

async function readWorkerLine(): Promise<string | undefined> {
  const next = await inputLines.next();

  return next.done ? undefined : next.value;
}

function enableDevelopmentIpc(): void {
  if (developmentIpcMode) return;
  developmentIpcMode = true;
  developmentBodyTable = createDevelopmentWorkerIpcBodyTable();

  process.on("message", (message: unknown) => {
    let lane: DevelopmentWorkerIpcMessageLane;

    try {
      lane = validateDevelopmentWorkerIpcMessage(message);
    } catch (error) {
      failDevelopmentMessages(error);
      return;
    }

    let retainedMessage = message;
    const fields = message as Record<string, unknown>;

    if (
      lane === "frame" &&
      (fields.kind === "development-worker-wire-body-chunk-v1" ||
        fields.kind === "development-worker-wire-metadata-chunk-v1")
    )
      retainedMessage = { ...fields, bytes: new Uint8Array(fields.bytes as Uint8Array) };

    const receiver = developmentMessageReceivers[lane];

    if (receiver) {
      delete developmentMessageReceivers[lane];
      delete developmentMessageRejectors[lane];
      receiver(retainedMessage);
      return;
    }

    if (developmentMessages.frame.length + developmentMessages.acknowledgement.length >= 4) {
      failDevelopmentMessages(
        new TypeError("Development worker exceeded its bounded IPC receive window"),
      );
      return;
    }

    developmentMessages[lane].push(retainedMessage);
  });

  process.on("disconnect", () => {
    failDevelopmentMessages(new Error("Development worker parent disconnected its IPC channel"));
  });
}

function failDevelopmentMessages(error: unknown): void {
  if (developmentMessagesClosed) return;
  developmentMessageFailure = error;
  developmentMessagesClosed = true;
  for (const lane of ["frame", "acknowledgement"] as const) developmentMessages[lane].length = 0;

  for (const lane of ["frame", "acknowledgement"] as const) {
    developmentMessageRejectors[lane]?.(error);
    delete developmentMessageReceivers[lane];
    delete developmentMessageRejectors[lane];
  }
}

function readDevelopmentMessage(lane: DevelopmentWorkerIpcMessageLane): Promise<unknown> {
  const message = developmentMessages[lane].shift();

  if (message !== undefined) return Promise.resolve(message);
  if (developmentMessageFailure !== undefined) return Promise.reject(developmentMessageFailure);

  if (developmentMessagesClosed)
    return Promise.reject(new Error("Development worker IPC channel is closed"));

  return new Promise((resolve, reject) => {
    developmentMessageReceivers[lane] = resolve;
    developmentMessageRejectors[lane] = reject;
  });
}

function readDevelopmentFrameMessage(): Promise<unknown> {
  return readDevelopmentMessage("frame");
}

function readDevelopmentAcknowledgement(): Promise<unknown> {
  return readDevelopmentMessage("acknowledgement");
}

async function readDevelopmentControl(requestId: string, label: string): Promise<unknown> {
  if (!developmentBodyTable)
    throw new Error("Development worker has no request-scoped IPC body table");

  const message = await readDevelopmentWorkerIpcFrame(
    requestId,
    nextDevelopmentParentFrameId++,
    readDevelopmentFrameMessage,
    (value) => {
      if (typeof process.send !== "function")
        throw new Error("Development worker IPC channel is closed");

      validateDevelopmentWorkerIpcMessage(value);
      process.send(value);
    },
    undefined,
    "parent",
    developmentBodyTable,
  );

  if (typeof message !== "object" || message === null || Array.isArray(message))
    throw new TypeError(`${label} must be a record`);

  return message;
}

async function awaitDevelopmentSsrHandoff(requestId: string): Promise<void> {
  const value = await readDevelopmentControl(requestId, "Development SSR handoff frame");

  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError("Development SSR handoff frame must be a record");

  const hasContinuation = Object.hasOwn(value, "continuation");
  const fields = exactWorkerFields(
    value,
    hasContinuation ? ["kind", "requestId", "continuation"] : ["kind", "requestId"],
    "development SSR handoff frame",
  );
  const kind = fields.get("kind");

  if (
    fields.get("requestId") !== requestId ||
    (kind !== "handoff" && kind !== "cancel") ||
    (hasContinuation && (kind !== "cancel" || fields.get("continuation") !== null))
  )
    throw new Error("Development SSR handoff crossed its request or mode");

  await writeWorkerFrame({ kind: "handoff-ack", requestId, mode: kind });
}

async function writeWorkerFrame(
  value: unknown,
  productionFrameBodies?: ReadonlyMap<Blob, string>,
): Promise<void> {
  if (developmentIpcMode || productionFrameBodies) {
    if (
      typeof process.send !== "function" ||
      framedRequestId === undefined ||
      (!productionFrameBodies && !developmentBodyTable)
    )
      throw new Error(
        productionFrameBodies
          ? "Production project worker has no owned IPC channel"
          : "Development project worker has no parent IPC channel",
      );

    const frameId = productionFrameBodies ? 0 : nextDevelopmentWorkerFrameId++;

    await writeDevelopmentWorkerIpcFrame(
      framedRequestId,
      frameId,
      value,
      (message) => {
        validateDevelopmentWorkerIpcMessage(message);
        process.send!(message);
      },
      readDevelopmentAcknowledgement,
      undefined,
      "worker",
      productionFrameBodies ? undefined : developmentBodyTable,
      productionFrameBodies,
    );
    return;
  }

  await new Promise<void>((done, fail) => {
    process.stdout.write(`${PREFIX}${JSON.stringify(value)}\n`, (error) =>
      error ? fail(error) : done(),
    );
  });
}

async function writeDevelopmentBrowserPreparedFrame(
  requestId: string,
  preparation: ManagedBrowserPreparationV1,
  result: EncodedWorkerBuildResult,
): Promise<{
  readonly frame: ReturnType<typeof createDevelopmentBrowserPreparedFrame>;
  readonly digest: string;
}> {
  const frame = createDevelopmentBrowserPreparedFrame(requestId, preparation, result);
  const digest = developmentBrowserPreparedFrameDigest(frame);

  await writeWorkerFrame(frame);
  return Object.freeze({ frame, digest });
}

async function awaitDevelopmentBrowserFinalization(
  requestId: string,
  preparation: ManagedBrowserPreparationV1,
  preparedFrameDigest: string,
): Promise<
  { readonly frame: object; readonly data: Readonly<Record<string, unknown>> } | undefined
> {
  const value = await readDevelopmentControl(requestId, "Development browser finalization frame");

  if (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Reflect.get(value, "kind") === "cancel"
  ) {
    const cancel = exactWorkerFields(
      value,
      ["kind", "requestId", "continuation"],
      "development browser cancellation frame",
    );

    if (cancel.get("requestId") !== requestId || cancel.get("continuation") !== null)
      throw new Error("Development browser cancellation crossed its original request");

    await writeWorkerFrame({ kind: "handoff-ack", requestId, mode: "cancel" });
    return undefined;
  }

  const data = decodeDevelopmentBrowserFinalizeFrame(
    value,
    requestId,
    preparation.assetAttemptId,
    preparedFrameDigest,
  );

  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError("Development browser finalization frame must remain its original record");

  return Object.freeze({ frame: value, data });
}

async function writeDevelopmentBrowserFinalizedFrame(
  requestId: string,
  preparation: ManagedBrowserPreparationV1,
  preparedFrameDigest: string,
  result: EncodedWorkerBuildResult,
  finalization: ManagedDevelopmentBrowserFinalizationV1,
): Promise<boolean> {
  const frame = createDevelopmentBrowserFinalizedFrame(
    requestId,
    preparation.assetAttemptId,
    preparedFrameDigest,
    result,
    finalization.legacyResult,
    finalization.managedOutputObservation,
  );

  await writeWorkerFrame(frame);
  const observationDigest = frame.managedOutputObservation?.sha256;
  const acknowledgement = await readDevelopmentControl(
    requestId,
    "Development browser finalization ACK",
  );

  if (
    typeof acknowledgement === "object" &&
    acknowledgement !== null &&
    !Array.isArray(acknowledgement) &&
    Reflect.get(acknowledgement, "kind") === "cancel"
  ) {
    const cancel = exactWorkerFields(
      acknowledgement,
      ["kind", "requestId", "continuation"],
      "development browser cancellation frame",
    );

    if (cancel.get("requestId") !== requestId || cancel.get("continuation") !== null)
      throw new Error("Development browser cancellation crossed its original request");

    await writeWorkerFrame({ kind: "handoff-ack", requestId, mode: "cancel" });
    return false;
  }

  assertDevelopmentBrowserFinalizeAcknowledgement(
    acknowledgement,
    requestId,
    preparation.assetAttemptId,
    preparedFrameDigest,
    observationDigest,
  );
  await writeWorkerFrame({
    kind: "browser-finalized-acknowledged",
    requestId,
    assetAttemptId: preparation.assetAttemptId,
    preparedFrameDigest,
    ...(observationDigest === undefined
      ? {}
      : { managedOutputObservationSha256: observationDigest }),
  });
  return true;
}

async function encodeBlobMap(
  value: ReadonlyMap<string, Blob>,
  rawBytes = false,
): Promise<readonly (readonly [string, string, string | Uint8Array])[]> {
  return await Promise.all(
    [...value].map(async ([path, blob]) => {
      const entry: readonly [string, string, string | Uint8Array] = [
        path,
        blob.type,
        rawBytes
          ? new Uint8Array(await blob.arrayBuffer())
          : Buffer.from(await blob.arrayBuffer()).toString("base64"),
      ];

      return entry;
    }),
  );
}

function isDevelopmentSsrBuildResult(
  value: PreparedBuild | DevelopmentSsrBuildResultV1,
): value is DevelopmentSsrBuildResultV1 {
  return "kind" in value && value.kind === "development-ssr-build-v1";
}

function exactWorkerFields(
  value: unknown,
  keys: readonly string[],
  label: string,
): Map<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError(`${label} must be a record`);

  const actual = Reflect.ownKeys(value);

  if (
    actual.length !== keys.length ||
    actual.some((key) => typeof key !== "string" || !keys.includes(key))
  )
    throw new TypeError(`${label} has unknown or missing fields`);

  const result = new Map<string, unknown>();

  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable)
      throw new TypeError(`${label}.${key} must be an own data field`);

    result.set(key, descriptor.value);
  }

  return result;
}

function projectWorkerProfile(filename: string): ProjectWorkerProfile {
  const path = filename.replaceAll("\\", "/").toLowerCase();

  if (path.endsWith("/dist/development/project-worker.js")) return "development";
  if (path.endsWith("/dist/project-worker.js")) return "default";

  throw new TypeError("Project worker is running from an unsupported package target");
}

async function verifySelectedWorkerProfile(request: Request): Promise<string> {
  const actualPath = await realpath(fileURLToPath(import.meta.url));
  const actualUrl = pathToFileURL(actualPath).href;
  const resolvedUrl = import.meta.resolve("#hesperia-project-worker");
  const resolvedPath = await realpath(fileURLToPath(resolvedUrl));
  const requestedPath = await realpath(fileURLToPath(request.selectedWorkerUrl));
  const profile = projectWorkerProfile(actualPath);

  if (
    actualPath !== resolvedPath ||
    actualPath !== requestedPath ||
    profile !== request.workerProfile ||
    (request.kind === "development" && profile !== "development")
  )
    throw new TypeError(
      "Project worker's actual package profile does not match its selected request",
    );

  return actualUrl;
}

try {
  const requestLine = await readWorkerLine();

  if (requestLine === undefined) throw new TypeError("Project worker request input is empty");

  const request = JSON.parse(requestLine) as Request;

  productionIpcMode = request.kind === "build" && request.development === false;

  if (request.kind === "development" || productionIpcMode) enableDevelopmentIpc();

  if (
    (request.kind === "development" || (request.kind === "build" && productionIpcMode)) &&
    typeof request.requestId === "string"
  )
    framedRequestId = request.requestId;

  selectedWorkerUrl = await verifySelectedWorkerProfile(request);
  const root = process.cwd();

  if (request.kind === "check") {
    const diagnostics = await checkProjectLocal(root);

    response = { ok: true, workerUrl: selectedWorkerUrl, value: diagnostics };
  } else if (request.kind === "check-command") {
    response = {
      ok: true,
      workerUrl: selectedWorkerUrl,
      value: await checkProjectCommandLocal(root),
    };
  } else if (request.kind === "check-lint-selection") {
    response = {
      ok: true,
      workerUrl: selectedWorkerUrl,
      value: await readProjectLintEngineLocal(root),
    };
  } else if (request.kind === "build") {
    if (!Object.hasOwn(request, "development") || typeof request.development !== "boolean")
      throw new TypeError("A project worker build requires a boolean development flag");

    if (
      typeof request.requestId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
        request.requestId,
      )
    )
      throw new TypeError("Project worker build request requires its exact identity");

    const adapter = Object.hasOwn(request, "adapter")
      ? snapshotCloudflareAdapterBuildInput(request.adapter)
      : undefined;

    if (adapter && request.development !== false)
      throw new TypeError("Cloudflare adapter setup requires a production build");

    const build = await prepareBuildLocal(root, request.development, adapter);

    if (productionIpcMode) {
      const encoded = await encodeProductionBuildForIpc(build, request.requestId);

      productionBodies = encoded.bodies;
      response = { ok: true, workerUrl: selectedWorkerUrl, value: encoded.value };
    } else {
      response = {
        ok: true,
        workerUrl: selectedWorkerUrl,
        value: await encodePreparedBuild(build, request.development, request.requestId),
      };
    }
  } else if (request.kind === "development") {
    if (
      typeof request.requestId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
        request.requestId,
      )
    )
      throw new TypeError("Development project worker request requires its exact identity");

    const session: DevelopmentSsrBuildSessionV1 = {
      requestId: request.requestId,
      enrollPluginWatch: (() => {
        let nextWatchId = 0;
        let queued: Promise<void> = Promise.resolve();

        return (watch) => {
          const task = queued.then(async () => {
            const watchId = ++nextWatchId;

            await writeWorkerFrame({ kind: "watch", requestId: request.requestId, watchId, watch });
            const value = await readDevelopmentControl(
              request.requestId,
              "Development SSR watch acknowledgement",
            );

            if (typeof value !== "object" || value === null || Array.isArray(value))
              throw new TypeError("Development SSR watch acknowledgement must be a record");

            const ok = Reflect.get(value, "ok");
            const expected = [
              "kind",
              "requestId",
              "watchId",
              "ok",
              ...(ok === false ? ["message"] : []),
            ];
            const fields = exactWorkerFields(
              value,
              expected,
              "development SSR watch acknowledgement",
            );

            if (
              fields.get("kind") !== "watch-ack" ||
              fields.get("requestId") !== request.requestId ||
              fields.get("watchId") !== watchId ||
              typeof fields.get("ok") !== "boolean"
            )
              throw new Error("Development SSR watch acknowledgement crossed its declaration");

            if (fields.get("ok") === false) {
              const message = fields.get("message");

              throw new Error(
                typeof message === "string" ? message : "The parent rejected a plugin watch",
              );
            }
          });

          queued = task.catch(() => undefined);
          return task;
        };
      })(),
      async continueWithSelection(frame) {
        await writeWorkerFrame({ kind: "prepared", requestId: request.requestId, frame });
        const next = exactWorkerFields(
          await readDevelopmentControl(request.requestId, "Development SSR parent continuation"),
          ["kind", "requestId", "continuation"],
          "development SSR parent frame",
        );

        if (next.get("requestId") !== request.requestId)
          throw new Error("Development SSR parent frame belongs to a different request");

        if (next.get("kind") === "cancel")
          throw new Error("Development SSR parent cancelled the retained preparation");

        if (next.get("kind") !== "continue")
          throw new Error("Development SSR parent sent an unsupported continuation frame");

        return next.get("continuation");
      },
    };
    const build = await prepareDevelopmentProjectLocal(root, session);

    if (isDevelopmentSsrBuildResult(build)) {
      const capture = build.capture;
      const publicFiles = capture.browser.publicFiles;
      const hasPublicFiles = Object.hasOwn(capture.browser, "publicFiles");

      if (
        (capture.browser.hosting.version === 1 && hasPublicFiles) ||
        (capture.browser.hosting.version === 2 && (!hasPublicFiles || publicFiles === undefined))
      )
        throw new TypeError("Development SSR browser maps do not match their Hosting version");

      const encodedPublicFiles =
        publicFiles === undefined ? undefined : encodeBlobMap(publicFiles, true);
      const browserFiles = await Promise.all([
        encodeBlobMap(capture.browser.files, true),
        encodedPublicFiles,
        encodeBlobMap(capture.serverFiles, true),
      ]);
      const encoded = {
        ...build,
        capture: {
          ...capture,
          browser: {
            ...capture.browser,
            files: browserFiles[0],
            ...(browserFiles[1] === undefined ? {} : { publicFiles: browserFiles[1] }),
          },
          serverFiles: browserFiles[2],
        },
      };

      await writeWorkerFrame({ kind: "complete", requestId: request.requestId, result: encoded });
      await awaitDevelopmentSsrHandoff(request.requestId);
    } else {
      const preparation =
        build.hosting.mode === "development"
          ? readDevelopmentBrowserPreparation(build as BrowserBuild, request.requestId)
          : undefined;

      if (preparation) {
        const encoded = await encodePreparedBuild(build, true, request.requestId, true);
        const prepared = await writeDevelopmentBrowserPreparedFrame(
          request.requestId,
          preparation,
          encoded,
        );
        const finalization = await awaitDevelopmentBrowserFinalization(
          request.requestId,
          preparation,
          prepared.digest,
        );

        if (!finalization) {
          status = 1;
        } else {
          const finalized = await finalizeDevelopmentBrowserBuild(
            build as BrowserBuild,
            request.requestId,
            prepared.frame,
            prepared.digest,
            finalization.frame,
            finalization.data,
          );
          const acknowledged = await writeDevelopmentBrowserFinalizedFrame(
            request.requestId,
            preparation,
            prepared.digest,
            prepared.frame.result,
            finalized,
          );

          if (!acknowledged) status = 1;
        }
      } else {
        const encoded = await encodePreparedBuild(build, true, request.requestId, true);

        await writeWorkerFrame({
          kind: "browser-complete",
          requestId: request.requestId,
          result: encoded,
        });
      }
    }

    await new Promise<void>((done, fail) => {
      process.stdout.once("error", fail);
      process.stdout.end(done);
    });
    input.close();
    process.exit(status);
  } else if (request.kind === "editor") {
    const configuration = await readConfiguration(root);
    const sources = new Map(request.sources);
    const wire = await preparePluginEditorWire(sources, root, configuration);

    response = { ok: true, workerUrl: selectedWorkerUrl, value: wire };
  } else throw new TypeError("Unknown project worker request");
} catch (error) {
  const value = error instanceof Error ? error : new Error(String(error));
  const details = value as Error & { diagnostics?: unknown; watch?: unknown };
  const diagnostics = details.diagnostics;
  const watch = value.name === "ProjectError" ? details.watch : undefined;

  if (framedRequestId !== undefined && !productionIpcMode) {
    response = {
      kind: "failed",
      requestId: framedRequestId,
      result: {
        name: value.name,
        message: value.message,
        ...(Array.isArray(diagnostics) ? { diagnostics } : {}),
        ...(watch !== undefined ? { watch: structuredClone(watch) } : {}),
      },
    };
    status = 1;

    if (developmentIpcMode) {
      await writeWorkerFrame(response);
      input.close();
      process.exit(status);
    }

    await new Promise<void>((done, fail) => {
      process.stdout.once("error", fail);
      process.stdout.end(`${PREFIX}${JSON.stringify(response)}\n`, done);
    });
    input.close();
    process.exit(status);
  }

  response = {
    ok: false,
    ...(selectedWorkerUrl === undefined ? {} : { workerUrl: selectedWorkerUrl }),
    error: {
      name: value.name,
      message: value.message,
      ...(Array.isArray(diagnostics) ? { diagnostics } : {}),
      ...(watch !== undefined ? { watch: structuredClone(watch) } : {}),
    },
  };
  status = 1;
}

if (productionIpcMode) {
  await writeWorkerFrame(response, productionBodies ?? new Map<Blob, string>());
  input.close();

  await new Promise<void>((done, fail) => {
    process.stdout.once("error", fail);
    process.stdout.end(done);
  });
} else {
  await new Promise<void>((done, fail) => {
    process.stdout.once("error", fail);

    process.stdout.end(`${PREFIX}${JSON.stringify(response)}\n`, done);
  });
}

process.exit(status);
