import type { Component } from "hesperia";
import * as client from "hesperia/client";
import { api, messageFor, receipt, recordPanelCleanup } from "../../api";

function Panel(props: Component.Props<{ name: string }>) {
  const view = api.chat(undefined);
  const outcome = client.state("idle");
  const name = props.name();

  client.cleanup(() => {
    if (typeof window === "undefined") recordPanelCleanup(name);
  });

  client.effect(() => {
    if (typeof window === "undefined") return;

    const markers = document.documentElement.dataset;

    markers.channelPanelInstalls = (markers.channelPanelInstalls ?? "") + name + ",";

    return () => {
      markers.channelPanelDisposals = (markers.channelPanelDisposals ?? "") + name + ",";
      recordPanelCleanup(name);
    };
  });

  return (
    <section id={"channel-" + name}>
      <output id={"value-" + name}>{view.value()?.value ?? "waiting"}</output>
      <button
        id={"send-" + name}
        on:click={async () => {
          try {
            await view.send(messageFor(name));
            outcome.set("sent");
          } catch (cause) {
            outcome.set("failed: " + String(cause));
          }
        }}
      >
        Send
      </button>
      <output id={"outcome-" + name}>{outcome()}</output>
    </section>
  );
}

export default function Page() {
  const first = client.state(true);
  const second = client.state(true);
  const activity = client.state("unobserved");

  return (
    <main>
      {first() ? <Panel name="first" /> : null}
      {second() ? <Panel name="second" /> : null}
      <button id="remove-first" on:click={() => first.set(false)}>
        Remove first
      </button>
      <button id="remove-second" on:click={() => second.set(false)}>
        Remove second
      </button>
      <button id="inspect-channel" on:click={() => activity.set(receipt())}>
        Inspect
      </button>
      <output id="channel-activity">{activity()}</output>
    </main>
  );
}
