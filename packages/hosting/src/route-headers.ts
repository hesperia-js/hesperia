/** One literal response-header name and value produced by a checked route module. */
export type RouteHeaderEntry = readonly [name: string, value: string];

/**
 * Versioned route-header layers ordered from the matched route's root ancestor to its leaf.
 * Each layer retains the literal entry order produced by its checked route module.
 */
export interface RouteHeaderProgramV1 {
  /** Route-header program format version. */
  readonly version: 1;
  /** Root-to-leaf layers, each containing literal header name/value pairs. */
  readonly layers: readonly (readonly RouteHeaderEntry[])[];
}

/**
 * Resolve root-to-leaf route headers before any component or shell is invoked.
 *
 * Ordinary names use native case-insensitive `Headers.set`, so a leaf value replaces an ancestor
 * value. Each `Set-Cookie` entry uses native `Headers.append`, retaining separate values in route
 * and entry order without folding them into a comma-separated value. The returned Headers object
 * is fresh and owned by the caller; the input program is not retained.
 *
 * @param program - Version 1 literal entries ordered from root layer to leaf layer.
 * @returns A fresh Headers object containing the effective route response headers.
 * @throws TypeError for a malformed program. Native Headers validation errors propagate
 * synchronously for invalid header names or values, before rendering can begin.
 */
export function resolveRouteHeaders(program: RouteHeaderProgramV1): Headers {
  if (
    program === null ||
    typeof program !== "object" ||
    program.version !== 1 ||
    !Array.isArray(program.layers)
  )
    throw new TypeError("route header program must use version 1 layers");

  const headers = new Headers();

  for (const layer of program.layers) {
    if (!Array.isArray(layer)) throw new TypeError("route header layers must be arrays");

    for (const entry of layer) {
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        typeof entry[0] !== "string" ||
        typeof entry[1] !== "string"
      )
        throw new TypeError("route header entries must be string name/value pairs");

      const [name, value] = entry;

      if (name.toLowerCase() === "set-cookie") headers.append(name, value);
      else headers.set(name, value);
    }
  }

  return headers;
}
