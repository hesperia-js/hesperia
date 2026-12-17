import type { FilesystemStaticBootstrapPlanV1 } from "@hesperia/hosting/internal";
import { captureStaticIdentityGraphV1, type StaticIdentityGraphV1 } from "./static-instances.ts";

type FilesystemStaticPlanFrameV1 = Omit<FilesystemStaticBootstrapPlanV1, "routeRequest"> & {
  readonly routeRequest: Omit<FilesystemStaticBootstrapPlanV1["routeRequest"], "inputs">;
};

/** Source program and in-memory tuple witnesses for one captured row-plan population. */
export interface FilesystemStaticRowPlanProgramV1 {
  /** Fixed source text that materializes the captured plans from the graph literals. */
  readonly source: string;
  /** Exact graph tuples encoded from each plan's actual route request inputs. */
  readonly identityGraphs: readonly StaticIdentityGraphV1[];
}

/**
 * Build one fixed plan program whose row inputs use the existing passive identity graph.
 *
 * @param plans Actual complete bootstrap plans for the selected row population.
 * @returns The fixed source and the exact graph tuples serialized into it.
 * @throws TypeError when graph capture fails or the plan frames cannot be serialized.
 */
export function createFilesystemStaticRowPlanSource(
  plans: readonly FilesystemStaticBootstrapPlanV1[],
): FilesystemStaticRowPlanProgramV1 {
  const frames: FilesystemStaticPlanFrameV1[] = [];
  const graphs: StaticIdentityGraphV1[] = [];

  for (const plan of plans) {
    graphs.push(captureStaticIdentityGraphV1(plan.routeRequest.inputs));

    const { inputs, ...routeRequest } = plan.routeRequest;

    void inputs;
    frames.push({ ...plan, routeRequest });
  }

  const framesJson = JSON.stringify(frames);
  const graphsJson = JSON.stringify(graphs);

  if (framesJson === undefined || graphsJson === undefined)
    throw new TypeError("The captured static row plans must be literal data");

  const source = [
    'import type { FilesystemStaticBootstrapPlanV1 } from "@hesperia/hosting/internal";',
    "",
    'type StaticIdentityNumberV1 = number | "NaN" | "Infinity" | "-Infinity" | "-0";',
    "type StaticIdentityGraphValueV1 =",
    '  | readonly ["null"]',
    '  | readonly ["undefined"]',
    '  | readonly ["string", string]',
    '  | readonly ["boolean", boolean]',
    '  | readonly ["number", StaticIdentityNumberV1]',
    '  | readonly ["bigint", string]',
    '  | readonly ["reference", number];',
    "type StaticIdentityGraphPropertyV1 = readonly [",
    "  string,",
    "  StaticIdentityGraphValueV1,",
    "  boolean,",
    "  boolean,",
    "  boolean,",
    "];",
    "type StaticIdentityGraphBaseV1 = readonly [",
    "  readonly StaticIdentityGraphPropertyV1[],",
    "  boolean,",
    "];",
    "type StaticIdentityGraphMapEntryV1 = readonly [",
    "  StaticIdentityGraphValueV1,",
    "  StaticIdentityGraphValueV1,",
    "];",
    "type StaticIdentityGraphObjectV1 =",
    '  | readonly ["array", number, boolean, StaticIdentityGraphBaseV1]',
    '  | readonly ["date", StaticIdentityGraphValueV1, StaticIdentityGraphBaseV1]',
    "  | readonly [",
    '      "map",',
    "      readonly StaticIdentityGraphMapEntryV1[],",
    "      StaticIdentityGraphBaseV1,",
    "    ]",
    '  | readonly ["set", readonly StaticIdentityGraphValueV1[], StaticIdentityGraphBaseV1]',
    '  | readonly ["object", boolean, StaticIdentityGraphBaseV1];',
    "type StaticIdentityGraphV1 = readonly [",
    "  StaticIdentityGraphValueV1,",
    "  readonly StaticIdentityGraphObjectV1[],",
    "];",
    'type StaticPlanFrameV1 = Omit<FilesystemStaticBootstrapPlanV1, "routeRequest"> & {',
    '  readonly routeRequest: Omit<FilesystemStaticBootstrapPlanV1["routeRequest"], "inputs">;',
    "};",
    "const __hesperia_static_plan_frames_v1: readonly StaticPlanFrameV1[] = " + framesJson + ";",
    "const __hesperia_static_identity_graph_v1: readonly StaticIdentityGraphV1[] = " +
      graphsJson +
      ";",
    "",
    "function decodeStaticIdentityValueV1(",
    "  value: StaticIdentityGraphValueV1,",
    "  objects: readonly object[],",
    "): unknown {",
    "  switch (value[0]) {",
    '    case "null":',
    "      return null;",
    '    case "undefined":',
    "      return undefined;",
    '    case "string":',
    '    case "boolean":',
    "      return value[1];",
    '    case "number":',
    '      if (value[1] === "NaN") return Number.NaN;',
    '      if (value[1] === "Infinity") return Number.POSITIVE_INFINITY;',
    '      if (value[1] === "-Infinity") return Number.NEGATIVE_INFINITY;',
    '      if (value[1] === "-0") return -0;',
    "      return value[1];",
    '    case "bigint":',
    "      return BigInt(value[1]);",
    '    case "reference": {',
    "      const target = objects[value[1]];",
    '      if (target === undefined) throw new TypeError("The captured static graph has an invalid reference");',
    "      return target;",
    "    }",
    "  }",
    "",
    '  throw new TypeError("The captured static graph has an unsupported value");',
    "}",
    "",
    "function createStaticIdentityObjectV1(record: StaticIdentityGraphObjectV1): object {",
    '  if (record[0] === "array") return new Array<unknown>(record[1]);',
    '  if (record[0] === "date") return new Date(0);',
    '  if (record[0] === "map") return new Map<unknown, unknown>();',
    '  if (record[0] === "set") return new Set<unknown>();',
    "",
    "  return record[1] ? Object.create(null) : {};",
    "}",
    "",
    "function staticIdentityBaseV1(",
    "  record: StaticIdentityGraphObjectV1,",
    "): StaticIdentityGraphBaseV1 {",
    '  return record[0] === "array" ? record[3] : record[2];',
    "}",
    "",
    "function materializeStaticIdentityGraphV1(",
    "  graph: StaticIdentityGraphV1,",
    "): Readonly<Record<string, unknown>> {",
    "  const rootValue = graph[0];",
    '  if (rootValue[0] !== "reference")',
    '    throw new TypeError("A static row input graph must have a record root");',
    "",
    "  const rootIndex = rootValue[1];",
    "  const rootDefinition = graph[1][rootIndex];",
    '  if (rootDefinition === undefined || rootDefinition[0] !== "object")',
    '    throw new TypeError("A static row input graph must have a plain record root");',
    "",
    "  const rootRecord: Record<string, unknown> = rootDefinition[1]",
    "    ? Object.create(null)",
    "    : {};",
    "  const objects: object[] = graph[1].map((record, index) =>",
    "    index === rootIndex ? rootRecord : createStaticIdentityObjectV1(record),",
    "  );",
    "",
    "  for (let index = 0; index < graph[1].length; index += 1) {",
    "    const record = graph[1][index];",
    "    const target = objects[index];",
    "    if (record === undefined || target === undefined)",
    '      throw new TypeError("The captured static graph is incomplete");',
    "",
    '    if (record[0] === "date") {',
    "      const time = decodeStaticIdentityValueV1(record[1], objects);",
    '      if (!(target instanceof Date) || typeof time !== "number")',
    '        throw new TypeError("The captured static date record is invalid");',
    "",
    "      target.setTime(time);",
    '    } else if (record[0] === "map") {',
    "      if (!(target instanceof Map))",
    '        throw new TypeError("The captured static map record is invalid");',
    "",
    "      for (const [key, value] of record[1])",
    "        target.set(",
    "          decodeStaticIdentityValueV1(key, objects),",
    "          decodeStaticIdentityValueV1(value, objects),",
    "        );",
    '    } else if (record[0] === "set") {',
    "      if (!(target instanceof Set))",
    '        throw new TypeError("The captured static set record is invalid");',
    "",
    "      for (const value of record[1])",
    "        target.add(decodeStaticIdentityValueV1(value, objects));",
    "    }",
    "",
    "    for (const [key, value, enumerable, configurable, writable] of",
    "      staticIdentityBaseV1(record)[0])",
    "      Object.defineProperty(target, key, {",
    "        value: decodeStaticIdentityValueV1(value, objects),",
    "        enumerable,",
    "        configurable,",
    "        writable,",
    "      });",
    "",
    '    if (record[0] === "array" && !record[2])',
    '      Object.defineProperty(target, "length", { writable: false });',
    "",
    "    if (!staticIdentityBaseV1(record)[1]) Object.preventExtensions(target);",
    "  }",
    "",
    "  return rootRecord;",
    "}",
    "",
    "const plans: readonly FilesystemStaticBootstrapPlanV1[] = Object.freeze(",
    "  __hesperia_static_plan_frames_v1.map(",
    "    (frame, index): FilesystemStaticBootstrapPlanV1 => {",
    "      const graph = __hesperia_static_identity_graph_v1[index];",
    '      if (graph === undefined) throw new TypeError("A captured static plan has no input graph");',
    "",
    "      return {",
    "        ...frame,",
    "        routeRequest: {",
    "          ...frame.routeRequest,",
    "          inputs: materializeStaticIdentityGraphV1(graph),",
    "        },",
    "      };",
    "    },",
    "  ),",
    ");",
    "",
    "export { plans };",
    "",
  ].join("\n");

  return Object.freeze({
    source,
    identityGraphs: Object.freeze(graphs),
  });
}
