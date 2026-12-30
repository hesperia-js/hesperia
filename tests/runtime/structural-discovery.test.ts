import { expect, test } from "bun:test";
import { filesystemServerAsyncBoundary } from "../../packages/hesperia/src/runtime/async.ts";
import {
  bindStructuralSite,
  bindStructuralSiteFrame,
  defineComponent,
  instantiateComponent,
  prepareComponent,
  type StructuralSiteManifestEntry,
} from "../../packages/hesperia/src/runtime/components.ts";
import {
  captureComponent,
  createServerRenderSession,
  prepareServerStructuralOutput,
  reachableServerProgressiveBoundaries,
  renderServerComponent,
  serverRenderReference,
} from "../../packages/hesperia/src/runtime/host.ts";
import { componentItem, region } from "../../packages/hesperia/src/runtime/structure.ts";

function site(occurrence: string): StructuralSiteManifestEntry {
  return {
    continuationId: "return",
    occurrence,
    kind: "conditional",
    captures: [],
    factorySlots: [],
  };
}

function unexpectedResume(): never {
  throw new Error("Server discovery must not invoke a browser continuation");
}

function segments(envelope: object) {
  const reference = serverRenderReference(envelope);

  if (reference?.kind !== "native" || reference.nativeKind !== "child")
    throw new Error("Expected the original server region");

  return reference.segments;
}

async function checkDiscovery(continuation: string) {
  const session = createServerRenderSession("structural-discovery", { maxBoundaryCount: 1 });
  const gate = Promise.withResolvers<void>();
  const outer = site("outer");
  const inner = site("inner");
  const envelopes: DocumentFragment[] = [];
  const Child = defineComponent<object>(
    async (owner) => {
      const frame = bindStructuralSiteFrame(owner);

      await gate.promise;
      return captureComponent(
        owner,
        "Child",
        continuation,
        () => [],
        () => {
          const binding = bindStructuralSite(frame, owner, inner, {});
          const nested = region(owner, "conditional:inner", () => null, undefined, binding);

          envelopes.push(nested);
          return nested;
        },
      );
    },
    { id: "Child", structuralSites: [inner], resume: unexpectedResume },
  );
  const Page = defineComponent<object>(
    (owner) => {
      const binding = bindStructuralSite(bindStructuralSiteFrame(owner), owner, outer, {});

      return captureComponent(
        owner,
        "Page",
        "return",
        () => [],
        () => {
          const output = region(
            owner,
            "conditional:outer",
            () => componentItem(Child, {}, "then"),
            undefined,
            binding,
          );

          envelopes.push(output);
          return output;
        },
      );
    },
    { id: "Page", structuralSites: [outer], resume: unexpectedResume },
  );
  const Root = defineComponent<object>(
    (owner) =>
      filesystemServerAsyncBoundary(
        owner,
        "loading",
        () => "loading",
        (content) => instantiateComponent(content, prepareComponent(Page, {})).output,
      ).output,
  );

  try {
    const shell = await renderServerComponent(session, Root, {});
    const page = envelopes[0]!;
    const discover = () => reachableServerProgressiveBoundaries(session.owner, page);

    expect(envelopes).toHaveLength(1);
    expect(reachableServerProgressiveBoundaries(session.owner, shell)).toHaveLength(1);
    expect(discover()).toEqual([]);
    expect(discover()).toEqual([]);
    expect(segments(page)).toBeUndefined();
    gate.resolve();

    if (continuation !== inner.continuationId) {
      await expect(session.settleBoundaries()).rejects.toThrow("no prepared actual source frame");
      expect(envelopes).toHaveLength(2);
      expect(discover).toThrow("no prepared actual source frame");
      expect(segments(page)).toBeUndefined();
      return;
    }

    await session.settleBoundaries();
    expect(envelopes).toHaveLength(2);
    expect(envelopes[0]).toBe(page);
    expect(discover()).toEqual([]);
    expect(segments(page)).toBeUndefined();
    expect(segments(envelopes[1]!)).toBeUndefined();
    expect(() => session.captureSync()).toThrow("before Host layout preparation");

    const delivery = prepareServerStructuralOutput(page);
    const first = segments(page);
    const nested = segments(envelopes[1]!);

    expect(first?.length).toBeGreaterThan(0);
    expect(nested?.length).toBeGreaterThan(0);
    expect(discover()).toEqual([]);
    expect(segments(page)).toBe(first);
    expect(segments(envelopes[1]!)).toBe(nested);

    const next = prepareServerStructuralOutput(page);

    expect(next.output).not.toBe(delivery.output);
    expect(() => reachableServerProgressiveBoundaries(session.owner, delivery.output)).toThrow(
      "original Host envelope",
    );
    expect(discover()).toEqual([]);
  } finally {
    gate.resolve();
    await session.dispose();
  }
}

test("boundary discovery revisits a settled structural item without issuing physical ranges", () =>
  checkDiscovery("return"));

test("the same outer envelope cannot hide a later nested continuation mismatch", () =>
  checkDiscovery("another-return"));

test("logical discovery rejects a foreign session and a region without its capture", async () => {
  const session = createServerRenderSession("same-response-label");
  const other = createServerRenderSession("same-response-label");
  const manifest = site("missing");
  const Missing = defineComponent<object>(
    (owner) => {
      const binding = bindStructuralSite(bindStructuralSiteFrame(owner), owner, manifest, {});

      return region(owner, "conditional:missing", () => null, undefined, binding);
    },
    { id: "Missing", structuralSites: [manifest], resume: unexpectedResume },
  );

  try {
    const output = await renderServerComponent(session, Missing, {});

    expect(() => reachableServerProgressiveBoundaries(other.owner, output)).toThrow(
      "without response provenance",
    );
    expect(() => reachableServerProgressiveBoundaries(session.owner, output)).toThrow(
      "no prepared actual source frame",
    );
    expect(() => prepareServerStructuralOutput(output)).toThrow("no exact reachable source frame");
  } finally {
    await Promise.all([session.dispose(), other.dispose()]);
  }
});
