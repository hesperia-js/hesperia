import { AsyncBoundary, type Component, type Page } from "hesperia";
import { reset } from "hesperia/aeolia";
import * as client from "hesperia/client";
import { metadata as registerMetadata } from "hesperia/client";
import { defineComponent, element, type Rendered } from "hesperia/runtime";
import {
  apiA,
  apiB,
  observedApi,
  observedGraphQLInput,
  optionalRequiredMessage,
  positionedFeedApi,
  positionedFeedMissingApi,
  readObservedGraphQLStats,
  requiredApi,
  writeObservedGraphQLCache,
} from "../../../api";

interface SharedValue {
  readonly marker: string;
}

async function A(props: Component.Props<{ shared: SharedValue }>) {
  const message = await apiA.message("shared-a");

  return (
    <output id="result-a">
      {message().message}:{props.shared().marker}
    </output>
  );
}

async function B(props: Component.Props<{ shared: SharedValue }>) {
  const message = await apiB.message("shared-b");

  return (
    <output id="result-b">
      {message().message}:{props.shared().marker}
    </output>
  );
}

async function SiblingA() {
  const message = await apiA.message("sibling-a");

  return <output id="result-a">{message().message}</output>;
}

async function SiblingB() {
  const message = await apiB.message("sibling-b");

  return <output id="result-b">{message().message}</output>;
}

function LoadingA(props: Component.Props<{ observerKey: string }>) {
  return (
    <section id="loading-a">
      <output id="loading-a-status">
        {typeof window === "undefined" ? "server" : apiA.message(props.observerKey()).status()}
      </output>
      <button
        id="reset-a"
        on:click={async () => {
          await reset(apiA);
        }}
      >
        Reset A
      </button>
    </section>
  );
}

function LoadingB() {
  return <section id="loading-b">Waiting for B</section>;
}

async function RequiredTransferContent() {
  const missingMessage = optionalRequiredMessage();
  let skippedInputs = 0;
  const optionalCaller = missingMessage?.(
    (skippedInputs++,
    client.state("skipped input", {
      get equals(): never {
        throw new Error("A skipped optional argument constructed State");
      },
    }),
    "must-not-request"),
  );
  const skippedQuery = optionalCaller === undefined ? undefined : await optionalCaller;
  const defaultCaller = requiredApi.message("required-transfer");
  const zeroCaller = requiredApi.message("required-transfer", { revalidateAfterMs: 0 });
  const fractionalCaller = requiredApi.message("required-transfer", { revalidateAfterMs: 0.5 });
  const message = await defaultCaller;
  const shared = { marker: "required-shared", undefinedMember: undefined };
  const local = client.state(shared);
  const observation = client.state("");
  const required = client.derived(() => ({
    message: message().message,
    shared: local(),
    defaultStatus: defaultCaller.status(),
    zeroStatus: zeroCaller.status(),
    fractionalStatus: fractionalCaller.status(),
  }));

  return (
    <section id="required-transfer">
      <output id="required-transfer-value">{required().message}</output>
      <output id="required-transfer-optional">
        {skippedQuery === undefined && skippedInputs === 0 ? "skipped" : "evaluated"}
      </output>
      <output id="required-transfer-alias">
        {required().shared === shared ? "same" : "different"}
      </output>
      <output id="required-transfer-callers">
        {required().defaultStatus}:{required().zeroStatus}:{required().fractionalStatus}
      </output>
      <output id="required-transfer-undefined">
        {Object.hasOwn(required().shared, "undefinedMember") &&
        required().shared.undefinedMember === undefined
          ? "present"
          : "missing"}
      </output>
      <button
        id="read-required-transfer"
        on:click={() => {
          const first = required();
          const second = required();

          observation.set(
            first === second && first.shared === shared ? first.message : "lost-alias",
          );
        }}
      >
        Read cached closure
      </button>
      <output id="required-transfer-observation">{observation()}</output>
    </section>
  );
}

interface PositionedFeedContentProps {
  readonly mode: "missing" | "late" | "handoff" | "template-handoff";
}

async function PositionedFeedContent(props: Component.Props<PositionedFeedContentProps>) {
  const mode = props.mode();
  const id =
    mode === "missing"
      ? "missing-feed"
      : mode === "late"
        ? "late-feed"
        : mode === "template-handoff"
          ? "template-handoff-feed"
          : "handoff-feed";
  const feed =
    mode === "missing" ? positionedFeedMissingApi.events({ id }) : positionedFeedApi.events({ id });
  const terminal = await apiA.message("feed-terminal-" + mode);
  const value = client.derived(() => feed.value()?.message ?? "waiting");

  return (
    <section id="positioned-feed-content">
      <output id="positioned-feed-value">{value()}</output>
      <output id="positioned-feed-terminal">{terminal().message}</output>
    </section>
  );
}

let nativeTableSourceRenderCount = 0;

function recordNativeTableSourceRender() {
  nativeTableSourceRenderCount += typeof window === "undefined" ? 100 : 1;
}

interface NativeTableSlotProps {
  readonly id: string;
  readonly countId: string;
  readonly children: Rendered;
}

function NativeTableSlot(props: Component.Props<NativeTableSlotProps>) {
  recordNativeTableSourceRender();
  const children = props.children();

  return (
    <table id={props.id()}>
      <caption>
        <output id={props.countId()}>{nativeTableSourceRenderCount}</output>
      </caption>
      {children}
    </table>
  );
}

function NativeTableRow(props: Component.Props<{ id: string; label: string }>) {
  recordNativeTableSourceRender();

  return (
    <tr id={props.id()}>
      <td>{props.label()}</td>
    </tr>
  );
}

function NativeTableRangeR(props: Component.Props<{ showNestedRow: boolean }>) {
  return (
    <>
      <NativeTableRow id="native-standards-inner-row-a" label="row A in opaque range R" />
      <>
        {props.showNestedRow() ? (
          <tr id="native-standards-inner-row-e">
            <td>row E in nested empty range</td>
          </tr>
        ) : null}
      </>
    </>
  );
}

function NativeEmptyParent(props: Component.Props<{ showNestedRow: boolean }>) {
  return props.showNestedRow() ? (
    <tr id="native-standards-empty-parent-row">
      <td>row Q in nested empty parent</td>
    </tr>
  ) : null;
}

function NativeTableRowBlock(
  props: Component.Props<{ showNestedRow: boolean; showEmptyParentRow: boolean }>,
) {
  return (
    <>
      <NativeTableRangeR showNestedRow={props.showNestedRow()} />
      <NativeTableRow id="native-standards-inner-row-b" label="row B sibling after R" />
      <NativeEmptyParent showNestedRow={props.showEmptyParentRow()} />
    </>
  );
}

function NativeTableGroup(props: Component.Props<{ id: string; rowId: string; label: string }>) {
  return (
    <tbody id={props.id()}>
      <NativeTableRow id={props.rowId()} label={props.label()} />
    </tbody>
  );
}

function OrdinaryLivePositionedFeed() {
  const feed = positionedFeedMissingApi.events({ id: "ordinary-live" });
  const value = client.derived(() => feed.value()?.message ?? "waiting");

  return <output id="ordinary-live-feed-value">{value()}</output>;
}

async function ObservedGraphQLA() {
  // Keep A behind its independent raw gate so B can publish first.
  await apiA.message("observed-a-gate");
  const result = await observedApi.shared(observedGraphQLInput);
  const observed = client.derived(() => result().data?.gate ?? "missing");

  return <output id="observed-a-value">{observed()}</output>;
}

async function ObservedGraphQLB() {
  const result = await observedApi.shared(observedGraphQLInput);
  const observed = client.derived(() => result().data?.gate ?? "missing");

  return <output id="observed-b-value">{observed()}</output>;
}

function ObservedGraphQLLoadingA() {
  return <section id="observed-a-loading">Waiting for A</section>;
}

function ObservedGraphQLLoadingB() {
  return <section id="observed-b-loading">Waiting for B</section>;
}

async function NativeStagedInnerBoundary() {
  const innerTemplateBoundary = (
    <AsyncBoundary
      fallback={
        <output id="native-standards-nested-template-loading">
          Waiting for the nested template
        </output>
      }
    >
      <NativeStagedInnerTemplateContent />
    </AsyncBoundary>
  );

  return innerTemplateBoundary;
}

async function NativeStagedInnerTemplateContent() {
  const innerLateText = client.state("");
  const showNestedRow = client.state(false);
  const showEmptyParentRow = client.state(false);
  const groupRows = client.state([
    {
      id: "native-standards-group-a",
      rowId: "native-standards-group-a-row",
      label: "group A row",
    },
    {
      id: "native-standards-group-b",
      rowId: "native-standards-group-b-row",
      label: "group B row",
    },
  ]);
  const innerTableRows = (
    <>
      <NativeTableRowBlock
        showNestedRow={showNestedRow()}
        showEmptyParentRow={showEmptyParentRow()}
      />
      {groupRows().map((group) => (
        <NativeTableGroup key={group.id} id={group.id} rowId={group.rowId} label={group.label} />
      ))}
    </>
  );
  const innerMessage = await apiA.message("native-standards-template");

  return (
    <template id="native-standards-nested-template">
      <section id="native-standards-inner-template-content">
        <button id="native-standards-show-nested-row" on:click={() => showNestedRow.set(true)}>
          Add row E
        </button>
        <button id="native-standards-hide-nested-row" on:click={() => showNestedRow.set(false)}>
          Remove row E
        </button>
        <button
          id="native-standards-show-empty-parent-row"
          on:click={() => showEmptyParentRow.set(true)}
        >
          Add row Q
        </button>
        <button
          id="native-standards-hide-empty-parent-row"
          on:click={() => showEmptyParentRow.set(false)}
        >
          Remove row Q
        </button>
        <button
          id="native-standards-reverse-inner-groups"
          on:click={() => groupRows.set([...groupRows()].reverse())}
        >
          Reverse table groups
        </button>
        <button
          id="native-standards-inner-update"
          on:click={() => innerLateText.set("created after adoption")}
        >
          Create a node in the adopted template
        </button>
        <NativeTableSlot
          id="native-standards-inner-table"
          countId="native-standards-inner-table-source-count"
        >
          {innerTableRows}
          <tr id="native-standards-inner-value-row">
            <td>
              <output id="native-standards-nested-value">{innerMessage().message}</output>
            </td>
          </tr>
          <tr id="native-standards-inner-late-row">
            <td>
              <output id="native-standards-inner-late">{innerLateText()}</output>
            </td>
          </tr>
        </NativeTableSlot>
      </section>
    </template>
  );
}

async function NativeStandardsTemplateContent() {
  const value = client.state("server template-local state");
  const lateText = client.state("");

  return (
    <template id="native-standards-template">
      <section id="native-standards-template-content">
        <output id="native-standards-template-value">{value()}</output>
        <button
          id="native-standards-template-update"
          on:click={() => {
            value.set("updated template-local state");
            lateText.set(lateText() + "created after claim");
          }}
        >
          Update template content
        </button>
        <output id="native-standards-template-late">{lateText()}</output>
        <AsyncBoundary
          fallback={
            <output id="native-standards-staged-inner-loading">
              Preparing the nested template
            </output>
          }
        >
          <NativeStagedInnerBoundary />
        </AsyncBoundary>
        <native-template-probe id="native-standards-custom-element" />
        {/* Preserve the compiler's significant trailing JSX text whitespace. */}
        {/* prettier-ignore */}
        <script id="native-standards-inert-script" type="application/json">true</script>
      </section>
    </template>
  );
}

function nativeTemplateNodeLimit(count: number, id: string) {
  return defineComponent<Record<string, never>>((owner) =>
    element(
      owner,
      "template",
      { id },
      Array.from({ length: count }, () => element(owner, "x", {}, [])),
    ),
  );
}

const NativeTemplateNodeLimitWithin = nativeTemplateNodeLimit(
  4_087,
  "native-template-node-limit-within",
);
const NativeTemplateNodeLimitOver = nativeTemplateNodeLimit(
  4_088,
  "native-template-node-limit-over",
);

async function NativeTemplateNodeLimitWithinWait() {
  await apiA.message("native-template-node-limit-within");

  return <NativeTemplateNodeLimitWithin />;
}

async function NativeTemplateNodeLimitOverWait() {
  await apiA.message("native-template-node-limit-over");

  return <NativeTemplateNodeLimitOver />;
}

async function NativeTemplateServerProof(props: Component.Props<{ name: string }>) {
  const name = props.name();

  await apiA.message("native-template-proof-" + name);

  if (name === "text-under-limit")
    return <template id="native-template-proof">{"x".repeat(65_536)}</template>;

  if (name === "text-over-limit")
    return <template id="native-template-proof">{"x".repeat(131_073)}</template>;

  if (name === "bytes-under-limit")
    return (
      <template id="native-template-proof">
        <span data-budget={"x".repeat(131_072)} />
      </template>
    );

  if (name === "bytes-over-limit")
    return (
      <template id="native-template-proof">
        <span data-budget={"x".repeat(175_000)} />
      </template>
    );

  if (name === "content-empty")
    return (
      <template id="native-template-proof" textContent="">
        <span id="native-template-proof-child">template proof child</span>
      </template>
    );

  if (name === "content-null")
    return (
      <template id="native-template-proof" textContent={null}>
        <span id="native-template-proof-child">template proof child</span>
      </template>
    );

  if (name === "content-nonempty")
    return (
      <template id="native-template-proof" textContent="ordinary child">
        <span id="native-template-proof-child">template proof child</span>
      </template>
    );

  if (name === "content-dynamic-nonempty") {
    const content = client.state("ordinary child");

    return (
      <template id="native-template-proof" textContent={content()}>
        <span id="native-template-proof-child">template proof child</span>
      </template>
    );
  }

  throw new Error("Unknown template proof case: " + name);
}

async function NativeStandardsLateTableRow() {
  const message = await apiA.message("native-standards-table");

  return (
    <tr id="native-standards-table-late-row">
      <td>{message().message}</td>
    </tr>
  );
}

async function NativeTableCancelLateRow() {
  const message = await apiA.message("native-table-cancel");

  return (
    <tr id="native-table-cancel-late-row">
      <td>{message().message}</td>
    </tr>
  );
}

async function PositionedFeedTemplateRows() {
  const message = await apiA.message("native-table-template");

  return (
    <>
      <tr id="positioned-feed-template-late-row">
        <td>{message().message}</td>
      </tr>
      <tr id="positioned-feed-template-feed-row">
        <td>
          <AsyncBoundary
            fallback={
              /* Preserve the compiler's significant trailing JSX text whitespace. */
              /* prettier-ignore */
              <span id="positioned-feed-template-feed-loading">
                Waiting for the template Feed
              </span>
            }
          >
            <PositionedFeedContent mode="template-handoff" />
          </AsyncBoundary>
        </td>
      </tr>
    </>
  );
}

type MetadataWindow = Window & {
  __hesperiaNativeMetadataCallbackRuns?: number;
  __hesperiaNativeConditionalMetadataCallbackRuns?: number;
  __hesperiaNativeActivationMetadataCallbackRuns?: number;
  __hesperiaNativeMetadataArgumentEvaluations?: number;
};

export default function SharedPage(
  props: Page.Props<{ queryParams: { phase?: string; conditional?: string } }>,
) {
  const phase = props.queryParams().get("phase");

  if (phase?.startsWith("native-template-proof-")) {
    return (
      <main id="native-template-proof-route">
        <AsyncBoundary fallback={<output id="native-template-proof-pending">pending</output>}>
          <NativeTemplateServerProof name={phase.slice("native-template-proof-".length)} />
        </AsyncBoundary>
      </main>
    );
  }

  if (phase === "native-standards") {
    const metadataTitle = client.state<string | undefined>("Native managed <title> & initial");
    const metadataCallCount = client.state(0);
    const metadataCallbackRunCountKey = "__hesperiaNativeMetadataCallbackRuns";
    const conditionalCallbackRunCountKey = "__hesperiaNativeConditionalMetadataCallbackRuns";
    const activationCallbackRunCountKey = "__hesperiaNativeActivationMetadataCallbackRuns";
    const metadataArgumentEvaluationCountKey = "__hesperiaNativeMetadataArgumentEvaluations";

    client.metadata({
      meta: [
        {
          name: "native-managed-direct-duplicate",
          content: "first",
          "data-native-managed": "true",
        },
        {
          name: "native-managed-direct-duplicate",
          content: "second",
          "data-native-managed": "true",
        },
      ],
    });

    const nativeManagedLink = {
      rel: "alternate",
      href: "/native-managed.json",
      type: "application/json",
      "data-native-managed": "true",
    };

    client.metadata({ link: [nativeManagedLink] });

    const countMetadataArgumentEvaluation = () => {
      if (typeof window === "undefined") return;

      const current = Number(
        (window as MetadataWindow).__hesperiaNativeMetadataArgumentEvaluations ?? 0,
      );

      Reflect.set(window, metadataArgumentEvaluationCountKey, current + 1);
    };
    const registerActivationMetadata = (activation: string) => {
      const fixedInputRow = {
        name: "native-managed-activation-fixed",
        content: activation + "-registered",
      };

      client.metadata(
        (countMetadataArgumentEvaluation(),
        {
          meta: [fixedInputRow],
        }),
      );
      fixedInputRow.content = activation + "-mutated";

      registerMetadata(() => {
        if (typeof window !== "undefined") {
          const current = Number(
            (window as MetadataWindow).__hesperiaNativeActivationMetadataCallbackRuns ?? 0,
          );

          Reflect.set(window, activationCallbackRunCountKey, current + 1);
        }

        return {
          meta: [
            {
              name: "native-managed-activation-reactive",
              content: activation + ": " + (metadataTitle() ?? "withdrawn"),
            },
          ],
        };
      });
    };

    registerActivationMetadata("first");
    registerActivationMetadata("second");

    if (props.queryParams().get("conditional") === "yes")
      registerMetadata(() => {
        if (typeof window !== "undefined") {
          const current = Number(
            (window as MetadataWindow).__hesperiaNativeConditionalMetadataCallbackRuns ?? 0,
          );

          Reflect.set(window, conditionalCallbackRunCountKey, current + 1);
        }

        return {
          meta: [{ name: "native-managed-conditional", content: "included" }],
        };
      });

    registerMetadata(() => {
      if (typeof window !== "undefined") {
        const current = Number(
          (window as MetadataWindow).__hesperiaNativeMetadataCallbackRuns ?? 0,
        );

        Reflect.set(window, metadataCallbackRunCountKey, current + 1);
      }

      const title = metadataTitle();

      return title === undefined ? {} : { title };
    });

    const readMetadataCallbackRuns = () =>
      metadataCallCount.set(
        typeof window === "undefined"
          ? 0
          : Number((window as MetadataWindow).__hesperiaNativeMetadataCallbackRuns ?? 0),
      );
    const textContent = client.state("server <native> & text");
    const textareaText = "\n<initial>&tail";

    return (
      <main id="native-standards">
        <button
          id="native-standards-update-metadata"
          on:click={() => metadataTitle.set("Native managed <title> & updated")}
        >
          Update managed metadata
        </button>
        <button
          id="native-standards-clear-metadata-title"
          on:click={() => metadataTitle.set(undefined)}
        >
          Withdraw managed title
        </button>
        <button id="native-standards-read-metadata-count" on:click={readMetadataCallbackRuns}>
          Read metadata callback count
        </button>
        <output id="native-standards-metadata-count">{metadataCallCount()}</output>
        <output id="native-standards-shared-state">{metadataTitle() ?? "withdrawn"}</output>
        <div
          id="native-standards-aria"
          aria-hidden={false}
          aria-busy={true}
          aria-label={undefined}
        />
        <label id="native-standards-label" htmlFor="native-standards-input">
          Native label
        </label>
        <output id="native-standards-output" htmlFor="native-standards-input">
          Native output
        </output>
        <input id="native-standards-input" />
        <div id="native-standards-text-content" textContent={textContent()} />
        <button
          id="native-standards-update"
          on:click={() => textContent.set("updated after claim")}
        >
          Update text content
        </button>
        <svg id="native-standards-svg" className="native-svg-class" viewBox="0 0 8 8">
          <title id="native-standards-svg-title">{"SVG <title> & marker"}</title>
        </svg>
        <textarea id="native-standards-textarea">{textareaText}</textarea>
        <table id="native-standards-explicit-table">
          <tbody id="native-standards-explicit-body">
            <tr id="native-standards-explicit-row">
              <td>Explicit row group</td>
            </tr>
          </tbody>
        </table>
        <table id="native-standards-implied-table">
          <tr id="native-standards-implied-row">
            <td>Implied row group</td>
          </tr>
        </table>
        <template id="native-standards-table-template">
          <section id="native-standards-table-host">
            <NativeTableSlot
              id="native-standards-table"
              countId="native-standards-table-source-count"
            >
              <NativeTableRow id="native-standards-table-slot-row-a" label="slot row A" />
              <>
                <NativeTableRow id="native-standards-table-slot-row-b" label="slot row B" />
                <NativeTableRow id="native-standards-table-slot-row-c" label="slot row C" />
              </>
              <tr id="native-standards-table-input-row">
                <td>
                  <input id="native-standards-table-input" type="text" value="server table value" />
                </td>
              </tr>
              <AsyncBoundary
                fallback={
                  <tr id="native-standards-table-loading-row">
                    <td>Waiting for the table row</td>
                  </tr>
                }
              >
                <NativeStandardsLateTableRow />
              </AsyncBoundary>
            </NativeTableSlot>
          </section>
        </template>
        <AsyncBoundary
          fallback={
            <section id="native-standards-template-loading">
              Waiting for native template content
            </section>
          }
        >
          <NativeStandardsTemplateContent />
        </AsyncBoundary>
        <div id="native-standards-template-clone-host" />
        <div id="native-standards-template-import-host" />
      </main>
    );
  }

  if (phase === "native-template-node-limit-within") {
    return (
      <AsyncBoundary
        fallback={
          <section id="native-template-node-limit-within-loading">
            Waiting for the within-limit template
          </section>
        }
      >
        <NativeTemplateNodeLimitWithinWait />
      </AsyncBoundary>
    );
  }

  if (phase === "native-template-node-limit-over") {
    return (
      <AsyncBoundary
        fallback={
          <section id="native-template-node-limit-over-loading">
            Waiting for the over-limit template
          </section>
        }
      >
        <NativeTemplateNodeLimitOverWait />
      </AsyncBoundary>
    );
  }

  if (phase === "native-table-cancel") {
    const showLateTable = client.state(true);

    return (
      <main id="native-table-cancel-route">
        <button id="cancel-native-table" on:click={() => showLateTable.set(false)}>
          Remove the pending native table
        </button>
        {showLateTable() ? (
          <template id="native-table-cancel-template">
            <section id="native-table-cancel-host">
              <NativeTableSlot
                id="native-table-cancel-table"
                countId="native-table-cancel-source-count"
              >
                <NativeTableRow id="native-table-cancel-slot-row" label="retained slot row" />
                <AsyncBoundary
                  fallback={
                    <tr id="native-table-cancel-loading-row">
                      <td>Waiting for the late table row</td>
                    </tr>
                  }
                >
                  <NativeTableCancelLateRow />
                </AsyncBoundary>
              </NativeTableSlot>
            </section>
          </template>
        ) : (
          <output id="native-table-cancelled">The pending table was removed</output>
        )}
      </main>
    );
  }

  if (phase === "feed-template-handoff") {
    return (
      <main id="positioned-feed-template-route">
        <template id="positioned-feed-template">
          <section id="positioned-feed-template-host">
            <NativeTableSlot
              id="positioned-feed-template-table"
              countId="positioned-feed-template-source-count"
            >
              <NativeTableRow
                id="positioned-feed-template-slot-row-a"
                label="template slot row A"
              />
              <>
                <NativeTableRow
                  id="positioned-feed-template-slot-row-b"
                  label="template slot row B"
                />
                <NativeTableRow
                  id="positioned-feed-template-slot-row-c"
                  label="template slot row C"
                />
              </>
              <AsyncBoundary
                fallback={
                  <tr id="positioned-feed-template-table-loading-row">
                    <td>Waiting for the late table row</td>
                  </tr>
                }
              >
                <PositionedFeedTemplateRows />
              </AsyncBoundary>
            </NativeTableSlot>
          </section>
        </template>
      </main>
    );
  }

  if (phase === "feed-live-negative") {
    const showLiveFeed = client.state(false);

    return (
      <main id="positioned-feed-live">
        <button id="start-ordinary-live-feed" on:click={() => showLiveFeed.set(true)}>
          Start ordinary live Feed
        </button>
        {showLiveFeed() ? <OrdinaryLivePositionedFeed /> : null}
      </main>
    );
  }

  if (phase === "feed-missing-hook" || phase === "feed-late" || phase === "feed-handoff") {
    const showFeedBoundary = client.state(true);
    const mode =
      phase === "feed-missing-hook" ? "missing" : phase === "feed-late" ? "late" : "handoff";

    return (
      <main id="positioned-feed-route">
        <button id="cancel-positioned-feed" on:click={() => showFeedBoundary.set(false)}>
          Cancel Feed content
        </button>
        {showFeedBoundary() ? (
          <AsyncBoundary
            fallback={
              <section id="positioned-feed-loading">Waiting for the positioned Feed</section>
            }
          >
            <PositionedFeedContent mode={mode} />
          </AsyncBoundary>
        ) : (
          <output id="feed-cancelled">Feed boundary cancelled</output>
        )}
      </main>
    );
  }

  if (props.queryParams().get("phase") === "required-transfer") {
    return (
      <AsyncBoundary
        fallback={<section id="required-transfer-loading">Waiting for required cache</section>}
      >
        <RequiredTransferContent />
      </AsyncBoundary>
    );
  }

  if (props.queryParams().get("phase") === "observed-graphql") {
    const showObservedA = client.state(true);
    const showObservedB = client.state(true);
    const observedStats = client.state("");

    return (
      <main id="observed-graphql">
        <section id="observed-graphql-controls">
          <button
            id="observed-write-before"
            on:click={() => {
              writeObservedGraphQLCache("browser:observed-before-cancel");
              observedStats.set(JSON.stringify(readObservedGraphQLStats()));
            }}
          >
            Write before A cancellation
          </button>
          <button id="observed-cancel-a" on:click={() => showObservedA.set(false)}>
            Cancel A
          </button>
          <button
            id="observed-write-after"
            on:click={() => {
              writeObservedGraphQLCache("browser:observed-after-cancel");
              observedStats.set(JSON.stringify(readObservedGraphQLStats()));
            }}
          >
            Write after A cancellation
          </button>
          <button
            id="observed-refresh-stats"
            on:click={() => observedStats.set(JSON.stringify(readObservedGraphQLStats()))}
          >
            Refresh cache stats
          </button>
          <button id="observed-remove-b" on:click={() => showObservedB.set(false)}>
            Remove B
          </button>
          <output id="observed-stats">{observedStats()}</output>
        </section>

        {showObservedA() ? (
          <AsyncBoundary fallback={<ObservedGraphQLLoadingA />}>
            <ObservedGraphQLA />
          </AsyncBoundary>
        ) : null}

        {showObservedB() ? (
          <AsyncBoundary fallback={<ObservedGraphQLLoadingB />}>
            <ObservedGraphQLB />
          </AsyncBoundary>
        ) : null}
      </main>
    );
  }

  if (props.queryParams().get("phase") === "sibling-liveness") {
    return (
      <main id="shared-page">
        <AsyncBoundary fallback={<LoadingA observerKey="sibling-observer" />}>
          <SiblingA />
        </AsyncBoundary>
        <AsyncBoundary fallback={<LoadingB />}>
          <SiblingB />
        </AsyncBoundary>
      </main>
    );
  }

  const shared = { marker: "shared-O" };

  return (
    <main id="shared-page">
      <AsyncBoundary fallback={<LoadingA observerKey="loading-observer" />}>
        <A shared={shared} />
      </AsyncBoundary>
      <AsyncBoundary fallback={<LoadingB />}>
        <B shared={shared} />
      </AsyncBoundary>
    </main>
  );
}
