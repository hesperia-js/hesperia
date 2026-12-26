import { nativeSsrState } from "../../native-ssr-state";
import { StaticNestedChild } from "./static-bridge.mjs";
export default function Page() {
  void import("./lazy-target.tsx");
  return (
    <main id="native-ssr-page">
      NATIVE_SSR_REVISION_<i>{nativeSsrState.revision}</i>
      <StaticNestedChild />
    </main>
  );
}
