import * as client from "hesperia/client";
import { receipt } from "../../../api";

export default function Page() {
  const activity = client.state("unobserved");

  return (
    <main id="channel-scope-exit">
      <button id="inspect-channel" on:click={() => activity.set(receipt())}>
        Inspect
      </button>
      <output id="channel-activity">{activity()}</output>
    </main>
  );
}
