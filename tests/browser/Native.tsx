import * as client from "hesperia/client";
import {
  bind as element,
  cleanup,
  client as authorClient,
  effect as observe,
  state,
  unsafeBind,
} from "hesperia/client";

const formEvents: string[] = [];
const optionEvents: string[] = [];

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

export default function Native() {
  const circle = element<SVGCircleElement>();
  const field = element<HTMLInputElement>();
  const math = element<MathMLElement>();
  const optional = unsafeBind<HTMLSpanElement>();
  const bindings = state("");
  const eventResult = state("");
  const optionalValue = state("");
  const nativeText = state<string | null>("Prefix: ");
  const textareaDefault = state("\n<seed>&");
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
        <title id="native-svg-title">Native graphic</title>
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
      <form id="native-textarea-form">
        <textarea id="native-textarea">{textareaDefault()}</textarea>
        <button
          type="button"
          id="native-textarea-update"
          on:click={() => textareaDefault.set("next default")}
        >
          Change textarea default
        </button>
        <button type="reset" id="native-textarea-reset">
          Reset textarea
        </button>
      </form>
      <output id="binding-result">{bindings()}</output>
      <output id="event-result">{eventResult()}</output>
      <span id="optional-native" bind={optional}>
        optional
      </span>
      <output id="optional-result">{optionalValue()}</output>
      <NativeForm />
    </section>
  );

  return content;
}
