import { resolve } from "node:path";
import { parseSync } from "oxc-parser";
import type { ModuleResolver } from "@hesperia/compiler/tooling";

type CapturedEdge =
  | { readonly kind: "missing" }
  | { readonly kind: "failed"; readonly encoding: string }
  | {
      readonly kind: "resolved";
      readonly encoding: string;
      readonly target: string;
      readonly inPopulation: boolean;
    };

type SourceRow = {
  readonly filename: string;
  readonly source: string;
  readonly lexical: string | undefined;
  readonly canonical: string | undefined;
  readonly capturedSourceMatches: boolean;
};

type Occurrence = {
  readonly ordinal: number;
  readonly importer: string;
  readonly start: number;
  readonly end: number;
  readonly specifier: string;
  readonly edge: CapturedEdge;
};

type Incomplete = { readonly filename: string; readonly reason: string };

/** A source/edge observation; this does not issue a checked-session or topology claim. */
export type ProvisionalStyleOccurrenceWitness = {
  readonly status: "captured" | "incomplete";
  readonly graphClosure: "unproved";
  readonly sessionResolverLink: "unproved";
  readonly aliasTableLink: "unproved";
  readonly resolver: ModuleResolver;
  readonly conditions: readonly string[];
  readonly aliases: readonly (readonly [string, string])[];
  readonly aliasOrigins: string;
  readonly sources: readonly SourceRow[];
  readonly occurrences: readonly Occurrence[];
  readonly incomplete: readonly Incomplete[];
};

function key(filename: string): string {
  const normalized = resolve(filename).replaceAll("\\", "/");

  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

/** Read pre-pinned requests only. Missing requests remain missing and are never resolved here. */
export function captureProvisionalStyleOccurrences(
  sources: ReadonlyMap<string, string>,
  resolution: ModuleResolver,
  aliases: ReadonlyMap<string, string>,
): ProvisionalStyleOccurrenceWitness {
  const incomplete: Incomplete[] = [];
  const retainedSources = new Map(
    resolution.capturedSources.map((item) => [key(item.filename), item]),
  );
  const rows: SourceRow[] = [];

  for (const [filename, source] of sources) {
    const identity = resolution.capturedPathIdentity(filename);
    const captured = identity ? retainedSources.get(key(identity.canonicalPath)) : undefined;
    const capturedSourceMatches = captured !== undefined && captured.source === source;

    if (!identity || !capturedSourceMatches)
      incomplete.push(Object.freeze({ filename, reason: "source-identity-or-bytes-unavailable" }));

    rows.push(
      Object.freeze({
        filename,
        source,
        lexical: identity?.lexicalPath,
        canonical: identity?.canonicalPath,
        capturedSourceMatches,
      }),
    );
  }

  const population = new Set(rows.flatMap((row) => (row.canonical ? [key(row.canonical)] : [])));
  const occurrences: Occurrence[] = [];

  for (const row of rows) {
    if (/\.d\.(?:ts|mts|cts)$/iu.test(row.filename)) continue;

    if (!/\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/iu.test(row.filename)) {
      incomplete.push(Object.freeze({ filename: row.filename, reason: "unsupported-source-kind" }));
      continue;
    }

    try {
      const ts = /\.(?:ts|tsx|mts|cts)$/iu.test(row.filename);
      const parsed = parseSync(row.filename, row.source, {
        lang: row.filename.endsWith(".tsx") ? "tsx" : ts ? "ts" : "jsx",
        astType: ts ? "ts" : "js",
        range: true,
        sourceType: "module",
      });

      if (parsed.errors.length) {
        incomplete.push(Object.freeze({ filename: row.filename, reason: "parser-diagnostics" }));
        continue;
      }

      for (const node of parsed.program.body as readonly {
        readonly type: string;
        readonly start: number;
        readonly end: number;
        readonly importKind?: string;
        readonly exportKind?: string;
        readonly specifiers?: readonly {
          readonly importKind?: string;
          readonly exportKind?: string;
        }[];
        readonly source?: { readonly value?: unknown } | null;
      }[]) {
        if (
          node.type !== "ImportDeclaration" &&
          node.type !== "ExportNamedDeclaration" &&
          node.type !== "ExportAllDeclaration"
        )
          continue;

        if (node.importKind === "type" || node.exportKind === "type") continue;

        const specifiers = node.specifiers ?? [];

        if (
          node.type === "ImportDeclaration" &&
          specifiers.length > 0 &&
          specifiers.every((item) => item.importKind === "type")
        )
          continue;

        if (
          node.type === "ExportNamedDeclaration" &&
          specifiers.length > 0 &&
          specifiers.every((item) => item.exportKind === "type")
        )
          continue;

        if (!node.source) continue;

        if (
          typeof node.source.value !== "string" ||
          !Number.isInteger(node.start) ||
          !Number.isInteger(node.end) ||
          node.start < 0 ||
          node.end < node.start ||
          node.end > row.source.length
        ) {
          incomplete.push(
            Object.freeze({ filename: row.filename, reason: "unsupported-static-occurrence" }),
          );
          continue;
        }

        const specifier = node.source.value;
        const observed = resolution.capturedRequestEdge(row.filename, specifier);
        let edge: CapturedEdge;

        if (!observed) {
          edge = Object.freeze({ kind: "missing" });
          incomplete.push(
            Object.freeze({ filename: row.filename, reason: "static-edge-not-captured" }),
          );
        } else if (observed.outcome === "failed") {
          edge = Object.freeze({ kind: "failed", encoding: JSON.stringify(observed) });
        } else {
          edge = Object.freeze({
            kind: "resolved",
            encoding: JSON.stringify(observed),
            target: observed.resolvedFilename,
            inPopulation: population.has(key(observed.resolvedFilename)),
          });
        }

        occurrences.push(
          Object.freeze({
            ordinal: occurrences.length,
            importer: row.filename,
            start: node.start,
            end: node.end,
            specifier,
            edge,
          }),
        );
      }
    } catch {
      incomplete.push(Object.freeze({ filename: row.filename, reason: "occurrence-read-failed" }));
    }
  }

  let aliasOrigins: string | undefined;

  try {
    aliasOrigins = JSON.stringify(resolution.capturedGeneratedAliasOrigins);
  } catch {
    incomplete.push(Object.freeze({ filename: "", reason: "alias-origin-read-failed" }));
  }

  if (aliasOrigins === undefined)
    incomplete.push(Object.freeze({ filename: "", reason: "alias-origin-encoding-unavailable" }));

  return Object.freeze({
    status: incomplete.length ? "incomplete" : "captured",
    graphClosure: "unproved",
    sessionResolverLink: "unproved",
    aliasTableLink: "unproved",
    resolver: resolution,
    conditions: Object.freeze([...resolution.activeConditions]),
    aliases: Object.freeze(
      [...aliases].map(([specifier, filename]) => Object.freeze([specifier, filename] as const)),
    ),
    aliasOrigins: aliasOrigins ?? "[]",
    sources: Object.freeze(rows),
    occurrences: Object.freeze(occurrences),
    incomplete: Object.freeze(incomplete),
  });
}

/** Compare an actual immediate resolver fork without establishing which resolver a session owns. */
export function compareProvisionalStyleResolverFork(
  witness: ProvisionalStyleOccurrenceWitness,
  previous: ModuleResolver,
  next: ModuleResolver,
): Readonly<{
  readonly status: "retained" | "unproved";
  readonly reasons: readonly string[];
  readonly continuation?: ProvisionalStyleOccurrenceWitness;
}> {
  const reasons: string[] = [];

  if (witness.status !== "captured") reasons.push("initial-witness-incomplete");
  if (previous !== witness.resolver) reasons.push("previous-resolver-is-not-witness-anchor");
  if (!next.preservesGeneratedForkOf(previous)) reasons.push("not-an-immediate-recorded-fork");

  if (JSON.stringify(next.activeConditions) !== JSON.stringify(witness.conditions))
    reasons.push("conditions-changed");

  if (!next.resumeCheckingIntact()) reasons.push("resume-binding-not-intact");

  const captured = new Map(next.capturedSources.map((item) => [key(item.filename), item]));

  for (const row of witness.sources) {
    const identity = next.capturedPathIdentity(row.filename);
    const selected = identity ? captured.get(key(identity.canonicalPath)) : undefined;

    if (
      !identity ||
      identity.lexicalPath !== row.lexical ||
      identity.canonicalPath !== row.canonical ||
      selected?.source !== row.source
    )
      reasons.push("source-changed-or-missing:" + row.filename);
  }

  for (const occurrence of witness.occurrences) {
    const selected = next.capturedRequestEdge(occurrence.importer, occurrence.specifier);
    const expected = occurrence.edge;

    if (expected.kind === "missing" || !selected || JSON.stringify(selected) !== expected.encoding)
      reasons.push("edge-changed-or-missing:" + occurrence.importer + ":" + occurrence.start);
  }

  try {
    const currentOrigins = next.capturedGeneratedAliasOrigins;
    const originalOrigins = JSON.parse(witness.aliasOrigins) as readonly {
      readonly aliasSpecifier: string;
    }[];

    for (const origin of originalOrigins) {
      const current = currentOrigins.find((item) => item.aliasSpecifier === origin.aliasSpecifier);

      if (!current || JSON.stringify(current) !== JSON.stringify(origin))
        reasons.push("alias-origin-changed:" + origin.aliasSpecifier);
    }
  } catch {
    reasons.push("alias-origin-read-failed");
  }

  return Object.freeze({
    status: reasons.length ? "unproved" : "retained",
    reasons: Object.freeze(reasons),
    ...(reasons.length ? {} : { continuation: Object.freeze({ ...witness, resolver: next }) }),
  });
}
