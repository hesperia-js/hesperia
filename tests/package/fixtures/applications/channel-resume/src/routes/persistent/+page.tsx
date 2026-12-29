import { navigation } from "hesperia/navigation";
import { Panel } from "./panel";

export default function Page() {
  return (
    <main id="persistent-first-page">
      <Panel name="first" />
      <button
        id="persistent-next"
        on:click={async () => {
          await navigation.navigate("/persistent/next").finished;
        }}
      >
        Next
      </button>
    </main>
  );
}
