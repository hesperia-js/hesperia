import type { Component, Rendered } from "hesperia";
import * as client from "hesperia/client";
import { receipt } from "../../../api";
import { Panel } from "./panel";

export default function Layout(props: Component.Props<{ children: Rendered }>) {
  const activity = client.state("unobserved");

  return (
    <section id="persistent-channel-shell">
      <Panel name="layout" />
      <button id="inspect-channel" on:click={() => activity.set(receipt())}>
        Inspect
      </button>
      <output id="channel-activity">{activity()}</output>
      {props.children()}
    </section>
  );
}
