import { nativeSsrState } from "../../native-ssr-state";

export default function Page() {
  return <main id="native-ssr-page">NATIVE_SSR_REVISION_{nativeSsrState.revision}</main>;
}
