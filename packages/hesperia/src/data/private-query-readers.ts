import type { QueryStore } from "aeolia";

type Refresh = QueryStore<unknown, unknown>["revalidate"];
export type ExplicitRefresh = { readonly options: Parameters<Refresh>[0] };

type BoundWatch = {
  readonly owner: object;
  readonly graph: object;
  readonly store: object;
  readonly current: () => QueryStore<unknown, unknown>;
  readonly run: Refresh;
};

export const watchRefresh = new WeakMap<() => void, BoundWatch>();
export const sampleCaller = new WeakMap<() => object, () => QueryStore<unknown, unknown>>();
