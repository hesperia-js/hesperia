import {
  Signal,
  captureReactiveConstruction,
  prepareRequiredTransferCapture,
  type Graph,
} from "aeolia";
import { runCheckedSourcePlanPreparation } from "./native-owner.ts";
import { RenderFault, type Owner, type RuntimeServices } from "./owner.ts";

export function nativeQueryFacet(
  store: object,
  name: "value" | "status",
): Signal.State<unknown> | Signal.Computed<unknown> {
  const visited = new Set<object>();
  let current: object | null = store;

  while (current && current !== Object.prototype && !visited.has(current)) {
    visited.add(current);

    const value = Object.getOwnPropertyDescriptor(current, name);

    if (value) {
      if (!("value" in value) || (!Signal.isState(value.value) && !Signal.isComputed(value.value)))
        throw new RenderFault("resume-source", "The actual query metadata is not native data");

      return value.value;
    }

    current = Object.getPrototypeOf(current);
  }

  throw new RenderFault("resume-source", "The actual query has no native metadata facet");
}

// A second caller can opt a shared Store out of transfer without changing its
// value. Ask Aeolia about the exact caller. No application value enters this image.
export function prepareQueryResultPolicy(
  owner: Owner<RuntimeServices>,
  graph: Graph,
  store: object,
): ReturnType<typeof prepareRequiredTransferCapture> | undefined {
  const status = nativeQueryFacet(store, "status");
  const value = nativeQueryFacet(store, "value");
  const unexpected = (): never => {
    throw new RenderFault("resume-source", "Unexpected Query policy codec operation");
  };
  const policy = runCheckedSourcePlanPreparation(owner, () =>
    prepareRequiredTransferCapture({
      graphs: [graph],
      roots: [{ source: status, construction: captureReactiveConstruction(status) }],
      codec: {
        encodeValue: () => null,
        encodeFailure: unexpected,
        decodeValue: unexpected,
        decodeFailure: unexpected,
      },
    }),
  );

  let retained = false;

  try {
    const { stores, callers } = policy.image;
    const physical = stores[0];
    const caller = callers[0];

    if (
      stores.length !== 1 ||
      callers.length !== 1 ||
      physical?.kind !== "query" ||
      physical.graph !== 0 ||
      physical.bound ||
      caller?.store !== physical.slot ||
      !policy.sources.some(
        (entry) =>
          entry.slot === physical.slot && entry.store === store && entry.readable === value,
      ) ||
      !policy.sources.some(
        (entry) =>
          entry.slot === caller.slot &&
          entry.store === store &&
          entry.physical === physical.slot &&
          entry.readable === status,
      )
    )
      throw new RenderFault("resume-source", "A Query result lost its native transfer source");

    retained = physical.hasValue;

    return retained ? policy : undefined;
  } finally {
    if (!retained) policy.discard();
  }
}
