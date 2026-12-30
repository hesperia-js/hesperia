/** URL-contributing filesystem segment; groups are omitted from this sequence. */
export interface RouteSegment {
  /** Match precedence: literal, required parameter, optional parameter, required rest, optional rest. */
  readonly kind: "static" | "param" | "optional" | "rest" | "optional-rest";
  /** Literal path text or parameter name. */
  readonly value: string;
}

/** Conventional files found in one filesystem route directory. */
export interface RouteFiles {
  /** Page component source. */
  readonly page?: string;
  /** Persistent layout component source. */
  readonly layout?: string;
  /** Async waiting component source. */
  readonly loading?: string;
  /** Error boundary component source. */
  readonly error?: string;
  /** Unmatched-path component source. */
  readonly notFound?: string;
  /** Server route declaration, inspected only for the separately extracted client guard. */
  readonly route?: string;
}

/** One route-directory node, including organizational groups. */
export interface RouteNode {
  /** Root-relative directory identity including groups. */
  readonly id: string;
  /** URL pattern, excluding groups. */
  readonly pattern: string;
  /** Full root-to-node match sequence. */
  readonly segments: readonly RouteSegment[];
  /** Conventional source files at this directory. */
  readonly files: RouteFiles;
  /** Nested route directories in deterministic order. */
  readonly children: readonly RouteNode[];
}

/** Immutable scanner result consumed by the compiler and browser manifest generator. */
export interface RouteManifest {
  /** Root node, including inherited boundary and layout files. */
  readonly root: RouteNode;
  /** Routable pages in deterministic match precedence order. */
  readonly routes: readonly RouteNode[];
}

/** Decoded parameters; rest parameters retain their individual path segments. */
export type RouteParams = Readonly<Record<string, string | readonly string[]>>;

/** Successful route resolution with its complete directory ancestry. */
export interface RouteMatch {
  /** Selected page node. */
  readonly leaf: RouteNode;
  /** Root-to-leaf layout, boundary, and guard declaration chain. */
  readonly chain: readonly RouteNode[];
  /** Immutable decoded URL parameters. */
  readonly params: RouteParams;
}

const rank = { static: 0, param: 1, optional: 2, rest: 3, "optional-rest": 4 };
const nativeRouteApply = Reflect.apply;
const nativeRouteFreeze = Object.freeze;
const nativeRouteDefineProperty = Object.defineProperty;
const NativeRouteMap = Map;
const nativeRouteMapSet = Map.prototype.set;
const nativeRouteMapGet = Map.prototype.get;
const nativeRouteIndexOf = String.prototype.indexOf;
const nativeRouteStringSlice = String.prototype.slice;
const nativeRouteDecode = decodeURIComponent;
const nativeRoutePathname =
  typeof URL === "function"
    ? Object.getOwnPropertyDescriptor(URL.prototype, "pathname")?.get
    : undefined;

function nativeRouteAppend<T>(items: T[], value: T): void {
  nativeRouteDefineProperty(items, `${items.length}`, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function nativeRouteCopy<T>(items: readonly T[], start = 0, end = items.length): T[] {
  const result: T[] = [];

  for (let index = start; index < end; index++) nativeRouteAppend(result, items[index]!);

  return result;
}

function nativeRouteParts(pathname: string): string[] {
  const parts: string[] = [];
  let start = 0;

  for (;;) {
    const slash = nativeRouteApply(nativeRouteIndexOf, pathname, ["/", start]) as number;
    const end = slash === -1 ? pathname.length : slash;

    nativeRouteAppend(
      parts,
      nativeRouteApply(nativeRouteStringSlice, pathname, [start, end]) as string,
    );
    if (slash === -1) break;
    start = slash + 1;
  }

  const first = parts[0] === "" ? 1 : 0;
  const last = parts[parts.length - 1] === "" ? parts.length - 1 : parts.length;

  return nativeRouteCopy(parts, first, last);
}

/** Compare segment kinds, then longer paths, then lexical identities, without locale dependence. */
export function compareRoutes(a: RouteNode, b: RouteNode): number {
  for (let index = 0; index < Math.min(a.segments.length, b.segments.length); index++) {
    const difference = rank[a.segments[index]!.kind] - rank[b.segments[index]!.kind];

    if (difference) return difference;
  }

  return b.segments.length - a.segments.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function matchSegments(
  pattern: readonly RouteSegment[],
  path: readonly string[],
  pi = 0,
  ui = 0,
  values: Record<string, string | readonly string[]> = {},
  prefix = false,
  native = false,
): RouteParams | null {
  if (pi === pattern.length)
    return prefix || ui === path.length
      ? native
        ? nativeRouteFreeze(values)
        : Object.freeze(values)
      : null;

  const segment = pattern[pi]!;

  if (segment.kind === "static")
    return (!native || ui < path.length) && segment.value === path[ui]
      ? matchSegments(pattern, path, pi + 1, ui + 1, values, prefix, native)
      : null;

  if (segment.kind === "rest" || segment.kind === "optional-rest") {
    const allowEmpty = segment.kind === "optional-rest";
    const next = pi + 1 < pattern.length ? pattern[pi + 1] : undefined;
    let maxEnd = path.length;

    if (!prefix) {
      for (let index = pattern.length - 1; index > pi; index--) {
        const suffix = pattern[index]!;

        if (suffix.kind !== "static" && suffix.kind !== "param") break;

        maxEnd--;

        if (maxEnd < ui || (suffix.kind === "static" && suffix.value !== path[maxEnd])) return null;
      }
    }

    for (let end = maxEnd; end >= ui + (allowEmpty ? 0 : 1); end--) {
      if (
        next?.kind === "static" &&
        (end < path.length ? next.value !== path[end] : native || !prefix)
      )
        continue;

      const captured = native ? nativeRouteCopy(path, ui, end) : path.slice(ui, end);
      const result = matchSegments(
        pattern,
        path,
        pi + 1,
        end,
        captured.length
          ? {
              ...values,
              [segment.value]: native ? nativeRouteFreeze(captured) : Object.freeze(captured),
            }
          : values,
        prefix,
        native,
      );

      if (result) return result;
    }

    return null;
  }

  if (segment.kind === "optional" && !prefix && path.length > 0) {
    const last = pattern[pattern.length - 1]!;

    if (last.kind === "static" && last.value !== path[path.length - 1]) return null;
  }

  if (ui < path.length) {
    const result = matchSegments(
      pattern,
      path,
      pi + 1,
      ui + 1,
      { ...values, [segment.value]: path[ui]! },
      prefix,
      native,
    );

    if (result) return result;
  }

  return segment.kind === "optional"
    ? matchSegments(pattern, path, pi + 1, ui, values, prefix, native)
    : null;
}

/** Match a platform-parsed URL against the scanner's precedence order. */
export function matchRoute(manifest: RouteManifest, url: URL): RouteMatch | null {
  return matchManifest(manifest, url, false);
}

/** @internal Match the captured Native request manifest using pre-entry routing operations. */
export function matchNativeRequestRoute(manifest: RouteManifest, url: URL): RouteMatch | null {
  return matchManifest(manifest, url, false, true);
}

/** Find the nearest applicable not-found boundary after ordinary matching fails. */
export function matchNotFound(manifest: RouteManifest, url: URL): RouteMatch | null {
  return matchManifest(manifest, url, true);
}

function matchManifest(
  manifest: RouteManifest,
  url: URL,
  notFound: boolean,
  native = false,
): RouteMatch | null {
  let parts: string[];

  if (native) {
    if (!nativeRoutePathname)
      throw new TypeError("Native request routing cannot read the URL pathname");

    parts = nativeRouteParts(nativeRouteApply(nativeRoutePathname, url, []) as string);
  } else {
    parts = url.pathname.split("/");

    if (parts[0] === "") parts.shift();

    if (parts.at(-1) === "") parts.pop();
  }

  let decoded: string[];

  try {
    if (native) {
      decoded = [];

      for (let index = 0; index < parts.length; index++)
        nativeRouteAppend(
          decoded,
          nativeRouteApply(nativeRouteDecode, undefined, [parts[index]]) as string,
        );
    } else decoded = parts.map(decodeURIComponent);
  } catch {
    return null;
  }

  const ancestors = native
    ? new NativeRouteMap<RouteNode, readonly RouteNode[]>()
    : new Map<RouteNode, readonly RouteNode[]>();

  const visit = (node: RouteNode, chain: readonly RouteNode[]) => {
    let next: readonly RouteNode[];

    if (native) {
      const copy = nativeRouteCopy(chain);

      nativeRouteAppend(copy, node);
      next = nativeRouteFreeze(copy);
    } else next = Object.freeze([...chain, node]);

    if (native) nativeRouteApply(nativeRouteMapSet, ancestors, [node, next]);
    else ancestors.set(node, next);

    if (native) {
      for (let index = 0; index < node.children.length; index++) visit(node.children[index]!, next);
    } else for (const child of node.children) visit(child, next);
  };

  visit(manifest.root, []);

  const candidates = notFound
    ? [...ancestors.keys()].filter((node) => node.files.notFound).sort(compareRoutes)
    : manifest.routes;

  if (!native) {
    for (const leaf of candidates) {
      const params = matchSegments(leaf.segments, decoded, 0, 0, {}, notFound);

      if (params) return Object.freeze({ leaf, chain: ancestors.get(leaf)!, params });
    }
  } else {
    for (let index = 0; index < candidates.length; index++) {
      const leaf = candidates[index]!;
      const params = matchSegments(leaf.segments, decoded, 0, 0, {}, false, true);

      if (params)
        return nativeRouteFreeze({
          leaf,
          chain: nativeRouteApply(nativeRouteMapGet, ancestors, [leaf]) as readonly RouteNode[],
          params,
        });
    }
  }

  return null;
}
