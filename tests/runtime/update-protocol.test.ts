import { expect, test } from "bun:test";
import {
  compareUpdateFacts,
  readCompiledUpdateSemanticAbi,
  DEVELOPMENT_UPDATE_PROTOCOL_VERSION,
  decodeDevelopmentEvent,
  decodeDevelopmentFacts,
  decodeDevelopmentUpdate,
} from "../../packages/hesperia/src/runtime/index.ts";
import type {
  CompiledRootPolicyEvidence,
  CompiledRouteRemountProof,
  CompiledUpdateFacts,
  DevelopmentOfferV5,
  DevelopmentStyleRevisionEvent,
  DevelopmentStyleRevisionPlan,
} from "../../packages/hesperia/src/runtime/index.ts";
import {
  type DevelopmentControlObservationV6,
  decodeDevelopmentAuthorityEventTextV5,
  decodeDevelopmentStyleTransitionV5,
  decodeDevelopmentControlAck,
  decodeDevelopmentControlAckBytes,
  decodeDevelopmentControlObservation,
  decodeDevelopmentControlObservationBytes,
} from "../../packages/hesperia/src/runtime/update-protocol.ts";

const baseBuildIdentity = `sha256-${"a".repeat(64)}`;
const candidateBuildIdentity = `sha256-${"b".repeat(64)}`;
const graphIdentity = `sha256-${"c".repeat(64)}`;
const definitionsImportSiteId = "d".repeat(64);
const otherDefinitionsImportSiteId = "e".repeat(64);

test("V5 build diagnostics are text and cannot impersonate a development update", () => {
  const message = '{"kind":"reload-only","protocolVersion":5}';

  expect(decodeDevelopmentAuthorityEventTextV5(JSON.stringify(message))).toStrictEqual({
    type: "diagnostic",
    message,
  });
  expect(decodeDevelopmentAuthorityEventTextV5(message)).toBeUndefined();
  expect(
    decodeDevelopmentAuthorityEventTextV5(JSON.stringify({ type: "diagnostic", message })),
  ).toBeUndefined();
  expect(decodeDevelopmentAuthorityEventTextV5('"reload"')).toBe("reload");
});

test("V5 style revisions identify consecutive publications on their own connection", () => {
  const connection = "5d847bb4-2d95-4339-8bb3-b8233131b7b0";
  const base = { epoch: "epoch-1", sequence: 7, buildIdentity: baseBuildIdentity };
  const candidate = { epoch: "epoch-1", sequence: 8, buildIdentity: candidateBuildIdentity };
  const frame = { protocolVersion: 5, connection, base, candidate };
  const id = JSON.stringify(frame);

  expect(decodeDevelopmentStyleTransitionV5(id, connection)).toStrictEqual({ base, candidate });
  expect(
    decodeDevelopmentStyleTransitionV5(id, "de1f0d74-2d95-4339-8bb3-b8233131b7b0"),
  ).toBeUndefined();
  expect(
    decodeDevelopmentStyleTransitionV5(
      JSON.stringify({ ...frame, connection: "invalid" }),
      "invalid",
    ),
  ).toBeUndefined();

  for (const invalid of [
    "",
    "{",
    id + "\n",
    id + " ".repeat(1024),
    id.replace("{", '{"protocolVersion":5,'),
    JSON.stringify({ ...frame, protocolVersion: 6 }),
    JSON.stringify({ ...frame, root: "other" }),
    JSON.stringify({ ...frame, candidate: base }),
    JSON.stringify({ ...frame, candidate: { ...candidate, sequence: 9 } }),
    JSON.stringify({ ...frame, candidate: { ...candidate, epoch: "epoch-2" } }),
    JSON.stringify({ ...frame, base: { ...base, buildIdentity: "invalid" } }),
  ])
    expect(decodeDevelopmentStyleTransitionV5(invalid, connection)).toBeUndefined();
});

const pathGeneratedAssets = {
  root: { kind: "path", pathname: "/assets/" },
  moduleCredentials: "anonymous",
  credentials: "same-origin",
} as const;

const credentialedUrlGeneratedAssets = {
  root: { kind: "url", href: "https://assets.example.test/generated/" },
  moduleCredentials: "use-credentials",
  credentials: "include",
} as const;

const pathPolicy = {
  kind: "resolved",
  policy: {
    allowUnsafeEmbed: false,
    channelDefaults: { sendTimeoutMs: 10_000, maxPendingSends: 4 },
  },
  generatedAssets: pathGeneratedAssets,
} satisfies Extract<CompiledRootPolicyEvidence, { kind: "resolved" }>;

const credentialedUrlPolicy = {
  ...pathPolicy,
  generatedAssets: credentialedUrlGeneratedAssets,
} satisfies Extract<CompiledRootPolicyEvidence, { kind: "resolved" }>;

const nativeSiteOperation = "component-home/element/1";
const nativeSiteType = {
  kind: "structural",
  schema: 1,
  algorithm: "ts-shape-v1",
  digest: graphIdentity,
} as const;
const nativeSiteEvidence = {
  kind: "sites",
  entries: [{ operation: nativeSiteOperation, valueType: nativeSiteType }],
} as const;

const componentFacts = {
  preservation: "component-home",
  ownerHash: graphIdentity,
  nativeHash: graphIdentity,
  captureHash: graphIdentity,
  rebindHash: graphIdentity,
  props: { kind: "none" },
  nativeMarkup: { kind: "none" },
  stateSlots: [],
  effects: [],
} as const;

const compositionFacts = {
  identity: "composition-home",
  routeId: "/",
  contractHash: graphIdentity,
  admissionHash: graphIdentity,
  roles: [{ slot: "page", nodeId: "node-home", component: "component-home" }],
} as const;

const pathFacts = {
  version: 3,
  revision: "candidate-revision",
  evaluationSafe: true,
  requiredCss: [],
  components: [componentFacts],
  updateVersion: 5,
  graphHash: graphIdentity,
  ...readCompiledUpdateSemanticAbi(),
  styleTopologyHash: graphIdentity,
  projectPolicy: pathPolicy,
  compositions: [compositionFacts],
} satisfies CompiledUpdateFacts;

const validPathOffer = {
  protocolVersion: DEVELOPMENT_UPDATE_PROTOCOL_VERSION,
  root: "development-root-7",
  connection: "development-connection-7",
  offer: "asset-attempt-8",
  kind: "candidate",
  base: { epoch: "epoch-1", sequence: 7, buildIdentity: baseBuildIdentity },
  candidate: { epoch: "epoch-1", sequence: 8, buildIdentity: candidateBuildIdentity },
  facts: pathFacts,
  definitionsAsset: "/assets/definitions.js",
  definitionsImportSiteId,
  nativeImportSites: [
    {
      siteId: definitionsImportSiteId,
      href: "https://app.example.test/assets/definitions.js",
      assetAttemptId: "asset-attempt-8",
    },
    {
      siteId: otherDefinitionsImportSiteId,
      href: "https://app.example.test/assets/definitions.js",
      assetAttemptId: "asset-attempt-8",
    },
  ],
} satisfies DevelopmentOfferV5;

const validCredentialedUrlOffer = {
  ...validPathOffer,
  facts: { ...pathFacts, projectPolicy: credentialedUrlPolicy },
  nativeImportSites: validPathOffer.nativeImportSites.map((site) => ({
    ...site,
    href: "https://assets.example.test/generated/definitions.js",
  })),
} satisfies DevelopmentOfferV5;

const candidateWithoutDefinitionsImportSiteId = Object.fromEntries(
  Object.entries(validPathOffer).filter(([key]) => key !== "definitionsImportSiteId"),
);

const siteFacts = {
  ...pathFacts,
  components: [{ ...componentFacts, nativeMarkup: nativeSiteEvidence }],
} satisfies CompiledUpdateFacts;

const unprovedNativeMarkup = { kind: "unproved", reason: "incomplete-capture" } as const;
const unprovedNativeMarkupFacts = {
  ...pathFacts,
  components: [{ ...componentFacts, nativeMarkup: unprovedNativeMarkup }],
} satisfies CompiledUpdateFacts;

const validSiteOffer = {
  ...validPathOffer,
  facts: siteFacts,
} satisfies DevelopmentOfferV5;

const validUnprovedNativeMarkupOffer = {
  ...validPathOffer,
  facts: unprovedNativeMarkupFacts,
} satisfies DevelopmentOfferV5;

const baseRouteComposition = {
  ...compositionFacts,
  contractHash: baseBuildIdentity,
  roles: [
    { slot: "layout", nodeId: "node-layout", component: "component-layout" },
    { slot: "page", nodeId: "node-page", component: "component-page" },
  ],
} as const;

const candidateRouteComposition = {
  ...baseRouteComposition,
  contractHash: candidateBuildIdentity,
} as const;

const layoutFacts = {
  ...componentFacts,
  preservation: "component-layout",
} as const;

const pageFacts = {
  ...componentFacts,
  preservation: "component-page",
  nativeMarkup: nativeSiteEvidence,
} as const;

const routeBaseFacts = {
  ...pathFacts,
  revision: "base-revision",
  graphHash: baseBuildIdentity,
  components: [layoutFacts, pageFacts],
  compositions: [baseRouteComposition],
} satisfies CompiledUpdateFacts;

const exactRouteCandidateFacts = {
  ...routeBaseFacts,
  revision: "candidate-revision",
  graphHash: candidateBuildIdentity,
} satisfies CompiledUpdateFacts;

const routeCandidateFacts = {
  ...exactRouteCandidateFacts,
  compositions: [candidateRouteComposition],
} satisfies CompiledUpdateFacts;

const changedNativeContextCandidateFacts = {
  ...routeCandidateFacts,
  components: [
    layoutFacts,
    {
      ...pageFacts,
      nativeMarkup: {
        kind: "sites",
        entries: [
          {
            operation: nativeSiteOperation,
            valueType: { ...nativeSiteType, digest: candidateBuildIdentity },
          },
        ],
      },
    },
  ],
} satisfies CompiledUpdateFacts;

const unprovedNativeContextCandidateFacts = {
  ...routeCandidateFacts,
  components: [layoutFacts, { ...pageFacts, nativeMarkup: unprovedNativeMarkup }],
} satisfies CompiledUpdateFacts;

const routeRemountProof = {
  version: 2,
  baseRevision: routeBaseFacts.revision,
  candidateRevision: routeCandidateFacts.revision,
  baseGraphHash: routeBaseFacts.graphHash,
  candidateGraphHash: routeCandidateFacts.graphHash,
  runtimeEntry: { asset: "/assets/runtime.js", closureHash: graphIdentity },
  changes: [{ subject: compositionFacts.identity, category: "route-contract" }],
  affected: [
    {
      base: baseRouteComposition,
      candidate: candidateRouteComposition,
      retainedLayoutCount: 1,
      baseComponents: ["component-page"],
      candidateComponents: ["component-page"],
    },
  ],
  retained: [{ baseComponent: "component-layout", candidateComponent: "component-layout" }],
  retiredImportOrigins: [],
  boundaryHash: graphIdentity,
} satisfies CompiledRouteRemountProof;

function candidateWithFacts(facts: unknown): unknown {
  return { ...validPathOffer, facts };
}

function candidateWithGeneratedAssets(generatedAssets: unknown): unknown {
  return {
    ...validPathOffer,
    facts: {
      ...pathFacts,
      projectPolicy: { ...pathPolicy, generatedAssets },
    },
  };
}

const withoutGeneratedAssets = {
  ...validPathOffer,
  facts: {
    ...pathFacts,
    projectPolicy: { kind: "resolved", policy: pathPolicy.policy },
  },
};

const componentWithoutNativeMarkup = {
  preservation: componentFacts.preservation,
  ownerHash: componentFacts.ownerHash,
  nativeHash: componentFacts.nativeHash,
  captureHash: componentFacts.captureHash,
  rebindHash: componentFacts.rebindHash,
  props: componentFacts.props,
  stateSlots: componentFacts.stateSlots,
  effects: componentFacts.effects,
};
const factsWithoutNativeMarkup = { ...pathFacts, components: [componentWithoutNativeMarkup] };
const factsWithDuplicateOwner = {
  ...pathFacts,
  components: [componentFacts, { ...componentFacts }],
};
const factsWithDuplicateNativeSite = {
  ...pathFacts,
  components: [
    {
      ...componentFacts,
      nativeMarkup: {
        kind: "sites",
        entries: [
          { operation: nativeSiteOperation, valueType: nativeSiteType },
          { operation: nativeSiteOperation, valueType: nativeSiteType },
        ],
      },
    },
  ],
};

const rejectedFacts: readonly { readonly name: string; readonly facts: unknown }[] = [
  { name: "missing native context evidence", facts: factsWithoutNativeMarkup },
  { name: "duplicate component preservation", facts: factsWithDuplicateOwner },
  { name: "duplicate native-site operation", facts: factsWithDuplicateNativeSite },
];

const rejectedCandidates: readonly { readonly name: string; readonly frame: unknown }[] = [
  {
    name: "a missing definitions import site association",
    frame: candidateWithoutDefinitionsImportSiteId,
  },
  {
    name: "a definitions import site outside its candidate manifest",
    frame: { ...validPathOffer, definitionsImportSiteId: "f".repeat(64) },
  },
  { name: "a missing generated-assets binding", frame: withoutGeneratedAssets },
  {
    name: "a malformed generated-assets root",
    frame: candidateWithGeneratedAssets({
      ...pathGeneratedAssets,
      root: { kind: "path", pathname: "assets/" },
    }),
  },
  {
    name: "a mismatched module credential mode",
    frame: candidateWithGeneratedAssets({ ...pathGeneratedAssets, credentials: "include" }),
  },
  {
    name: "an extra nested generated-assets field",
    frame: candidateWithGeneratedAssets({
      ...pathGeneratedAssets,
      root: { ...pathGeneratedAssets.root, unexpected: true },
    }),
  },
  { name: "the stale protocol version 5", frame: { ...validPathOffer, protocolVersion: 5 } },
];

const stylePlan: DevelopmentStyleRevisionPlan = {
  assets: [],
  owners: [],
  entries: [],
  compositions: [],
};

const styleRevisionWithUpdate = {
  type: "style-revision",
  plan: stylePlan,
  hotUpdate: validPathOffer,
} satisfies DevelopmentStyleRevisionEvent;

const styleRevisionWithoutUpdate = {
  type: "style-revision",
  plan: stylePlan,
} satisfies DevelopmentStyleRevisionEvent;

test("accepts complete protocol-v6 candidates with both resolved asset-binding modes", () => {
  for (const offer of [validPathOffer, validCredentialedUrlOffer]) {
    const decoded = decodeDevelopmentUpdate(offer);

    if (decoded?.kind !== "candidate") throw new Error("Expected a decoded candidate offer");

    expect(decoded.protocolVersion).toBe(6);
    expect(decoded.root).toBe("development-root-7");
    expect(decoded.connection).toBe("development-connection-7");
    expect(decoded.offer).toBe("asset-attempt-8");
    expect(decoded.base).toStrictEqual({
      epoch: "epoch-1",
      sequence: 7,
      buildIdentity: baseBuildIdentity,
    });
    expect(decoded.candidate).toStrictEqual({
      epoch: "epoch-1",
      sequence: 8,
      buildIdentity: candidateBuildIdentity,
    });
    expect(decoded.facts.version).toBe(3);
    expect(decoded.facts.updateVersion).toBe(5);
    expect(decoded.facts.components).toStrictEqual([componentFacts]);
    expect(decoded.facts.compositions).toStrictEqual([compositionFacts]);
    expect(decoded.facts.projectPolicy).toStrictEqual(offer.facts.projectPolicy);
    expect(decoded.definitionsAsset).toBe("/assets/definitions.js");
    expect(decoded.definitionsImportSiteId).toBe(definitionsImportSiteId);
    expect(
      decoded.nativeImportSites.filter((site) => site.href === offer.nativeImportSites[0]!.href),
    ).toHaveLength(2);
  }
});

test("decodes only closed V6 control observations and acknowledgements", () => {
  const acknowledgement = {
    protocolVersion: DEVELOPMENT_UPDATE_PROTOCOL_VERSION,
    root: "development-root-7",
    connection: "development-connection-7",
    acknowledgedSequence: Number.MAX_SAFE_INTEGER,
  };
  const observation: DevelopmentControlObservationV6 = {
    protocolVersion: DEVELOPMENT_UPDATE_PROTOCOL_VERSION,
    root: "development-root-7",
    connection: "development-connection-7",
    sequence: Number.MAX_SAFE_INTEGER,
    kind: "root-mounted",
    installedPublication: validPathOffer.candidate,
    assetAttemptId: "asset-attempt-8",
  };

  expect(decodeDevelopmentControlAck(acknowledgement)).toStrictEqual(acknowledgement);
  expect(decodeDevelopmentControlAck({ ...acknowledgement, extra: true })).toBeUndefined();
  expect(decodeDevelopmentControlAck({ ...acknowledgement, protocolVersion: 5 })).toBeUndefined();
  expect(decodeDevelopmentControlObservation(observation)).toStrictEqual(observation);
  expect(decodeDevelopmentControlObservation({ ...observation, extra: true })).toBeUndefined();
  expect(
    decodeDevelopmentControlObservation({ ...observation, sequence: Number.MAX_SAFE_INTEGER + 1 }),
  ).toBeUndefined();

  const encoder = new TextEncoder();
  const duplicateAcknowledgement = JSON.stringify(acknowledgement).replace(
    '"protocolVersion":6',
    '"protocolVersion":6,"protocolVersion":6',
  );
  const duplicateNestedPublication = JSON.stringify(observation).replace(
    '"sequence":8',
    '"sequence":8,"sequence":8',
  );

  expect(
    decodeDevelopmentControlAckBytes(encoder.encode(JSON.stringify(acknowledgement))),
  ).toStrictEqual(acknowledgement);
  expect(
    decodeDevelopmentControlAckBytes(encoder.encode(duplicateAcknowledgement)),
  ).toBeUndefined();
  expect(
    decodeDevelopmentControlObservationBytes(encoder.encode(duplicateNestedPublication)),
  ).toBeUndefined();
});

test("decodes native context through the shared initial and update facts readers", () => {
  const initialNone = decodeDevelopmentFacts(pathFacts);
  const initialSites = decodeDevelopmentFacts(siteFacts);
  const updatedSites = decodeDevelopmentUpdate(validSiteOffer);
  const initialUnproved = decodeDevelopmentFacts(unprovedNativeMarkupFacts);
  const updatedUnproved = decodeDevelopmentUpdate(validUnprovedNativeMarkupOffer);

  expect(initialNone?.version).toBe(3);
  expect(initialNone?.updateVersion).toBe(5);
  expect(initialNone?.components[0]?.nativeMarkup).toStrictEqual({ kind: "none" });
  expect(initialSites?.components[0]?.nativeMarkup).toStrictEqual(nativeSiteEvidence);

  if (updatedSites?.kind !== "candidate")
    throw new Error("Expected a decoded native-site candidate");

  expect(updatedSites.facts.version).toBe(3);
  expect(updatedSites.facts.updateVersion).toBe(5);
  expect(updatedSites.facts.components[0]?.nativeMarkup).toStrictEqual(nativeSiteEvidence);
  expect(initialUnproved?.components[0]?.nativeMarkup).toStrictEqual(unprovedNativeMarkup);

  if (updatedUnproved?.kind !== "candidate")
    throw new Error("Expected an explicitly unproved native-context candidate");

  expect(updatedUnproved.facts.components[0]?.nativeMarkup).toStrictEqual(unprovedNativeMarkup);
});

for (const { name, facts } of rejectedFacts) {
  test(`rejects protocol-v6 facts with ${name}`, () => {
    expect(decodeDevelopmentFacts(facts)).toBeUndefined();
    expect(decodeDevelopmentUpdate(candidateWithFacts(facts))).toBeUndefined();
  });
}

for (const { name, frame } of rejectedCandidates) {
  test(`rejects a protocol-v6 candidate with ${name}`, () => {
    expect(decodeDevelopmentUpdate(frame)).toBeUndefined();
  });
}

test("compares native context before a route-remount can discard the affected suffix", () => {
  const exact = compareUpdateFacts(routeBaseFacts, exactRouteCandidateFacts, undefined);

  expect(exact.kind).toBe("compatible");

  if (exact.kind !== "compatible") throw new Error("Expected exact component preservation");

  expect(exact.plan.exactlyUnchangedComponents).toStrictEqual([
    "component-layout",
    "component-page",
  ]);

  const remount = compareUpdateFacts(routeBaseFacts, routeCandidateFacts, routeRemountProof);

  expect(remount.kind).toBe("route-remount");

  const changed = compareUpdateFacts(
    routeBaseFacts,
    changedNativeContextCandidateFacts,
    routeRemountProof,
  );

  expect(changed.kind).toBe("reload");

  if (changed.kind !== "reload") throw new Error("Changed native context must reload");

  expect(changed.categories).toContain("unknown");
  expect(changed.categories).not.toContain("props-abi");

  const unproved = compareUpdateFacts(
    routeBaseFacts,
    unprovedNativeContextCandidateFacts,
    routeRemountProof,
  );

  expect(unproved.kind).toBe("reload");

  if (unproved.kind !== "reload") throw new Error("Unproved native context must reload");

  expect(unproved.categories).toContain("unknown");
});

test("decodes style hot updates through the shared event boundary and retains style-only revisions", () => {
  const decodedStyleRevision = decodeDevelopmentEvent(styleRevisionWithUpdate);

  if (
    !decodedStyleRevision ||
    typeof decodedStyleRevision === "string" ||
    !("type" in decodedStyleRevision) ||
    decodedStyleRevision.type !== "style-revision"
  )
    throw new Error("Expected a decoded style-revision event");

  expect(decodedStyleRevision.plan).toStrictEqual(stylePlan);
  expect(decodedStyleRevision.hotUpdate).toStrictEqual(validPathOffer);
  expect(
    decodeDevelopmentEvent({
      ...styleRevisionWithUpdate,
      hotUpdate: { ...validPathOffer, protocolVersion: 5 },
    }),
  ).toBeUndefined();
  expect(decodeDevelopmentEvent(styleRevisionWithoutUpdate)).toStrictEqual(
    styleRevisionWithoutUpdate,
  );
});
