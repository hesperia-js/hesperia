import type { Component, Rendered } from "hesperia";
import { cleanup, effect } from "hesperia/client";
import { reset } from "hesperia/aeolia";
import { apiA } from "../../../../api";

export default async function LayoutPending(props: Component.Props<{ children: Rendered }>) {
  if (typeof window !== "undefined") {
    cleanup(() => console.info("layout-pending-content-disposed"));

    effect(() => {
      console.info("layout-pending-content-effect");
    });
  }

  const message = await apiA.message("layout-content");

  return (
    <section id="layout-pending-layout">
      <output id="layout-pending-value">{message().message}</output>
      <button
        id="layout-pending-reset-second"
        on:click={async () => {
          await reset(apiA);
        }}
      >
        Reset the recovered layout
      </button>
      {props.children()}
    </section>
  );
}
