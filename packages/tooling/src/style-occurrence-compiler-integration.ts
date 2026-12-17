import { isDeepStrictEqual } from "node:util";
import {
  captureBrowserStyleInput,
  readBrowserStyleInputEdges,
  readBrowserStyleInputOwners,
  type BrowserStyleInput,
  type CheckingSession,
  type ModuleResolver,
  type ProjectCompilation,
} from "@hesperia/compiler/tooling";
import {
  compareProvisionalStyleResolverFork,
  type ProvisionalStyleOccurrenceWitness,
} from "./style-occurrence-witness.ts";

type FirstEmissionOptions = NonNullable<
  Parameters<typeof import("@hesperia/compiler/tooling").emitCheckingSession>[1]
>;

type SelectedSource = {
  readonly filename: string;
  readonly source: string;
  readonly specifiers: readonly string[];
};

type OfflineStyleJoin = {
  readonly state: "partial";
  readonly reasons: readonly string[];
  readonly selected: readonly SelectedSource[];
  readonly excluded: readonly string[];
  readonly outOfPopulation: readonly {
    readonly importer: string;
    readonly start: number;
    readonly specifier: string;
  }[];
  readonly firstOptions: FirstEmissionOptions;
  readonly session: CheckingSession;
  readonly ticket?: BrowserStyleInput;
};

/**
 * Prepare an optional offline join at the first browser-emission boundary.
 * This helper is not a production caller and never changes the stock emission or guard.
 * Even a returned ticket covers only selected session modules and cannot admit topology.
 */
export function prepareOfflineBrowserStyleJoin(input: {
  readonly witness: ProvisionalStyleOccurrenceWitness;
  readonly session: CheckingSession;
  readonly checkingResolver: ModuleResolver;
  readonly topologyResolver: ModuleResolver;
  readonly firstOptions: FirstEmissionOptions;
}): OfflineStyleJoin {
  const { witness, session, checkingResolver, topologyResolver, firstOptions } = input;
  const reasons = [
    "unproved-complete-recursive-source-closure",
    "unproved-original-discovery-and-augmentation-admission",
    "unproved-independent-new-or-regenerated-owner-expectation",
    "unproved-selected-alias-table",
    "unproved-styled-emission-and-mapped-output",
    "unproved-earlier-resolver-fork-history",
  ];
  const selected: SelectedSource[] = [];
  const excluded: string[] = [];

  for (const row of witness.sources) {
    if (!session.analyses.has(row.filename)) {
      excluded.push(row.filename);
      continue;
    }

    selected.push(
      Object.freeze({
        filename: row.filename,
        source: row.source,
        specifiers: Object.freeze(
          witness.occurrences
            .filter((occurrence) => occurrence.importer === row.filename)
            .map((occurrence) => occurrence.specifier),
        ),
      }),
    );
  }

  const outOfPopulation = witness.occurrences.flatMap((occurrence) =>
    occurrence.edge.kind === "resolved" && !occurrence.edge.inPopulation
      ? [
          Object.freeze({
            importer: occurrence.importer,
            start: occurrence.start,
            specifier: occurrence.specifier,
          }),
        ]
      : [],
  );
  const result = (ticket?: BrowserStyleInput): OfflineStyleJoin =>
    Object.freeze({
      state: "partial",
      reasons: Object.freeze([...reasons]),
      selected: Object.freeze(selected),
      excluded: Object.freeze(excluded),
      outOfPopulation: Object.freeze(outOfPopulation),
      firstOptions,
      session,
      ...(ticket ? { ticket } : {}),
    });

  if (witness.status !== "captured" || witness.resolver !== checkingResolver) {
    reasons.push("early-occurrence-witness-not-retained-through-checking-resolver");
    return result();
  }

  if (
    firstOptions.resolution !== topologyResolver ||
    topologyResolver === checkingResolver ||
    !topologyResolver.preservesGeneratedForkOf(checkingResolver)
  ) {
    reasons.push("selected-topology-resolver-not-the-immediate-checking-fork");
    return result();
  }

  if (selected.length === 0) {
    reasons.push("no-selected-original-session-module");
    return result();
  }

  try {
    const fork = compareProvisionalStyleResolverFork(witness, checkingResolver, topologyResolver);

    if (fork.status !== "retained") {
      reasons.push("selected-topology-source-or-edge-fork-unproved", ...fork.reasons);
      return result();
    }

    const ticket = captureBrowserStyleInput(session, checkingResolver, firstOptions, selected);

    if (!ticket) {
      reasons.push("compiler-input-not-issued");
      return result();
    }

    for (const row of selected) {
      const occurrences = witness.occurrences.filter((item) => item.importer === row.filename);
      const checked = readBrowserStyleInputEdges(ticket, session, row.filename);

      if (!checked || checked.length !== occurrences.length) {
        reasons.push("checked-occurrence-edges-unavailable:" + row.filename);
        return result();
      }

      for (const [index, occurrence] of occurrences.entries()) {
        const edge = occurrence.edge;

        if (
          edge.kind === "missing" ||
          !isDeepStrictEqual(checked[index], JSON.parse(edge.encoding))
        ) {
          reasons.push("checked-occurrence-edge-differs:" + row.filename + ":" + occurrence.start);
          return result();
        }
      }
    }

    return result(ticket);
  } catch {
    reasons.push("compiler-input-or-edge-read-failed");
    return result();
  }
}

/**
 * Read only the first original raw result. No second emission, retry, mapping, or topology admission is performed.
 */
export function readOfflineBrowserStyleOwners(
  join: OfflineStyleJoin,
  raw: ProjectCompilation,
): Readonly<{
  readonly state: "partial";
  readonly reasons: readonly string[];
  readonly owners?: ReturnType<typeof readBrowserStyleInputOwners>;
}> {
  const reasons = [...join.reasons];

  if (!join.ticket) {
    reasons.push("compiler-input-not-issued");
    return Object.freeze({ state: "partial", reasons: Object.freeze(reasons) });
  }

  try {
    const owners = readBrowserStyleInputOwners(join.ticket, join.session, raw);

    if (!owners) {
      reasons.push("original-raw-owner-read-unavailable");
      return Object.freeze({ state: "partial", reasons: Object.freeze(reasons) });
    }

    return Object.freeze({ state: "partial", reasons: Object.freeze(reasons), owners });
  } catch {
    reasons.push("original-raw-owner-read-failed");
    return Object.freeze({ state: "partial", reasons: Object.freeze(reasons) });
  }
}
