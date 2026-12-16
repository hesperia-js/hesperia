import type { Component } from "hesperia";
import * as client from "hesperia/client";
import { effect, metadata as registerMetadata, state } from "hesperia/client";

export let componentRuns = 0;
export let metadataComputations: number[] = [];
export let effectValues: number[] = [];
export let metadataArgumentEvents: string[] = [];

function metadataArguments() {
  metadataArgumentEvents.push("producer");

  return [
    () => {
      metadataComputations.push(4);

      return { meta: [{ name: "description", content: "namespace" }] };
    },
    (() => {
      metadataArgumentEvents.push("spread-extra");

      return "ignored";
    })(),
  ] as const;
}

function trailingMetadataArgument() {
  metadataArgumentEvents.push("trailing");

  return "ignored";
}

export function App(
  props: Component.Props<{
    readonly includeConditionalMetadata: boolean;
    readonly alternateRender: boolean;
  }>,
) {
  componentRuns++;

  const count = state(3);

  registerMetadata(() => {
    const current = count();

    metadataComputations.push(current);

    return { title: "count " + current };
  });

  // @ts-expect-error The compiler preserves JavaScript evaluation for ignored extra arguments.
  client.metadata(...metadataArguments(), trailingMetadataArgument());

  const metadata = registerMetadata;

  metadata({ link: [{ rel: "help", href: "/help" }] });

  if (props.includeConditionalMetadata()) {
    const conditionalRobots = "conditional";

    client.metadata(() => {
      metadataComputations.push(99);

      return { meta: [{ name: "robots", content: conditionalRobots }] };
    });
  }

  effect(() => {
    effectValues.push(count());
  });

  if (props.alternateRender()) return <></>;

  return <></>;
}
