export default function Page() {
  if (typeof window !== "undefined") throw new Error("The shared-array factory was replayed");

  const shared = (
    <>
      <span id="shared-array-first">first</span>
      <span id="shared-array-second">second</span>
    </>
  );
  const alias = shared;

  return (
    <main>
      <section id="shared-array-content">{shared}</section>
      <button
        id="check-shared-array"
        on:click={() => {
          const status = document.getElementById("shared-array-status");

          if (status)
            status.textContent =
              Array.isArray(shared) &&
              Object.is(shared, alias) &&
              shared.length === 2 &&
              Object.is(shared[0], document.getElementById("shared-array-first")) &&
              Object.is(shared[1], document.getElementById("shared-array-second"))
                ? "same array, same nodes"
                : "shared array changed";
        }}
      >
        Check shared array
      </button>
      <output id="shared-array-status">unchecked</output>
    </main>
  );
}
