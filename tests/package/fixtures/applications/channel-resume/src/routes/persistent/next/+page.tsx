import { navigation } from "hesperia/navigation";
import { Panel } from "../panel";

export default function Page() {
  return (
    <main id="persistent-next-page">
      <Panel name="next" />
      <button
        id="persistent-exit"
        on:click={async () => {
          await navigation.navigate("/ended").finished;
        }}
      >
        Leave
      </button>
    </main>
  );
}
