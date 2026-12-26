import { AsyncBoundary, type Component } from "hesperia";
import * as client from "hesperia/client";
import {
  bind as element,
  cleanup,
  client as authorClient,
  effect as observe,
  state,
  unsafeBind,
} from "hesperia/client";
import { retireNativeTemplateGraph, nativeTemplateApi } from "./fixtures/native-template-api.ts";

const formEvents: string[] = [];
const optionEvents: string[] = [];
const nativeTableCleanupIds: string[] = [];

export function nativeFormEvents() {
  return formEvents.slice();
}

export function nativeOptionEvents() {
  return optionEvents.slice();
}

function NativeForm() {
  const result = state("");
  const controller = new AbortController();
  const form = (
    <form
      id="constructor-form"
      on:submit={(event) => {
        event.preventDefault();

        const data = new FormData(form);
        const address = new URL("/profile", window.location.href);

        address.searchParams.set("name", String(data.get("name")));

        result.set(address.pathname + address.search);

        form.dispatchEvent(new CustomEvent("profile-ready", { detail: address.pathname }));
      }}
    >
      <label id="constructor-label" htmlFor="constructor-name">
        Name
      </label>
      <input id="constructor-name" name="name" value="Ada" />
      <button id="constructor-submit" type="submit">
        Read form
      </button>
      <output id="constructor-result">{result()}</output>
    </form>
  );

  observe(() => {
    form.addEventListener("profile-ready", (event) => formEvents.push(event.type), {
      signal: controller.signal,
    });
  });

  cleanup(() => controller.abort());

  return form;
}

async function NativeTemplateDelayed() {
  if (window.location.search.includes("template-first-commit")) {
    const boundId = state("absent");
    const binding = client.unsafeBind<HTMLSpanElement>();

    observe(() => boundId.set(binding()?.id ?? "absent"));

    const nested = (
      <template id="native-template-first-commit-nested">
        <span id="native-template-first-commit-bound" bind={binding}>
          bound
        </span>
      </template>
    );

    const query = nativeTemplateApi.templateReady("first-commit");

    await query;

    const ready = <output id="native-template-first-commit-ready">{boundId()}</output>;

    return [nested, ready];
  }

  const query = nativeTemplateApi.templateReady("ordinary");

  await query;

  return <span id="native-template-delayed">delayed</span>;
}

function NativeTemplateCleanup() {
  if (window.location.search.includes("template-dispose-gate")) {
    client.cleanup(
      () =>
        new Promise<void>((resolve) => {
          window.addEventListener("hesperia-template-dispose-release", () => resolve(), {
            once: true,
          });
        }),
    );
  }

  return <span id="native-template-cleanup">cleanup</span>;
}

function NativeTemplate() {
  const content = state("initial");
  const events = state(0);
  const createdTemplateNodes = state(0);
  const templateRequired = client.bind<HTMLButtonElement>();
  const nestedRequired = client.bind<HTMLButtonElement>();
  const movableOptional = client.unsafeBind<HTMLButtonElement>();
  const innerOptional = client.unsafeBind<HTMLButtonElement>();
  const nestedOptional = client.unsafeBind<HTMLSpanElement>();
  const requiredBindingState = state("");
  const optionalBindingState = state("");

  observe(() => {
    requiredBindingState.set([templateRequired().id, nestedRequired().id].join("|"));
  });

  observe(() => {
    optionalBindingState.set(
      [
        movableOptional()?.id ?? "absent",
        innerOptional()?.id ?? "absent",
        nestedOptional()?.id ?? "absent",
      ].join("|"),
    );
  });

  const template = (
    <template id="native-template">
      <span id="native-template-reactive">{content()}</span>
      <x-hesperia-template-probe id="native-template-probe">probe</x-hesperia-template-probe>
      <button id="native-template-required" bind={templateRequired}>
        required
      </button>
      <button id="native-template-move" bind={movableOptional}>
        move
      </button>
      <button id="native-template-inner-optional" bind={innerOptional}>
        optional
      </button>
      <script id="native-template-json" type="application/json">
        {'{"kind":"template"}'}
      </script>
      <template id="native-nested-template">
        <x-hesperia-template-probe id="native-template-nested-probe">
          nested probe
        </x-hesperia-template-probe>
        <button id="native-template-nested-required" bind={nestedRequired}>
          nested required
        </button>
        <span id="native-template-nested-optional" bind={nestedOptional}>
          nested optional
        </span>
        <span id="native-template-nested-reactive">{content()}</span>
        {createdTemplateNodes() > 0 ? <span id="native-template-before-adoption" /> : null}
        {createdTemplateNodes() > 1 ? <span id="native-template-after-adoption" /> : null}
      </template>
      <AsyncBoundary fallback={<span id="native-template-pending">pending</span>}>
        <NativeTemplateDelayed />
      </AsyncBoundary>
      <button id="native-template-event" on:click={() => events.set(events() + 1)}>
        Count
      </button>
      <NativeTemplateCleanup />
    </template>
  );

  return (
    <section id="native-template-case">
      {template}
      <div id="native-template-target" />
      <output id="native-template-required-bindings">{requiredBindingState()}</output>
      <output id="native-template-optional-bindings">{optionalBindingState()}</output>
      <button
        id="native-template-create-node"
        on:click={() => createdTemplateNodes.set(createdTemplateNodes() + 1)}
      >
        Create template node
      </button>
      <button
        id="native-template-update"
        on:click={() => content.set(content() === "initial" ? "updated" : "adopted update")}
      >
        Update template
      </button>
      <output id="native-template-events">{events()}</output>
    </section>
  );
}

type NativeTableRowProps = {
  id: string;
  label: string;
};

function NativeTableRow(props: Component.Props<NativeTableRowProps>) {
  const id = props.id();
  const label = props.label();

  cleanup(() => {
    if (typeof window === "undefined") return;
    nativeTableCleanupIds.push(id);
    document.body?.setAttribute("data-native-table-cleanups", nativeTableCleanupIds.join("|"));
  });

  return (
    <tr id={"standards-table-row-" + id}>
      <td>{label}</td>
    </tr>
  );
}

function NativeStandards() {
  const expanded = state<boolean | null>(false);
  const labelTarget = state("standards-field-a");
  const content = state("first content");
  const svgTitle = state("First SVG title");
  const data = state('{"message":"<ready>"}');
  const defaultText = state("\nfirst & <second>");
  const tableRows = state([
    { id: "a", label: "A" },
    { id: "b", label: "B" },
  ]);
  const tableEdges = state(true);

  return (
    <section id="native-standards">
      <label id="standards-label" htmlFor={labelTarget()}>
        Choose field
      </label>
      <input id="standards-field-a" />
      <input id="standards-field-b" />
      <output id="standards-output" htmlFor={labelTarget()}>
        Calculated value
      </output>
      <div id="standards-content" aria-expanded={expanded()} textContent={content()} />
      <svg id="standards-svg" className="native-symbol">
        <title id="standards-svg-title">{svgTitle()}</title>
      </svg>
      <script id="standards-data" type="application/json">
        {data()}
      </script>
      <form id="standards-textarea-form">
        <textarea id="standards-textarea">{defaultText()}</textarea>
        <button type="reset" id="standards-textarea-reset">
          Reset textarea
        </button>
      </form>
      <table id="standards-implied-body">
        <tr id="standards-row-a">
          <td>First row</td>
        </tr>
        <tr id="standards-row-b">
          <td>Second row</td>
        </tr>
      </table>
      <table id="standards-explicit-body">
        <tbody>
          <tr>
            <td>Explicit row</td>
          </tr>
        </tbody>
      </table>
      <table id="standards-table-layout">
        <caption id="standards-table-caption">Mixed rows</caption>
        {tableEdges() ? <NativeTableRow key="edge-a" id="edge-a" label="Edge A" /> : null}
        {tableRows().map((row) => (
          <NativeTableRow key={row.id} id={row.id} label={row.label} />
        ))}
        {tableEdges() ? <NativeTableRow key="edge-b" id="edge-b" label="Edge B" /> : null}
        <script id="standards-table-json" type="application/json">
          {'{"rows":true}'}
        </script>
        <style id="standards-table-style">{"#standards-table-layout{color:red}"}</style>
        <template id="standards-table-template">
          <template id="standards-table-nested-template">
            <tr id="standards-table-template-row">
              <td>template row</td>
            </tr>
          </template>
        </template>
        <tbody id="standards-table-explicit">
          <tr id="standards-table-explicit-row">
            <td>Explicit row</td>
          </tr>
        </tbody>
      </table>
      <button
        id="standards-table-reorder"
        on:click={() =>
          tableRows.set([
            { id: "b", label: "Bee" },
            { id: "a", label: "Aye" },
          ])
        }
      >
        Reorder table rows
      </button>
      <button
        id="standards-table-empty"
        on:click={() => {
          tableEdges.set(false);
          tableRows.set([]);
        }}
      >
        Empty table rows
      </button>
      <button
        id="standards-table-restore"
        on:click={() => {
          tableEdges.set(true);
          tableRows.set([
            { id: "a", label: "A" },
            { id: "b", label: "B" },
          ]);
        }}
      >
        Restore table rows
      </button>
      <button
        id="standards-update"
        on:click={() => {
          expanded.set(true);

          labelTarget.set("standards-field-b");

          content.set("second content");

          svgTitle.set("Second SVG title");

          data.set('{"message":"<updated>"}');

          defaultText.set("second & <third>");
        }}
      >
        Update native content
      </button>
      <button id="standards-remove-aria" on:click={() => expanded.set(null)}>
        Remove ARIA state
      </button>
      <NativeTemplate />
    </section>
  );
}

export default function Native() {
  cleanup(retireNativeTemplateGraph);

  const circle = element<SVGCircleElement>();
  const field = element<HTMLInputElement>();
  const math = element<MathMLElement>();
  const optional = unsafeBind<HTMLSpanElement>();
  const bindings = state("");
  const eventResult = state("");
  const nativeText = state<string | null>("Prefix: ");
  const optionalValue = state("");
  let recursiveOnceCalls = 0;
  const sharedOnce = client.events.once(function (this: HTMLButtonElement, event: MouseEvent) {
    optionEvents.push(`once:${this.id}:${event.currentTarget === this}`);
  });

  observe(() => {
    optionalValue.set(optional() ? "present" : "absent");
  });

  observe(() => {
    bindings.set(
      [
        circle().namespaceURI,
        circle().r.baseVal.value,
        field().namespaceURI,
        math().namespaceURI,
      ].join("|"),
    );
  });

  const content = (
    <section id="native" style="color: rgb(255, 0, 0)" aria-busy={false}>
      <svg viewBox="0 0 10 10">
        <a id="svg-link" href="#native">
          <circle id="circle" bind={circle} r={3} cx={5} cy={5} />
        </a>
        <foreignObject>
          <input
            id="native-input"
            bind={field}
            on:keydown={(event) => eventResult.set(event.key)}
          />
        </foreignObject>
      </svg>
      <math>
        <mi id="math-token" bind={math}>
          x
        </mi>
        <mtext>
          <span id="math-html">text</span>
        </mtext>
      </math>
      <button
        id="native-click"
        on:click={function (event) {
          eventResult.set(this.tagName + ":" + event.clientX);
        }}
      >
        Click
      </button>
      <div
        id="native-option-capture"
        on:click={authorClient.events.capture(() => optionEvents.push("capture"))}
      >
        <button id="native-option-capture-target" on:click={() => optionEvents.push("target")}>
          Capture target
        </button>
      </div>
      <button id="native-option-once-a" on:click={sharedOnce}>
        Once A
      </button>
      <button id="native-option-once-b" on:click={sharedOnce}>
        Once B
      </button>
      <button
        id="native-option-once-recursive"
        on:click={authorClient.events.once(function (this: HTMLButtonElement) {
          recursiveOnceCalls += 1;
          optionEvents.push(`once-recursive:${recursiveOnceCalls}`);

          if (recursiveOnceCalls === 1) this.dispatchEvent(new Event("click"));
        })}
      >
        Recursive once
      </button>
      <button
        id="native-option-passive"
        on:click={authorClient.events.passive((event: MouseEvent) => {
          event.preventDefault();

          optionEvents.push(`passive:${event.defaultPrevented}`);
        })}
      >
        Passive
      </button>
      <button
        id="native-option-ordinary"
        on:click={(event: MouseEvent) => {
          event.preventDefault();

          optionEvents.push(`ordinary:${event.defaultPrevented}`);
        }}
      >
        Ordinary
      </button>
      <button
        id="native-option-passive-return"
        on:click={authorClient.events.passive((event: MouseEvent) => {
          event.returnValue = false;
          optionEvents.push(`passive-return:${event.returnValue}:${event.defaultPrevented}`);
        })}
      >
        Passive return value
      </button>
      <button
        id="native-option-ordinary-return"
        on:click={(event: MouseEvent) => {
          event.returnValue = false;
          optionEvents.push(`ordinary-return:${event.returnValue}:${event.defaultPrevented}`);
        }}
      >
        Ordinary return value
      </button>
      <button
        id="native-option-fault"
        on:click={authorClient.events.once(() => {
          optionEvents.push("fault");

          throw new Error("native event pair failed");
        })}
      >
        Fault
      </button>
      <div id="native-text-content" textContent={nativeText()}>
        <span id="native-text-content-child">child</span>
      </div>
      <button id="native-text-content-replace" on:click={() => nativeText.set("Replaced")}>
        Replace content
      </button>
      <button id="native-text-content-clear" on:click={() => nativeText.set(null)}>
        Clear content
      </button>
      <output id="binding-result">{bindings()}</output>
      <output id="event-result">{eventResult()}</output>
      <span id="optional-native" bind={optional}>
        optional
      </span>
      <output id="optional-result">{optionalValue()}</output>
      <NativeForm />
      <NativeStandards />
    </section>
  );

  return content;
}
