function Row() {
  if (typeof window !== "undefined") throw new Error("Row factory replayed");

  return (
    <tr
      id="slot-item"
      on:click={() => document.getElementById("slot-item")?.setAttribute("data-clicked", "yes")}
    >
      <td>Original row</td>
    </tr>
  );
}

export default function Page() {
  if (typeof window !== "undefined") throw new Error("Table factory replayed");

  return (
    <table>
      <tbody>
        <Row />
      </tbody>
    </table>
  );
}
