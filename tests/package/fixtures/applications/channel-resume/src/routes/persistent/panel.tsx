import type { Component } from "hesperia";
import * as client from "hesperia/client";
import { api, messageFor } from "../../../api";

export function Panel(props: Component.Props<{ name: string }>) {
  const view = api.chat(undefined);
  const outcome = client.state("idle");
  const name = props.name();

  return (
    <section id={"persistent-channel-" + name}>
      <output id={"persistent-value-" + name}>{view.value()?.value ?? "waiting"}</output>
      <button
        id={"persistent-send-" + name}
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
      <output id={"persistent-outcome-" + name}>{outcome()}</output>
    </section>
  );
}
