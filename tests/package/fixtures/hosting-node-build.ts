import { prepareBuild, writeBuild } from "@hesperia/tooling";

const [application] = process.argv.slice(2);

if (!application) throw new TypeError("Expected the Node/fetch application directory");

interface NativeEmissionFailureEvidence {
  readonly phase: string;
  readonly callbackFailures: readonly {
    readonly kind: string;
    readonly path: string;
    readonly importer?: string;
    readonly namespace: string;
    readonly nativeKind?: string;
    readonly failure: { readonly value: unknown };
  }[];
}

function summarizeBuildFailure(value: unknown) {
  return value instanceof Error
    ? { name: value.name, message: value.message.slice(0, 500) }
    : { kind: typeof value };
}

const prepared = await prepareBuild(application).catch((error: unknown) => {
  try {
    const seen = new Set<Error>();

    for (
      let cause: unknown = error;
      cause instanceof Error && !seen.has(cause);
      cause = cause.cause
    ) {
      seen.add(cause);
      const evidence = Object.getOwnPropertyDescriptor(cause, "nativeSourceEmissionEvidence")
        ?.value as NativeEmissionFailureEvidence | undefined;

      if (!evidence) continue;

      const buildCause = cause.cause;

      console.error(
        "Installed Node native emission failure",
        JSON.stringify({
          phase: evidence.phase,
          callbackFailureCount: evidence.callbackFailures.length,
          callbacks: evidence.callbackFailures
            .slice(0, 8)
            .map(({ kind, path, importer, namespace, nativeKind, failure }) => ({
              kind,
              path,
              importer,
              namespace,
              nativeKind,
              failure: summarizeBuildFailure(failure.value),
            })),
          cause: summarizeBuildFailure(buildCause),
          errors:
            buildCause instanceof AggregateError
              ? buildCause.errors.slice(0, 8).map(summarizeBuildFailure)
              : [],
        }),
      );
      break;
    }
  } catch {
    // Reporting must preserve the original build rejection.
  }

  throw error;
});

if (
  prepared.buildKind !== "production-server-v3" ||
  prepared.control.kind !== "server" ||
  prepared.control.productionTarget.descriptorIdentity !== "hesperia.target/node-fetch/1" ||
  prepared.control.productionTarget.declaration.runtime !== "node" ||
  prepared.control.productionTarget.declaration.profile !== "fetch"
)
  throw new TypeError("The installed producer did not create a completed Node/fetch server build");

if (
  !prepared.hosting.serverPages.some(
    (page) =>
      page.projection.producer === "ssr" &&
      page.projection.activation === "hydrate" &&
      page.projection.delivery === "complete" &&
      page.projection.hydrationMismatch === "client-remount",
  )
)
  throw new TypeError("The completed Node/fetch build has no complete SSR hydration page");

const buildDirectory = await writeBuild(application, prepared);

process.stdout.write(
  `${JSON.stringify({
    buildDirectory,
    descriptorIdentity: prepared.control.productionTarget.descriptorIdentity,
    target: prepared.control.productionTarget.declaration,
    pageCount: prepared.hosting.serverPages.length,
  })}\n`,
);
