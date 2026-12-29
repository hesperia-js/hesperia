import { effect } from "hesperia/client";

async function Item() {
  if (typeof window !== "undefined") throw new Error("Async item factory replayed");

  const module = await import("../../slot-ready.ts");

  if (!module.ready) throw new Error("The slot module did not finish loading");

  return (
    <>
      <button
        id="slot-item"
        on:click={() => document.getElementById("slot-item")?.setAttribute("data-clicked", "yes")}
      >
        First
      </button>
      <span id="slot-other">Second</span>
    </>
  );
}

export default function Page() {
  if (typeof window !== "undefined") throw new Error("Page factory replayed");

  const slot = <Item />;
  const alias = slot;

  effect(() => {
    const child = document.getElementById("slot-item");

    if (child && alias instanceof DocumentFragment && !Object.is(child, alias))
      child.setAttribute("data-alias", "item-range");
  });

  return slot;
}
