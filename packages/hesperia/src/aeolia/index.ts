import type { Contract, Graph } from "aeolia";
import { markImportedApi, reset as resetImportedApi, type ImportedApi } from "../data/api.ts";

/** Re-export Aeolia's branded options constructor for inputless API members. */
export { queryOptions } from "aeolia";

/**
 * Adapt a matching Aeolia graph and contract for direct imports in compiled
 * Hesperia components.
 *
 * The graph must be the graph created from the supplied contract. The graph and
 * its stores remain shared; query, stream, mutation, and channel handles are
 * projected for the component owner when the imported value is read. Channel
 * views remain dormant until owner commit. Components import
 * the returned API directly from their ordinary module; no startup registration
 * is required.
 *
 * @param graph - Public Aeolia graph that owns the declared operation state.
 * @param contract - The same public Aeolia contract used to create `graph`.
 * @returns An adapted API whose operation handles belong to each consuming
 * component owner when compiled direct imports read them.
 */
export function withAeolia<C extends Contract>(graph: Graph<C>, contract: C): ImportedApi<C> {
  return markImportedApi(graph, contract);
}

/** Acquire a genuine native channel outside an owner-bound component view. */
export { bindChannel } from "../data/channel.ts";
export type { StandaloneChannelContext } from "../data/channel.ts";

/** Reset the shared Aeolia graph behind an imported or owner-bound API. */
export function reset(api: object): Promise<void> {
  return resetImportedApi(api);
}

export type { ImportedApi } from "../data/api.ts";
export type { Feed, FeedPolicy, FeedProjection } from "../data/types.ts";
export type {
  ChannelCarrier,
  ChannelDeclaration,
  ChannelProjection,
  ChannelSendOptions,
  ChannelView,
  StandaloneChannel,
} from "../data/channel-types.ts";
export type {
  QueryProgressProject,
  QueryProgressStatus,
  QueryProgressView,
} from "../data/query-progress.ts";
